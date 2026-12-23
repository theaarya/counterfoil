// Fact sheets: what the model may say, worked out by code. Instruments' names, percentages, words and public
// headlines only: no person's name, no rupee amount, no account number ever goes into one. Pure.

import { WORDS, type Check, type Period, type Verdict, type Word } from "../analysis/advice";
import { UNTAGGED, type MoneyView } from "../analysis/money";
import { technicalView, type ReadingLine, type TechnicalView } from "../analysis/reading";
import type { AnalystView, FundCard, NewsItem, SignalRow } from "../db/markets";
import { pct } from "../dashboard/format";
import type { Fact, FactSheet } from "./check";
import { plainName } from "./questions";

/** Headlines per holding, newest first. */
export const NEWS_PER_SHEET = 5;

const signed = (x: number) => pct(x, true);

class Sheet {
  private facts: Fact[] = [];
  private news = 0;
  add(text: string | null | undefined | false): void {
    if (text) this.facts.push({ id: `f${this.facts.length - this.news + 1}`, text });
  }
  headline(n: NewsItem): void {
    this.news++;
    this.facts.push({ id: `n${this.news}`, text: [n.publishedAt.slice(0, 10), n.publisher, n.topic, n.title].filter(Boolean).join(" · ") });
  }
  done(subject: string, title: string): FactSheet {
    return { subject, title, facts: this.facts };
  }
}

// How a sheet words a holding's verdict and trend: changesBetween reads them back from a stored night.
const WORD_FACT = "Counterfoil's word: ";
const TREND_FACT = "Trend: ";

const KIND_WORDS: Record<string, string> = { mf: "mutual fund", etf: "ETF", stock: "stock", crypto: "crypto", gold: "gold" };

export interface HoldingInput {
  instrumentId: number;
  name: string;
  kind: string;
  currency: string;
  /** Share of all investments, 0–1. */
  weight: number;
  verdict: Verdict | null;
  signal: SignalRow | null;
  card: FundCard | null;
  analysts: AnalystView | null;
  news: readonly NewsItem[];
}

