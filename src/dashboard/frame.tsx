import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Child } from "hono/jsx";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { PRESETS } from "../ai/questions";
import { latestValuationStatement, peopleStatement } from "../db/queries";
import { daysBetween, istDate } from "../lib/dates";
import { SOURCE_IDS } from "../sources/connection";
import { STALE_VALUATION_DAYS } from "./attention";
import { OnPhone } from "./charts";
import { dayMonth, meIn, SELF_LABEL } from "./format";
import { Layout, titleFor, type Look, type Shell } from "./layout";

// What every page shares: who is looked at, how the device wants it to look, and the frame the page is put in.

export type Ctx = Context<{ Bindings: Env }>;
export interface Person {
  id: string;
  displayName: string;
}

/** The whole family, in ?person= and the cookies. */
export const EVERYONE = "all";
const LOOK_COOKIE = "theme";
/** Whose money this device opens on: "all", else Me. */
const OPEN_COOKIE = "open";
/** Whose money is looked at right now: kept for one sitting, then back to what the device opens on. */
const PERSON_COOKIE = "person";
const SITTING_SECONDS = 2 * 3600;
/** How many things Home last listed for each view, for the count beside it in the menu. */
const NEEDS_COOKIE = "needs";
const YEAR_SECONDS = 365 * 86_400;
const DAY_SECONDS = 86_400;

const keep = (c: Ctx, name: string, value: string, maxAge: number) => setCookie(c, name, value, { path: "/", secure: true, httpOnly: true, sameSite: "Lax", maxAge });

export const lookOf = (c: Ctx): Look => {
  const look = getCookie(c, LOOK_COOKIE);
  return look === "light" || look === "dark" ? look : null;
};
/** Null follows the device. */
export const saveLook = (c: Ctx, look: string) => keep(c, LOOK_COOKIE, look === "light" || look === "dark" ? look : "system", YEAR_SECONDS);
export const opensOnFamily = (c: Ctx) => getCookie(c, OPEN_COOKIE) === EVERYONE;
export const saveOpensOn = (c: Ctx, value: string) => {
  keep(c, OPEN_COOKIE, value === EVERYONE ? EVERYONE : "me", YEAR_SECONDS);
  // What was looked at in this sitting gives way to the new choice.
  keep(c, PERSON_COOKIE, "", 0);
};
/** Counted in this very request, which its own cookie doesn't hold yet. */
const counted = new WeakMap<Ctx, string>();
const needsOf = (c: Ctx) => new URLSearchParams(counted.get(c) ?? getCookie(c, NEEDS_COOKIE));
export const saveNeeds = (c: Ctx, personId: string | null, count: number) => {
  const all = needsOf(c);
  all.set(personId ?? EVERYONE, String(count));
  counted.set(c, all.toString());
  keep(c, NEEDS_COOKIE, all.toString(), DAY_SECONDS);
};

/** Read once per request, in one round trip, and started before anything else a page needs. */
export interface Front {
  asOf: string | null;
  people: Person[];
  /** Something under Settings needs a look: a source not connected, a failed reading, a night missed. */
  trouble: boolean;
}

// Latest run per source by hopping along the (source, id) index (as dataHealth does): a few rows, however many nights are kept.
const TROUBLE_SQL = `WITH RECURSIVE s(source) AS (
    SELECT MIN(source) FROM source_runs
    UNION ALL SELECT (SELECT MIN(source) FROM source_runs WHERE source > s.source) FROM s WHERE s.source IS NOT NULL)
  SELECT (SELECT COUNT(*) FROM s CROSS JOIN source_runs r ON r.id = (SELECT MAX(id) FROM source_runs WHERE source = s.source)
          WHERE r.status = 'failing' OR (r.status = 'partial' AND r.source IN ('indmoney', 'valuation'))) AS wrong,
         (SELECT COUNT(*) FROM source_connections WHERE tokens_json IS NOT NULL) AS connected`;

const fronts = new WeakMap<Ctx, Promise<Front>>();
export function front(c: Ctx): Promise<Front> {
  const known = fronts.get(c);
  if (known) return known;
  const read = (async () => {
    const db = c.env.DB;
    const [valued, people, trouble] = await db.batch([latestValuationStatement(db), peopleStatement(db, "names"), db.prepare(TROUBLE_SQL)]);
    const asOf = (valued?.results[0] as { d: string | null } | undefined)?.d ?? null;
    const t = trouble?.results[0] as { wrong: number; connected: number } | undefined;
    const old = asOf !== null && daysBetween(asOf, istDate(new Date())) > STALE_VALUATION_DAYS;
    return { asOf, people: (people?.results ?? []) as Person[], trouble: old || (t?.wrong ?? 0) > 0 || (t?.connected ?? 0) < SOURCE_IDS.length };
  })();
  fronts.set(c, read);
  return read;
}

