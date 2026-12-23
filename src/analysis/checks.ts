// The five checks every holding gets, in plain words: which way its price goes, whether it is dear against its own past,
// how it does against its index, what it costs a year, and whether news changes the case. Each is good, worth a look, or
// doesn't apply. They describe; none of them forecasts (rules/README.md: no market signal tested was worth acting on).

import { MATTERS_FROM, sameStory, toneWord } from "./news";
import { technicalView } from "./reading";
import { planOf, verdictFor, type HoldingFact, type Verdict } from "./advice";
import type { NewsItem, SignalRow } from "../db/markets";
import { daysBetween } from "../lib/dates";

/** This far over its own long-run average (200 days), a price counts as dearer than usual. */
export const DEAR_OVER = 0.15;
/** Headlines this recent count. */
export const NEWS_DAYS = 14;
/** A headline scored this high says something happened (results, a rule, a deal); below it, it only talks about the holding. */
export const TELLING_FROM = 0.7;
/** "Passes every check" needs at least this many checks that apply. */
export const STRONG_MIN = 4;

export interface Check5 {
  label: string;
  /** true good, false worth a look, null doesn't apply or not known yet. */
  mark: boolean | null;
  says: string;
}

export interface Checks {
  list: Check5[];
  good: number;
  of: number;
  /** The one line to read first: what to look at, or that all is well. */
  why: string;
  strong: boolean;
}

export interface CheckInput {
  holding: Pick<HoldingFact, "kind" | "name" | "assetClass" | "fund">;
  signal: SignalRow | null;
  verdict: Verdict;
  news: readonly Pick<NewsItem, "title" | "publishedAt" | "matters" | "tone">[];
  /** The index's 1-year change, for a share on its own. */
  index1y: number | null;
  indexName: string;
  today: string;
}

const pct = (x: number) => `${(Math.abs(x) * 100).toFixed(1)}%`;

/**
 * News on a holding recent and telling enough to read: one that may count against it before one read as good. Bad news
 * tells from where a headline matters at all, as the week's count has it. One not read yet may count against it, unless it
 * repeats a story read as good.
 */
export function tellingNews<T extends Pick<NewsItem, "title" | "publishedAt" | "matters" | "tone">>(news: readonly T[], today: string, name: string): T | undefined {
  // Home asks this of every holding, so each search stops at its first match.
  const tells = (n: T) => n.matters >= (toneWord(n.tone) === "bad" ? MATTERS_FROM : TELLING_FROM) && daysBetween(n.publishedAt.slice(0, 10), today) <= NEWS_DAYS;
  const isGood = (n: T) => toneWord(n.tone) === "good";
  const against = (n: T) => !isGood(n) && tells(n) && !(n.tone === null && news.some((m) => isGood(m) && tells(m) && sameStory(m, n, name)));
  return news.find(against) ?? news.find((n) => isGood(n) && tells(n));
}

