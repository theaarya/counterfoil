// What a holding asks of the person who holds it, the five questions at the top of Wealth, and what a market reading
// changes. Only what can be acted on: cost,
// size against their own limit, a fund's record against its index, news, and their own target mix. A price's direction
// is never a reason: acting on it trailed staying invested (rules/README.md).

import type { MarketOverview, NewsItem } from "../db/markets";
import { currentMix, SLEEVES, sleeveOf, STEER_GAP, type HoldingFact, type Mix, type Sleeve } from "./advice";
import { NEWS_DAYS, type CheckedHolding } from "./checks";
import { MATTERS_FROM, toneWord } from "./news";
import { VIX_CALM, vixWord } from "./reading";

/** Whether something asks for a look, has something to read, or asks for nothing. */
export type Asks = "look" | "read" | "none";

const isFund = (h: HoldingFact) => h.kind === "mf" || h.kind === "etf";
/** A story that may count against it: good news asks for nothing. */
const newsAgainst = (h: CheckedHolding) => h.story !== null && toneWord(h.story.tone) !== "good";

/** What one holding asks for, the certain things first. */
export function todoOf(h: CheckedHolding): { asks: Asks; says: string } {
  if (h.verdict.word === "review") return { asks: "look", says: "Costs too much" };
  if (h.verdict.word === "watch") return { asks: "look", says: isFund(h.fact) ? "Trails its index" : "Over your limit" };
  return newsAgainst(h) ? { asks: "read", says: "News to read" } : { asks: "none", says: "Nothing" };
}

export interface Question {
  key: "new" | "big" | "cost" | "index" | "news";
  ask: string;
  answer: string;
  why: string;
  asks: Asks;
  /** The holding to open, when it is about one. */
  instrumentId?: number;
}

const points = (x: number) => `${Math.round(Math.abs(x) * 100)} point${Math.round(Math.abs(x) * 100) === 1 ? "" : "s"}`;
/** A sleeve in a sentence: "gold", but "India equity" and "US equity" as they are. */
const inSentence = (s: Sleeve) => (s === "gold" || s === "debt" ? SLEEVES[s].toLowerCase() : SLEEVES[s]);
const NAMED = 3;
const namesOf = (list: readonly CheckedHolding[], name: (h: HoldingFact) => string) =>
  list.slice(0, NAMED).map((h) => name(h.fact)).join(", ") + (list.length > NAMED ? ` and ${list.length - NAMED} more` : "");

/** Each sleeve's distance from the target, furthest under first; null when nothing is held in any of the four. */
function gapsOf(family: readonly HoldingFact[], target: Mix): { sleeve: Sleeve; gap: number }[] | null {
  const { mix, total } = currentMix(family);
  return total > 0 ? (Object.keys(SLEEVES) as Sleeve[]).map((sleeve) => ({ sleeve, gap: target[sleeve] - mix[sleeve] })).sort((a, b) => b.gap - a.gap) : null;
}

function newMoney(family: readonly HoldingFact[], target: Mix | null): Pick<Question, "answer" | "why" | "asks"> {
  // Having no target is a choice too, so it asks for nothing: only what the split is now.
  if (!target) {
    const { mix, total } = currentMix(family);
    const now = (Object.keys(SLEEVES) as Sleeve[]).filter((s) => mix[s] >= 0.005).sort((a, b) => mix[b] - mix[a]).map((s) => `${inSentence(s)} ${Math.round(mix[s] * 100)}%`).join(", ");
    return { answer: "No target set", why: `${total > 0 ? `The family holds ${now}. ` : ""}Set a target only if you want this to say where new money goes.`, asks: "none" };
  }
  const gaps = gapsOf(family, target);
  const [under, over] = [gaps?.[0], gaps?.at(-1)];
  if (!under || !over) return { answer: "Nothing held yet", why: "There is nothing to hold against your target.", asks: "none" };
  if (under.gap < STEER_GAP) return { answer: "By your target", why: `The family's split is within ${points(STEER_GAP)} of it.`, asks: "none" };
  return {
    answer: `${SLEEVES[under.sleeve]} first`,
    why: `The family is ${points(under.gap)} under your target there${over.gap <= -STEER_GAP ? `, and ${points(over.gap)} over it in ${inSentence(over.sleeve)}` : ""}.`,
    asks: "look",
  };
}

