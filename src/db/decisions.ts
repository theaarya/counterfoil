import { fxStatement } from "./advice";
import { z } from "zod";
import type { StepOutcome } from "../collector/steps";
import { addDays, addMonths } from "../lib/dates";
import { FormError } from "../lib/inputs";
import { majorToMinor } from "../lib/money";
import { INDEX_FUNDS, seriesKey } from "../markets/collect";
import { BROWSER_USER_AGENT, fetchJson, parseMfapiHistory, parseYahooEvents, parseYahooHistory, SOURCE_URLS, type Fetcher } from "../prices/sources";

// The decision log: what was decided and why, the price and the index that day, and a look back after 3, 6 and 12 months.

export const ACTIONS = { buy: "Buy", add: "Buy more", hold: "Hold", trim: "Sell some", sell: "Sell all", skip: "Don't buy" } as const;
export type Action = keyof typeof ACTIONS;
export const VERDICTS = { right: "Right call", wrong: "Wrong call", unclear: "Too early to say" } as const;
export type DecisionVerdict = keyof typeof VERDICTS;
const CHECK_MONTHS = [3, 6, 12] as const;

/** 'mf:122639' (AMFI code) or 'yahoo:INFY.NS'. */
const SUBJECT = /^(mf:\d{5,6}|yahoo:[A-Z0-9^][A-Z0-9.&^=-]{0,19})$/;
export const parseSubject = (text: string | undefined) => (text && SUBJECT.test(text) ? { kind: text.startsWith("mf:") ? ("mf" as const) : ("yahoo" as const), key: text.slice(text.indexOf(":") + 1), subject: text } : null);

/** What a decision is judged against: the S&P 500 for a share listed abroad, else the Nifty 50. */
export const indexFor = (subject: string) => (subject.startsWith("yahoo:") && !/\.(NS|BO)$/.test(subject) ? "S&P 500" : "Nifty 50");

const decisionInput = z.object({
  subject: z.string().regex(SUBJECT, "look it up first"),
  name: z.string().trim().min(1).max(160),
  personId: z.string().max(40).optional(),
  action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
  amount: z.number().nonnegative().max(1e11).optional(),
  reason: z.string().trim().min(1, "say why, in a line").max(1000),
  changeMind: z.string().trim().max(1000).optional(),
  /** Rupees per unit on the day, from the page the form was on. */
  price: z.number().positive().optional(),
});

export async function addDecision(db: D1Database, input: z.input<typeof decisionInput>, today: string): Promise<number> {
  const d = decisionInput.parse(input);
  const index = indexFor(d.subject);
  const id = await db
    .prepare(
      `INSERT INTO decisions (made_on, person_id, subject, name, action, amount_minor, reason, change_mind, price, index_name, index_level)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, (SELECT close FROM series_daily WHERE series = ?11 AND as_of <= ?1 ORDER BY as_of DESC LIMIT 1)) RETURNING id`,
    )
    .bind(today, d.personId ?? null, d.subject, d.name, d.action, d.amount === undefined ? null : majorToMinor(d.amount), d.reason, d.changeMind ?? null, d.price ?? null, index, seriesKey.mfapi(INDEX_FUNDS[index] as string))
    .first<number>("id");
  await db.batch(CHECK_MONTHS.map((m) => db.prepare("INSERT INTO decision_checks (decision_id, months, due_on) VALUES (?, ?, ?)").bind(id, m, addMonths(today, m))));
  return id as number;
}

const verdictInput = z.object({ id: z.coerce.number().int(), months: z.coerce.number().int(), verdict: z.enum(Object.keys(VERDICTS) as [DecisionVerdict, ...DecisionVerdict[]]), note: z.string().trim().max(1000).optional() });

export async function answerCheck(db: D1Database, input: z.input<typeof verdictInput>, today: string): Promise<void> {
  const v = verdictInput.parse(input);
  const { meta } = await db.prepare("UPDATE decision_checks SET verdict = ?, note = ?, answered_on = ? WHERE decision_id = ? AND months = ? AND due_on <= ?").bind(v.verdict, v.note ?? null, today, v.id, v.months, today).run();
  if (!meta.changes) throw new FormError("That look back isn't due yet");
}

export async function removeDecision(db: D1Database, id: number): Promise<void> {
  const { meta } = await db.prepare("UPDATE decisions SET status = 'removed' WHERE id = ? AND status = 'active'").bind(id).run();
  if (!meta.changes) throw new FormError("That decision was already removed");
}

export interface DecisionCheck {
  months: number;
  dueOn: string;
  price: number | null;
  indexLevel: number | null;
  verdict: DecisionVerdict | null;
  note: string | null;
  answeredOn: string | null;
}

export interface Decision {
  id: number;
  madeOn: string;
  personId: string | null;
  subject: string;
  name: string;
  action: Action;
  amountMinor: number | null;
  reason: string;
  changeMind: string | null;
  price: number | null;
  indexName: string;
  indexLevel: number | null;
  latestPrice: number | null;
  latestIndex: number | null;
  latestOn: string | null;
  checks: DecisionCheck[];
}