export function holdingSheet(h: HoldingInput): FactSheet {
  const s = new Sheet();
  s.add(`Share of the family's investments: ${pct(h.weight)}`);
  if (h.verdict && h.verdict.word !== "none") s.add(`${WORD_FACT}${WORDS[h.verdict.word].label}, because ${h.verdict.reason}`);
  if (h.signal) {
    const view = technicalView(h.signal);
    if (view.checks.length > 0) s.add(`${TREND_FACT}${view.label} (${view.checks.filter((c) => c.bull === true).length} of ${view.checks.length} checks rising, ${view.checks.filter((c) => c.bull === false).length} falling)`);
    for (const c of view.checks) s.add(`${c.name}: ${c.value}`);
    const r = h.signal;
    s.add(r.ret1m !== null && `Price change over 1 month: ${signed(r.ret1m)}`);
    s.add(r.ret1y !== null && `Price change over 1 year: ${signed(r.ret1y)}`);
    s.add(`From its 52-week high: ${signed(-Math.abs(r.fromHigh))}`);
    for (const note of view.notes) s.add(note);
  }
  const f = h.card;
  if (f) {
    // The name and the figure from one source: INDmoney's index, or the index fund that stands in for it.
    const tri = f.benchmarkTri1y !== null;
    const index = tri ? f.benchmarkTriName : f.benchmark;
    const index1y = tri ? f.benchmarkTri1y : f.benchmark1y;
    s.add(f.return1y !== null && `Fund return over 1 year: ${signed(f.return1y)}${index1y !== null ? `; its index${index ? ` (${index})` : ""}: ${signed(index1y)}` : ""}`);
    const index3y = f.benchmarkTri3y ?? f.benchmark3y;
    s.add(f.return3y !== null && `Fund return a year over 3 years: ${signed(f.return3y)}${index3y !== null ? `; its index: ${signed(index3y)}` : ""}`);
    // A share, not a count: it is of the windows the index fund's history covers, fewer than rollingWindows when it is younger.
    s.add(f.rolling3yBeatShare !== null && f.rollingWindows ? `Beat its index in ${pct(f.rolling3yBeatShare, false, 0)} of rolling 3-year periods` : null);
    s.add(f.expenseRatio !== null && `Yearly fee (expense ratio): ${f.expenseRatio.toFixed(2)}%`);
    s.add(f.plan && `Plan: ${f.plan}`);
    s.add(f.sharpe3y !== null && `Return per unit of risk (Sharpe, 3 years): ${f.sharpe3y.toFixed(2)}${f.benchmarkSharpe3y !== null ? `; its index: ${f.benchmarkSharpe3y.toFixed(2)}` : ""}`);
    s.add(f.downCapture3y !== null && `Share of the index's falls it took (3 years): ${pct(f.downCapture3y)}`);
    s.add(f.maxDrawdown3y !== null && `Largest fall from a peak (3 years): ${signed(-Math.abs(f.maxDrawdown3y))}`);
    s.add(f.categoryRank3y !== null && f.categoryCount3y !== null && `Rank among ${f.categoryCount3y} funds of its category over 3 years: ${f.categoryRank3y}`);
  }
  const a = h.analysts;
  if (a && a.analysts > 0) {
    s.add(`Analysts covering it: ${a.analysts}${a.consensus ? `, consensus ${a.consensus.toLowerCase()}` : ""}${a.buyShare !== null ? `, ${pct(a.buyShare)} rate it buy` : ""}`);
    s.add(a.targetUpside !== null && `Analysts' average target vs today's price: ${signed(a.targetUpside)}`);
  }
  for (const n of h.news.slice(0, NEWS_PER_SHEET)) s.headline(n);
  return s.done(`holding:${h.instrumentId}`, `Holding: ${h.name} (${KIND_WORDS[h.kind] ?? h.kind}${h.currency !== "INR" ? `, priced in ${h.currency}` : ""})`);
}

export interface PortfolioInput {
  holdings: readonly { name: string; weight: number; word: Verdict["word"] }[];
  /** Share of investments by class label ("India equity" → 0.6). */
  mix: readonly [label: string, share: number][];
  reading: readonly ReadingLine[];
}

export function portfolioSheet(p: PortfolioInput): FactSheet {
  const s = new Sheet();
  s.add(`Holdings: ${p.holdings.length}`);
  s.add(p.mix.length > 0 && `Mix of investments: ${p.mix.map(([label, x]) => `${label} ${pct(x)}`).join(", ")}`);
  const top = [...p.holdings].sort((a, b) => b.weight - a.weight).slice(0, 3);
  s.add(top.length > 0 && `Largest holdings: ${top.map((h) => `${h.name} ${pct(h.weight)}`).join(", ")}`);
  const counts = (["continue", "watch", "review", "pause_sip", "exit"] as const).map((w) => [w, p.holdings.filter((h) => h.word === w)] as const).filter(([, hs]) => hs.length > 0);
  for (const [w, hs] of counts) s.add(`${WORDS[w].label}: ${hs.map((h) => h.name).join(", ")}`);
  for (const line of p.reading) s.add(`${line.topic}: ${line.text}`);
  return s.done("portfolio", "The family's investments, across everyone");
}

export function marketSheet(indices: readonly SignalRow[], reading: readonly ReadingLine[]): FactSheet {
  const s = new Sheet();
  for (const line of reading) s.add(`${line.topic}: ${line.text}`);
  for (const r of indices) {
    const view = technicalView(r);
    s.add(`${r.label}: ${view.checks.length > 0 ? view.label : "no trend yet"}${r.ret1m !== null ? `, 1 month ${signed(r.ret1m)}` : ""}${r.ret1y !== null ? `, 1 year ${signed(r.ret1y)}` : ""}, ${signed(-Math.abs(r.fromHigh))} from its 52-week high`);
  }
  return s.done("market", "Indian and US markets");
}