const asked = new WeakSet<Ctx>();
/** Whose money a page shows: `?person=`, else what this sitting looked at last, else what the device opens on. Null is the family. */
export function personChoice(c: Ctx, people: readonly Person[]): string | null {
  const known = (v: string | undefined): v is string => v === EVERYONE || people.some((p) => p.id === v);
  const wanted = c.req.query("person");
  if (known(wanted) && !asked.has(c)) {
    asked.add(c);
    keep(c, PERSON_COOKIE, wanted, SITTING_SECONDS);
  }
  const chosen = [wanted, getCookie(c, PERSON_COOKIE), opensOnFamily(c) ? EVERYONE : meIn(people)].find((v) => known(v ?? undefined));
  return chosen === undefined || chosen === EVERYONE ? null : (chosen as string);
}

export const nameFor = (people: readonly Person[]) => (id: string) => people.find((p) => p.id === id)?.displayName ?? id;

/** One-off words in an address (a saved note, a part asked for) that a link to the same page leaves behind. */
const PASSING = ["person", "part", "added", "error", "card", "id", "saved", "undone", "trades", "already", "connected"];

function whoLinks(c: Ctx, people: readonly Person[]): Shell["who"] {
  const me = meIn(people);
  const now = personChoice(c, people);
  const url = new URL(c.req.url);
  for (const key of PASSING) url.searchParams.delete(key);
  const to = (id: string) => {
    const q = new URLSearchParams(url.searchParams);
    q.set("person", id);
    return `${url.pathname}?${q}`;
  };
  const links = [...(me ? [{ label: SELF_LABEL, href: to(me), on: now === me }] : []), { label: "Family", href: to(EVERYONE), on: now === null }];
  // Someone reached through a link shows as a third choice while they are looked at.
  return now === null || now === me ? (links.length > 1 ? links : []) : [...links, { label: nameFor(people)(now), href: to(now), on: true }];
}

const QUESTIONS: Record<string, readonly string[]> = {
  "/": [PRESETS.changed.question, PRESETS.flow.question, PRESETS.missing.question],
  "/cash": [PRESETS.flow.question, PRESETS.changed.question],
  "/wealth": [PRESETS.trailing.question, PRESETS.most.question, PRESETS.changed.question],
  "/markets": [PRESETS.markets.question, PRESETS.changed.question],
  "/tax": [PRESETS.missing.question, PRESETS.most.question],
};

export interface PageOptions {
  title?: string;
  sub?: string | null;
  /** The page this one hangs under. */
  back?: { href: string; label: string };
  /** Null: no question box, on the pages that are one (Ask) or have nothing to ask about (not found). */
  questions?: readonly string[] | null;
  /** The tag list, on pages that list payments. */
  tags?: Child;
  status?: ContentfulStatusCode;
}

/** How long a page fetched ahead (scripts.ts, AHEAD) may be opened from the browser's copy: from a hover to its click, no more. */
const AHEAD_SECONDS = 5;

/** A page in its frame. `section` is the place in the menu it belongs to. */
export async function show(c: Ctx, section: string, body: Child, { title = titleFor(section), sub, back, questions = QUESTIONS[section] ?? QUESTIONS["/"], tags, status = 200 }: PageOptions = {}): Promise<Response> {
  const { asOf, people, trouble } = await front(c);
  const shell: Shell = {
    look: lookOf(c),
    who: status === 200 ? whoLinks(c, people) : [],
    trouble,
    needs: Number(needsOf(c).get(personChoice(c, people) ?? EVERYONE)) || 0,
    updated: asOf ? dayMonth(asOf) : null,
  };
  if ((c.req.header("sec-purpose") ?? c.req.header("purpose"))?.startsWith("prefetch")) {
    c.header("cache-control", `private, max-age=${AHEAD_SECONDS}`);
    // Whose money and the look are cookies: a copy made before either changed is not used.
    c.header("vary", "Cookie");
  }
  return c.html(
    <OnPhone.Provider value={c.req.header("sec-ch-ua-mobile") === "?1"}>
      <Layout title={title} active={section} environment={c.env.ENVIRONMENT} shell={shell} sub={sub} back={back} questions={questions} tags={tags}>
        {body}
      </Layout>
    </OnPhone.Provider>,
    status,
  );
}