/** The five questions, always in this order. `held` is the person's in view, `family` everyone's: the target mix is the family's. */
export function questions({ held, family, target, limitPercent, name, day }: { held: readonly CheckedHolding[]; family: readonly HoldingFact[]; target: Mix | null; limitPercent: number; name: (h: HoldingFact) => string; day: (date: string) => string }): Question[] {
  const funds = held.filter((h) => isFund(h.fact));
  const big = held.filter((h) => h.verdict.word === "watch" && !isFund(h.fact));
  const costly = held.filter((h) => h.verdict.word === "review");
  const trailing = funds.filter((h) => h.verdict.word === "watch");
  const judged = funds.filter((h) => h.verdict.word === "watch" || h.verdict.word === "continue");
  const stories = held.filter(newsAgainst);
  const one = (list: readonly CheckedHolding[]) => (list.length === 1 ? { instrumentId: list[0]!.fact.instrumentId } : {});
  return [
    { key: "new", ask: "Where does new money go?", ...newMoney(family, target) },
    big.length > 0
      ? { key: "big", ask: "Is anything too big?", answer: `${big.length} over your limit`, why: `${big.slice(0, NAMED).map((h) => `${name(h.fact)} is ${(h.share * 100).toFixed(1)}% of investments`).join(", ")}. Your limit for one share is ${limitPercent}%.`, asks: "look", ...one(big) }
      : { key: "big", ask: "Is anything too big?", answer: "No", why: `No single share is over ${limitPercent}% of investments.`, asks: "none" },
    costly.length > 0
      ? { key: "cost", ask: "Does anything cost too much?", answer: `${costly.length} regular plan${costly.length === 1 ? "" : "s"}`, why: `${namesOf(costly, name)}: a distributor's fee every year that the direct plan doesn't have.`, asks: "look", ...one(costly) }
      : { key: "cost", ask: "Does anything cost too much?", answer: "No", why: funds.length > 0 ? "No fund pays a distributor's fee." : "No funds here, so no yearly fee.", asks: "none" },
    trailing.length > 0
      ? { key: "index", ask: "Does a fund trail its index?", answer: `${trailing.length} of ${judged.length} do${trailing.length === 1 ? "es" : ""}`, why: trailing.length === 1 ? `${name(trailing[0]!.fact)} ${trailing[0]!.verdict.reason}.` : `${namesOf(trailing, name)}. Each one's page says by how much.`, asks: "look", ...one(trailing) }
      : { key: "index", ask: "Does a fund trail its index?", answer: judged.length > 0 || funds.length === 0 ? "No" : "Can't tell yet", why: judged.length > 0 ? `${judged.length} of ${funds.length} checked${judged.length < funds.length ? "; the rest are too new" : ""}.` : funds.length > 0 ? "Too little history to hold against an index." : "No funds here.", asks: "none" },
    stories.length > 0
      ? { key: "news", ask: "Is there news against something you hold?", answer: `${stories.length} to read`, why: stories.length === 1 ? `${name(stories[0]!.fact)}, ${day(stories[0]!.story!.publishedAt.slice(0, 10))}.` : `${namesOf(stories, name)}.`, asks: "read", ...one(stories) }
      : { key: "news", ask: "Is there news against something you hold?", answer: "No", why: `Nothing in ${NEWS_DAYS} days that changes the case for anything.`, asks: "none" },
  ];
}

export interface Meaning {
  topic: string;
  now: string;
  detail: string | null;
  held: string;
  todo: string;
  href: string | null;
}

const percent = (x: number, digits = 0) => `${(Math.abs(x) * 100).toFixed(digits)}%`;
const upDown = (year: number) => `${year >= 0 ? "up" : "down"} ${percent(year)} in a year`;