export async function listDecisions(db: D1Database): Promise<Decision[]> {
  const [decisions, checks] = await db.batch<unknown>([
    db.prepare(
      `SELECT id, made_on AS madeOn, person_id AS personId, subject, name, action, amount_minor AS amountMinor, reason, change_mind AS changeMind, price, index_name AS indexName, index_level AS indexLevel,
              latest_price AS latestPrice, latest_index AS latestIndex, latest_on AS latestOn FROM decisions WHERE status = 'active' ORDER BY made_on DESC, id DESC`,
    ),
    db.prepare("SELECT decision_id AS id, months, due_on AS dueOn, price, index_level AS indexLevel, verdict, note, answered_on AS answeredOn FROM decision_checks ORDER BY months"),
  ]);
  const all = checks!.results as (DecisionCheck & { id: number })[];
  return (decisions!.results as Omit<Decision, "checks">[]).map((d) => ({ ...d, checks: all.filter((c) => c.id === d.id) }));
}

/** Look backs that are due and not answered, oldest first: Home asks about them. */
export async function dueChecks(db: D1Database, today: string): Promise<{ id: number; name: string; action: Action; months: number; dueOn: string; personId: string | null }[]> {
  const { results } = await db
    .prepare(
      `SELECT d.id, d.name, d.action, c.months, c.due_on AS dueOn, d.person_id AS personId FROM decision_checks c JOIN decisions d ON d.id = c.decision_id
       WHERE d.status = 'active' AND c.answered_on IS NULL AND c.due_on <= ? ORDER BY c.due_on`,
    )
    .bind(today)
    .all<{ id: number; name: string; action: Action; months: number; dueOn: string; personId: string | null }>();
  return results;
}

/** Days a price may lag (weekends, holidays). */
const PRICE_WINDOW_DAYS = 10;
/** One outside call each, beside the part's other fetches. */
const DECISIONS_PER_RUN = 10;

/** Each decision's price today beside its index, and the same figures kept on any look back that fell due. */
export async function refreshDecisions(db: D1Database, fetcher: Fetcher, asOf: string): Promise<StepOutcome> {
  const indexNames = Object.keys(INDEX_FUNDS);
  const [open, fx, ...levels] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT id, subject, index_name AS indexName, made_on AS madeOn FROM decisions WHERE status = 'active' AND made_on >= ?
         ORDER BY COALESCE(latest_on, ''), id LIMIT ?`,
      )
      .bind(addMonths(asOf, -13), DECISIONS_PER_RUN),
    fxStatement(db),
    ...indexNames.map((name) => db.prepare("SELECT close FROM series_daily WHERE series = ? AND as_of <= ? ORDER BY as_of DESC LIMIT 1").bind(seriesKey.mfapi(INDEX_FUNDS[name] as string), asOf)),
  ]);
  const rates = new Map((fx!.results as { base: string; rate: number }[]).map((r) => [r.base, r.rate]));
  const writes: D1PreparedStatement[] = [];
  const failures: string[] = [];
  let rows = 0;
  for (const d of open!.results as { id: number; subject: string; indexName: string; madeOn: string }[]) {
    try {
      const price = await priceInRupees(fetcher, d.subject, d.madeOn, asOf, (currency) => (currency === "INR" ? 1 : rates.get(currency)));
      if (price === null) throw new Error("no price");
      const index = (levels[indexNames.indexOf(d.indexName)]?.results[0] as { close: number } | undefined)?.close ?? null;
      writes.push(db.prepare("UPDATE decisions SET latest_price = ?, latest_index = ?, latest_on = ? WHERE id = ?").bind(price, index, asOf, d.id));
      // A look back is kept once: it waits for a night that has the index too.
      if (index !== null) writes.push(db.prepare("UPDATE decision_checks SET price = ?, index_level = ? WHERE decision_id = ? AND due_on <= ? AND price IS NULL").bind(price, index, d.id, asOf));
      rows++;
    } catch (error) {
      failures.push(`${d.subject}: ${error instanceof Error ? error.message.slice(0, 80) : "unknown"}`);
    }
  }
  if (writes.length > 0) await db.batch(writes);
  return { source: "decisions", ok: failures.length === 0, rows, ...(failures.length > 0 && { detail: failures.join("; ") }) };
}

/** Today's price in rupees for the units a decision was about: a share that split since counts as what one of them became. */
async function priceInRupees(fetcher: Fetcher, subject: string, madeOn: string, asOf: string, rateOf: (currency: string) => number | undefined): Promise<number | null> {
  const s = parseSubject(subject);
  if (!s) return null;
  if (s.kind === "mf") return parseMfapiHistory(await fetchJson(fetcher, SOURCE_URLS.mfapiHistory(s.key, addDays(asOf, -PRICE_WINDOW_DAYS), asOf))).at(-1)?.value ?? null;
  const unix = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);
  const json = await fetchJson(fetcher, SOURCE_URLS.yahooChartBetween(s.key, unix(addDays(madeOn, -PRICE_WINDOW_DAYS)), unix(addDays(asOf, 1))), { headers: { "User-Agent": BROWSER_USER_AGENT } });
  const last = parseYahooHistory(json).at(-1)?.value;
  const currency = (json as { chart?: { result?: { meta?: { currency?: string } }[] } }).chart?.result?.[0]?.meta?.currency;
  const rate = currency ? rateOf(currency) : undefined;
  const became = parseYahooEvents(json).splits.reduce((r, e) => (e.date > madeOn ? r * e.value : r), 1);
  return last === undefined || rate === undefined ? null : last * rate * became;
}

/** Rupees per unit of a currency, from the newest stored rate. */
export async function rateFor(db: D1Database, currency: string): Promise<number | null> {
  if (currency === "INR") return 1;
  return db.prepare("SELECT rate FROM fx_daily WHERE base = ? AND quote = 'INR' ORDER BY rate_date DESC LIMIT 1").bind(currency).first<number>("rate");
}