export function checksFor({ holding, signal, verdict, news, index1y, indexName, today }: CheckInput): Checks {
  const na = (label: string, says = "Doesn't apply"): Check5 => ({ label, mark: null, says });
  const view = signal ? technicalView(signal) : null;
  const direction: Check5 =
    !view || view.checks.length === 0
      ? na("Direction", "Too little price history")
      : { label: "Direction", mark: view.dir === "flat" ? null : view.dir === "up", says: view.dir === "up" ? "Rising: most price checks point up" : view.dir === "down" ? "Falling: most price checks point down" : "Sideways" };

  const dear = signal ? signal.rsiZone === "overbought" || (signal.distEma200 !== null && signal.distEma200 > DEAR_OVER) : false;
  const price: Check5 =
    !signal || signal.distEma200 === null
      ? na("Against its own past", "Too little price history")
      : { label: "Against its own past", mark: !dear, says: dear ? (signal.distEma200 > DEAR_OVER ? `Dearer than usual: ${pct(signal.distEma200)} over its long-run average` : "Rose fast in the last two weeks") : "Not dearer than usual" };

  const fundLike = holding.kind === "mf" || holding.kind === "etf";
  let index: Check5;
  if (fundLike) {
    index = verdict.word === "continue" || verdict.word === "watch" ? { label: "Against its index", mark: verdict.word === "continue", says: verdict.reason.charAt(0).toUpperCase() + verdict.reason.slice(1) } : na("Against its index", verdict.word === "none" ? "Too little history against its index" : "See its yearly cost");
  } else if (holding.kind === "stock" && signal?.ret1y != null && index1y !== null) {
    const gap = signal.ret1y - index1y;
    index = { label: "Against its index", mark: gap >= 0, says: `${pct(gap)} ${gap >= 0 ? "ahead of" : "behind"} the ${indexName} over a year` };
  } else index = na("Against its index");

  const fee = holding.fund?.expenseRatio;
  const cost: Check5 = !fundLike
    ? na("Yearly cost")
    : planOf(holding) === "regular"
      ? { label: "Yearly cost", mark: false, says: "Regular plan: a distributor's fee every year" }
      : holding.kind === "etf" || planOf(holding) === "direct"
        ? { label: "Yearly cost", mark: true, says: [holding.kind === "etf" ? "An exchange fund, no distributor's fee" : "Direct plan", fee == null ? null : `${fee.toFixed(2)}% a year`].filter(Boolean).join(", ") }
        : na("Yearly cost", "Its plan isn't known");

  const story = tellingNews(news, today, holding.name);
  const said: Check5 = { label: "News", mark: story === undefined || toneWord(story.tone) === "good", says: story ? story.title : `Nothing in ${NEWS_DAYS} days that changes the case` };

  const list = [direction, price, index, cost, said];
  const known = list.filter((c) => c.mark !== null);
  const good = known.filter((c) => c.mark).length;
  const look = known.filter((c) => !c.mark);
  return {
    list,
    good,
    of: known.length,
    why: look.length > 0 ? (look[0] as Check5).says : `Passes every check that applies to it`,
    // News alone says nothing about the holding itself, so a holding nobody writes about can't pass on silence.
    strong: look.length === 0 && known.length >= STRONG_MIN,
  };
}

export type HoldingNews = Pick<NewsItem, "subject" | "title" | "url" | "publisher" | "publishedAt" | "matters" | "tone">;

export interface CheckedHolding {
  fact: HoldingFact;
  verdict: Verdict;
  checks: Checks;
  /** Of all investments in view. */
  share: number;
  story: HoldingNews | null;
}

/** Every holding with its word and its five checks, largest first. `index` is the 1-year change of the Nifty 50 and the S&P 500. */
export function checkHoldings(holdings: readonly HoldingFact[], signals: ReadonlyMap<number, SignalRow>, news: readonly HoldingNews[], index: { india: number | null; us: number | null }, today: string, maxShare?: number): CheckedHolding[] {
  const held = holdings.filter((h) => h.value > 0);
  const total = held.reduce((s, h) => s + h.value, 0);
  const newsOf = new Map<string, HoldingNews[]>();
  for (const n of news) newsOf.set(n.subject, [...(newsOf.get(n.subject) ?? []), n]);
  return held
    .map((fact): CheckedHolding => {
      const verdict = verdictFor(fact, total, maxShare);
      const about = newsOf.get(`ins:${fact.instrumentId}`) ?? [];
      const abroad = fact.currency !== "INR";
      const checks = checksFor({ holding: fact, signal: signals.get(fact.instrumentId) ?? null, verdict, news: about, index1y: abroad ? index.us : index.india, indexName: abroad ? "S&P 500" : "Nifty 50", today });
      return { fact, verdict, checks, share: total > 0 ? fact.value / total : 0, story: tellingNews(about, today, fact.name) ?? null };
    })
    .sort((a, b) => b.fact.value - a.fact.value);
}