/** What each market reading changes for what is held: only the target mix and news ever do. `goldYear` is a gold fund's change over a year, in rupees. */
export function meanings({ overview, goldYear, held, family, target, news }: { overview: MarketOverview; goldYear: number | null; held: readonly HoldingFact[]; family: readonly HoldingFact[]; target: Mix | null; news: readonly Pick<NewsItem, "subject" | "matters">[] }): Meaning[] {
  const all = held.reduce((s, h) => s + Math.max(0, h.value), 0);
  if (all <= 0) return [];
  const reading = (k: string) => overview.readings[k]?.value;
  const partOf = (is: (h: HoldingFact) => boolean) => held.reduce((s, h) => (is(h) ? s + Math.max(0, h.value) : s), 0) / all;
  const gaps = target ? gapsOf(family, target) : null;
  const row = (sleeve: Sleeve): Pick<Meaning, "held" | "todo"> => {
    const part = partOf((h) => sleeveOf(h) === sleeve);
    const gap = gaps?.find((g) => g.sleeve === sleeve)?.gap ?? 0;
    const off = Math.abs(gap) >= STEER_GAP ? `; the family is ${points(gap)} ${gap > 0 ? "under" : "over"} your target` : "";
    const first = gaps?.[0]?.sleeve === sleeve;
    return {
      held: `${part > 0 ? `${percent(part)} of your investments` : "None of it"}${off}`,
      todo: gap <= -STEER_GAP ? "New money goes elsewhere first." : gap >= STEER_GAP ? (first ? "First in line for new money." : "In line for new money.") : "Nothing to change.",
    };
  };
  const out: Meaning[] = [];

  const nifty = overview.indices.find((s) => s.series === "nse:Nifty 50");
  const [pe, rank] = [reading("pe:Nifty 50"), reading("pe_pct:Nifty 50")];
  if (pe !== undefined) out.push({ topic: "India", now: `Nifty 50 at ${pe.toFixed(1)} times earnings`, detail: rank === undefined ? null : `dearer than ${Math.round(rank)}% of past days`, href: "/markets/value", ...row("india") });
  else if (nifty?.ret1y != null) out.push({ topic: "India", now: `Nifty 50 ${upDown(nifty.ret1y)}`, detail: null, href: "#indices", ...row("india") });

  const spx = overview.indices.find((s) => s.series === "yahoo:^GSPC");
  if (spx?.ret1y != null) out.push({ topic: "The US", now: `S&P 500 ${upDown(spx.ret1y)}`, detail: spx.fromHigh > -0.01 ? "near its year's high" : `${percent(spx.fromHigh)} under its year's high`, href: "#indices", ...row("us") });
  if (goldYear !== null) out.push({ topic: "Gold", now: `${upDown(goldYear).replace(/^./, (c) => c.toUpperCase())}`, detail: "a gold fund's price, in rupees", href: null, ...row("gold") });

  const vix = reading("vix");
  if (vix !== undefined) out.push({ topic: "Mood", now: `India's fear index at ${vix.toFixed(1)}`, detail: vixWord(vix, VIX_CALM.india), held: "All of it", todo: "Nothing. It says how jumpy prices are, not where they go.", href: "/markets/mood" });

  const kept = news.filter((n) => n.matters >= MATTERS_FROM);
  const about = new Set(kept.map((n) => n.subject));
  out.push({
    topic: "News",
    now: kept.length === 0 ? "Nothing that changes a business" : `${kept.length} headline${kept.length === 1 ? "" : "s"} that matter${kept.length === 1 ? "s" : ""}`,
    detail: null,
    held: kept.length === 0 ? "None of it" : `${percent(partOf((h) => about.has(`ins:${h.instrumentId}`)))} of your investments`,
    todo: kept.length === 0 ? "Nothing." : "Read them.",
    href: kept.length === 0 ? null : "#news",
  });
  return out;
}