// ── what changed between two nights ─────────────────────────────────────────────────────────────────────

const TREND_ORDER: readonly TechnicalView["label"][] = ["Strong downtrend", "Downtrend", "Sideways", "Uptrend", "Strong uptrend"];
const WORD_ORDER: readonly string[] = (["exit", "pause_sip", "review", "watch", "continue"] satisfies Word[]).map((w) => WORDS[w].label);

export interface StateChange {
  /** "holding:12", or "market" for an index. */
  subject: string;
  name: string;
  what: "Word" | "Trend";
  from: string;
  to: string;
  better: boolean;
}

/** "Holding: Some Fund - Direct Plan (mutual fund)" → "Some Fund". */
const nameOf = (h: FactSheet) => plainName(h.title.replace(/^Holding: /, "").replace(/ \([^()]*\)$/, ""));

interface State {
  subject: string;
  name: string;
  what: StateChange["what"];
  value: string;
}

/** The words and trends a sheet states: the only facts whose change says something; the rest move every day. */
function statesOf(sheet: FactSheet): State[] {
  if (sheet.subject === "market") {
    return sheet.facts.flatMap((f) => {
      const at = f.text.indexOf(": ");
      const value = TREND_ORDER.find((t) => f.text.startsWith(t, at + 2));
      return at > 0 && value ? [{ subject: "market", name: f.text.slice(0, at), what: "Trend" as const, value }] : [];
    });
  }
  const name = nameOf(sheet);
  const read = (what: State["what"], prefix: string, values: readonly string[]) =>
    sheet.facts.flatMap((f) => {
      const value = f.text.startsWith(prefix) ? values.find((v) => f.text.startsWith(v, prefix.length)) : undefined;
      return value ? [{ subject: sheet.subject, name, what, value }] : [];
    });
  return [...read("Word", WORD_FACT, WORD_ORDER), ...read("Trend", TREND_FACT, TREND_ORDER)];
}

/** Words and trends that differ between two nights' sheets, worse ones first, a holding's word before its trend. */
export function changesBetween(before: readonly FactSheet[], now: readonly FactSheet[]): StateChange[] {
  const key = (s: State) => `${s.subject}|${s.name}|${s.what}`;
  const was = new Map(before.flatMap(statesOf).map((s) => [key(s), s.value]));
  return now
    .flatMap(statesOf)
    .flatMap((s) => {
      const from = was.get(key(s));
      if (from === undefined || from === s.value) return [];
      const order = s.what === "Word" ? WORD_ORDER : TREND_ORDER;
      return [{ subject: s.subject, name: s.name, what: s.what, from, to: s.value, better: order.indexOf(s.value) > order.indexOf(from) }];
    })
    .sort((a, b) => Number(a.better) - Number(b.better) || Number(b.what === "Word") - Number(a.what === "Word"));
}

// ── the question's sheet ────────────────────────────────────────────────────────────────────────────────

/** The app's own spending tags. Any other name is one the family typed, which could name a person: it goes in as "Other". */
const SHARED_CATEGORIES = new Set(
  "Bill,Business,Cash Withdrawal,Children,Credit Bill,Donation,EMI,Entertainment,Events,Fitness,Food & Drinks,Gift,Groceries,Hidden Charges,Home,Insurance,Medical,Misc.,Personal,Pet Care,Pocket Money,Services,Shopping,Subscription,Support,Tax,Top-up,Transport,Travel".toLowerCase().split(","),
);
const CATEGORIES_SHOWN = 5;

export interface WholePicture {
  night: Period;
  changes: readonly StateChange[];
  money: MoneyView;
  checks: readonly Check[];
  /** Funds and holdings with no verdict, and why. */
  unjudged: readonly { name: string; reason: string }[];
  /** Statement accounts with no recent row. */
  staleStatements: number;
}

const share = (part: number, whole: number) => pct(part / whole, false, 0);

/** The question's sheet: money flow, checks, what changed and what is missing, then investments, market and each holding. Shares, never rupees. */
export function askSheet(portfolio: FactSheet, market: FactSheet, holdings: readonly FactSheet[], whole: WholePicture): FactSheet {
  const s = new Sheet();
  const { night, money } = whole;
  s.add(night.change !== null && night.change !== 0 && `Since last night · Net worth ${night.change > 0 ? "rose" : "fell"}`);
  s.add(night.investments !== null && `Since last night · The family's investments moved ${signed(night.investments)}${night.nifty !== null ? `; Nifty 50 ${signed(night.nifty)}` : ""}`);
  for (const c of whole.changes) s.add(`Since last night · ${c.name}: ${c.what === "Word" ? "Counterfoil's word" : "trend"} went from ${c.from} to ${c.to}`);
  if (whole.changes.length === 0) s.add("Since last night · No trend and no word on a holding changed");

  const { now, usual } = money;
  if (now.earned > 0) s.add(`Money · This month so far: ${share(now.spent, now.earned)} of what came in was spent and ${share(now.invested, now.earned)} invested`);
  else s.add("Money · Nothing has come in yet this month");
  if (usual && usual.earned > 0) s.add(`Money · Usual month (the middle one of the last ${money.usualMonths}): ${share(usual.spent, usual.earned)} of what came in was spent, ${share(usual.invested, usual.earned)} invested, ${share(usual.left, usual.earned)} left over`);
  if (usual && usual.spent > 0) {
    s.add(`Money · Spending so far this month is ${share(now.spent, usual.spent)} of a whole usual month's`);
    const named = new Map<string, number>();
    for (const c of money.categories) {
      const name = c.category === UNTAGGED ? "No category" : SHARED_CATEGORIES.has(c.category.toLowerCase()) ? c.category : "Other";
      named.set(name, (named.get(name) ?? 0) + c.usual);
    }
    const top = [...named].filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]).slice(0, CATEGORIES_SHOWN);
    if (top.length > 0) s.add(`Money · Largest spending in a usual month: ${top.map(([name, x]) => `${name} ${share(x, usual.spent)}`).join(", ")}`);
    const untagged = named.get("No category") ?? 0;
    if (untagged > 0) s.add(`Missing · ${share(untagged, usual.spent)} of a usual month's spending has no tag`);
  }

  const plain = (text: string) => !text.includes("₹");
  for (const c of whole.checks) {
    const detail = [plain(c.value) ? c.value : null, plain(c.target) && /\d/.test(c.target) ? `target ${c.target}` : null].filter(Boolean).join(", ");
    if (c.pass === null) s.add(`Missing · ${c.label}: ${plain(c.value) ? c.value : "not known"}`);
    else s.add(`Checkup · ${c.label} ${c.pass ? "passes" : "fails"}${detail ? `: ${detail}` : ""}`);
  }
  for (const u of whole.unjudged) s.add(`Missing · No verdict on ${plainName(u.name)}: ${u.reason}`);
  s.add(whole.staleStatements > 0 && `Missing · ${whole.staleStatements} bank account${whole.staleStatements === 1 ? " waits" : "s wait"} for a new statement`);

  for (const f of portfolio.facts) s.add(`Investments · ${f.text}`);
  for (const f of market.facts) s.add(`Market · ${f.text}`);
  for (const h of holdings) for (const f of h.facts) if (f.id.startsWith("f")) s.add(`${nameOf(h)} · ${f.text}`);
  for (const h of holdings) for (const f of h.facts.filter((x) => x.id.startsWith("n")).slice(0, 2)) s.headline({ subject: h.subject, kind: "news", title: f.text, url: "", publisher: null, publishedAt: "", matters: 1, tone: null, topic: null, more: 0 });
  return s.done("ask", "The family's money: what comes in and goes out, investments and the market");
}
