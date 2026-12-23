// Plain readings of the market and fund figures: what the numbers say together, in a line each, by the common rules of
// thumb in src/dashboard/glossary.tsx . Describes; never forecasts.

import { isIndexFund } from "./advice";
import { toneCount, type NewsTone } from "./news";
import type { AnalystView, FundCard, FundOverlap, MarketOverview, SignalRow } from "../db/markets";
import { rateRows } from "./fixedincome";
import { daysBetween } from "../lib/dates";
import { overlapWord } from "./overlap";

export type Direction = "up" | "down" | "flat";

export interface ReadingLine {
  topic: string;
  dir: Direction;
  text: string;
  /** Where the figures behind the line are. */
  href?: string;
}

export interface TechCheck {
  key: "ema200" | "cross" | "sma50" | "ret3m" | "rsi";
  name: string;
  value: string;
  /** true bullish, false bearish, null neither. */
  bull: boolean | null;
}

export interface TechnicalView {
  label: "Strong uptrend" | "Uptrend" | "Sideways" | "Downtrend" | "Strong downtrend";
  dir: Direction;
  /** Bullish checks less bearish ones, out of `checks.length`. */
  score: number;
  checks: TechCheck[];
  notes: string[];
}

const pct = (x: number, digits = 1) => `${(Math.abs(x) * 100).toFixed(digits)}%`;
const crore = (n: number) => `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.abs(n))} cr`;

const signed = (x: number, digits = 1) => `${x >= 0 ? "+" : "−"}${pct(x, digits)}`;
/** RSI between these is neither bullish nor bearish. */
const RSI_BAND = [45, 55] as const;

/**
 * Direction from the five checks most traders read first: price against the 200-day EMA, the 50-day average against the
 * 200-day (golden or death cross), price against the 50-day, the 3-month change and RSI. Each bullish check counts +1,
 * each bearish −1; the net share of checks gives the label. Checks without data are left out.
 */
export function technicalView(s: SignalRow): TechnicalView {
  const checks: TechCheck[] = [];
  if (s.distEma200 !== null && s.trend !== null) checks.push({ key: "ema200", name: s.trend === "below" ? "Below 200-day average" : s.trend === "near" ? "On 200-day average" : "Above 200-day average", value: signed(s.distEma200), bull: s.trend === "near" ? null : s.trend === "above" });
  if (s.sma50 !== null && s.sma200 !== null) checks.push({ key: "cross", name: s.sma50 >= s.sma200 ? "50-day over 200-day" : "50-day under 200-day", value: signed(s.sma50 / s.sma200 - 1), bull: s.sma50 >= s.sma200 });
  if (s.sma50 !== null) checks.push({ key: "sma50", name: s.close >= s.sma50 ? "Above 50-day" : "Below 50-day", value: signed(s.close / s.sma50 - 1), bull: s.close >= s.sma50 });
  if (s.ret3m !== null) checks.push({ key: "ret3m", name: "3 months", value: signed(s.ret3m), bull: s.ret3m > 0 });
  if (s.rsi14 !== null) checks.push({ key: "rsi", name: "RSI", value: String(Math.round(s.rsi14)), bull: s.rsi14 > RSI_BAND[1] ? true : s.rsi14 < RSI_BAND[0] ? false : null });

  const score = checks.filter((c) => c.bull === true).length - checks.filter((c) => c.bull === false).length;
  const r = checks.length > 0 ? score / checks.length : 0;
  const label = r >= 0.7 ? "Strong uptrend" : r >= 0.3 ? "Uptrend" : r <= -0.7 ? "Strong downtrend" : r <= -0.3 ? "Downtrend" : "Sideways";
  const notes: string[] = [];
  if (s.rsiZone === "oversold") notes.push("RSI under 30: fell fast; short bounces are common.");
  if (s.rsiZone === "overbought") notes.push("RSI over 70: rose fast; it often cools before going higher.");
  if (s.trend === "near") notes.push("Sitting on its 200-day average, where long-term trends hold or break.");
  if (s.drawdownZone === "bear") notes.push(`${pct(s.fromHigh, 0)} below its 52-week high: a bear market for it.`);
  else if (s.drawdownZone === "correction") notes.push(`${pct(s.fromHigh, 0)} below its 52-week high: a correction.`);
  else if (s.fromHigh > -0.02) notes.push("At or near its 52-week high.");
  return { label, dir: r >= 0.3 ? "up" : r <= -0.3 ? "down" : "flat", score, checks, notes };
}

const names = (rows: SignalRow[]) => (rows.length > 0 && rows.length <= 3 ? ` (${rows.map((r) => r.label).join(", ")})` : "");

/** The Nifty's direction and where it sits, and how many indices are rising. */
function trendLine(indices: SignalRow[]): ReadingLine | null {
  const nifty = indices.find((s) => s.series === "nse:Nifty 50");
  if (!nifty || nifty.distEma200 === null) return null;
  const v = technicalView(nifty);
  const ema = `${pct(nifty.distEma200)} ${nifty.distEma200 >= 0 ? "above" : "below"} its 200-day average`;
  const high = nifty.drawdownZone === "bear" ? `, ${pct(nifty.fromHigh, 0)} off its high (bear market)` : nifty.drawdownZone === "correction" ? `, ${pct(nifty.fromHigh, 0)} off its high (correction)` : nifty.fromHigh > -0.05 ? ", near its high" : "";
  // Indian indices only: the US ones have their own line.
  const rising = indices.filter((s) => s.series.startsWith("nse:")).map(technicalView).filter((x) => x.checks.length > 0);
  const others = rising.length > 1 ? `; ${rising.filter((x) => x.dir === "up").length} of ${rising.length} indices rising` : "";
  return { topic: "Trend", href: "#indices", dir: v.dir, text: `Nifty 50 ${v.label.toLowerCase()}, ${ema}${high}${others}` };
}

/** VIX below this reads calm: India's VIX runs lower than the US one. */
export const VIX_CALM = { india: 12, us: 15 } as const;
export const mmiWord = (v: number) => (v < 30 ? "extreme fear" : v < 50 ? "fear" : v < 70 ? "greed" : "extreme greed");
export const vixWord = (v: number, calm: number) => (v < calm ? "calm" : v < 20 ? "normal" : v < 30 ? "nervous" : "fearful");

/** The mood index about a month and a year before its latest reading, where one is kept from around then. */
export function moodBefore(points: readonly { date: string; value: number }[]): string | null {
  const last = points.at(-1);
  if (!last) return null;
  const around = (from: number, to: number) => points.findLast((p) => daysBetween(p.date, last.date) >= from && daysBetween(p.date, last.date) <= to);
  const says = ([[around(27, 38), "a month ago"], [around(350, 380), "a year ago"]] as const).flatMap(([p, when]) => (p ? [`${Math.round(p.value)} ${when}`] : []));
  return says.length > 0 ? says.join(", ") : null;
}

/** Markets close for at most this many days in a row; a longer gap means days that weren't read. */
const MOST_CLOSED_DAYS = 6;
/** The readings since they come daily: older ones with days missing between them would draw a line nobody measured. */
export function dailySince<T extends { date: string }>(points: readonly T[]): T[] {
  let from = points.length - 1;
  while (from > 0 && daysBetween(points[from - 1]!.date, points[from]!.date) <= MOST_CLOSED_DAYS) from--;
  return points.slice(Math.max(0, from));
}

/** One line each for trend, mood, money flows, valuation, the US and rates, from whatever readings exist. */
export function marketReading(o: MarketOverview): ReadingLine[] {
  const get = (k: string) => o.readings[k]?.value;
  const lines: ReadingLine[] = [];
  const trend = trendLine(o.indices);
  if (trend) lines.push(trend);

  const mmi = get("mmi");
  const vix = get("vix");
  if (mmi !== undefined || vix !== undefined) {
    const parts = [mmi !== undefined ? `${mmiWord(mmi)} (${Math.round(mmi)}/100)` : null, vix !== undefined ? `VIX ${vixWord(vix, VIX_CALM.india)} (${vix.toFixed(1)})` : null].filter(Boolean);
    lines.push({ topic: "Mood", href: "/markets/mood", dir: mmi === undefined ? (vix! >= 20 ? "down" : "flat") : mmi < 50 ? "down" : "up", text: parts.join(", ") });
  }

  // The longest window with data: flows are kept from the first night they were collected. Funds' flows sit beside
  // foreign ones only over the same days (SEBI reports about 3 days after NSDL), else foreign flows stand alone.
  const fpiDay = o.readings.fpi_equity_cr;
  const mfDay = o.readings.mf_equity_cr;
  const windows: [number | null, number | null, string][] = [
    o.paired20d ? [o.paired20d.fpi, o.paired20d.mf, "in 20 days"] : [o.fpi20d, null, "in 20 days"],
    o.paired5d ? [o.paired5d.fpi, o.paired5d.mf, "in 5 days"] : [o.fpi5d, null, "in 5 days"],
    [fpiDay?.value ?? null, mfDay && mfDay.asOf === fpiDay?.asOf ? mfDay.value : null, "on the last day reported"],
  ];
  const flow = windows.find(([fpiSum]) => fpiSum !== null);
  if (flow) {
    const [fpiSum, mfSum, span] = flow as [number, number | null, string];
    const fpi = `Foreign investors ${fpiSum < 0 ? "sold" : "bought"} ${crore(fpiSum)} ${span}`;
    const mf = mfSum === null ? "" : fpiSum < 0 && mfSum > 0 ? (mfSum >= -fpiSum ? `; Indian funds bought more (${crore(mfSum)})` : `; Indian funds bought ${crore(mfSum)}, less than that`) : `; Indian funds ${mfSum < 0 ? "sold" : "bought"} ${crore(mfSum)}`;
    const net = fpiSum + (mfSum ?? 0);
    lines.push({ topic: "Money", href: "/markets/flows", dir: net > 0 ? "up" : net < 0 ? "down" : "flat", text: fpi + mf });
  }

  const pe = get("pe:Nifty 50");
  const rank = get("pe_pct:Nifty 50");
  if (pe !== undefined && rank !== undefined) {
    const word = rank < 20 ? "cheap for its history" : rank > 80 ? "expensive for its history" : "in its normal range";
    lines.push({ topic: "Value", href: "/markets/value", dir: rank < 20 ? "up" : rank > 80 ? "down" : "flat", text: `Nifty P/E ${pe.toFixed(1)}: ${word}, above ${Math.round(rank)}% of past days` });
  }


  const usVix = get("us_vix");
  const spx = get("spx_vs_125d");
  if (usVix !== undefined || spx !== undefined) {
    const parts = [spx !== undefined ? `S&P 500 ${pct(spx)} ${spx >= 0 ? "above" : "below"} its 6-month average` : null, usVix !== undefined ? `VIX ${vixWord(usVix, VIX_CALM.us)} (${usVix.toFixed(1)})` : null].filter(Boolean);
    lines.push({ topic: "US", dir: spx === undefined ? "flat" : spx >= 0 ? "up" : "down", text: parts.join(", ") });
  }
  const best = rateRows(o.readings).find((r) => !r.taxFree && !r.minAge);
  const repo = o.readings.rbi_repo;
  if (best || repo) {
    const text = [repo ? `Repo ${repo.value.toFixed(2)}%` : null, best ? `highest taxable open to all: ${best.name} ${best.rate.toFixed(2)}%` : null].filter(Boolean).join("; ");
    lines.push({ topic: "Rates", dir: "flat", text, href: "#rates" });
  }
  return lines;
}

/** One line on a fund: does it earn its place against its index and its peers. */
export function fundVerdict(f: FundCard, beatTarget: number, downTarget: number): ReadingLine | null {
  const beat = f.rolling3yBeatShare;
  const down = f.downCapture3y;
  if (beat === null && down === null) return null;
  const record = beat === null ? null : beat >= beatTarget ? "usually beats its index" : beat >= 0.4 ? `beats its index about half the time (${pct(beat, 0)})` : `usually trails its index (beat it ${pct(beat, 0)} of the time)`;
  const falls = down === null ? null : down < downTarget ? "falls less than the market" : down <= 1.05 ? "falls about as much as the market" : "falls more than the market";
  const ok = (beat === null || beat >= beatTarget) && (down === null || down < downTarget);
  const weak = beat !== null && beat < 0.4;
  const text = [record, falls].filter(Boolean).join(" and ");
  return { topic: "Reading", dir: ok ? "up" : weak ? "down" : "flat", text: `${text[0]!.toUpperCase()}${text.slice(1)}${weak ? "; an index fund would likely have done better" : ""}` };
}

/** An average target this close to the price says nothing either way. */
const TARGET_FLAT = 0.05;

/**
 * One holding three ways: what it is worth on its own figures (a fund's record, or analysts' target for a share),
 * which way its price goes, and what is being said about it. Each says so when there is nothing to read.
 */
export function threeViews(h: { record: ReadingLine | null; analysts: Pick<AnalystView, "analysts" | "buyShare" | "targetUpside"> | null; signal: SignalRow | null; tone: NewsTone; kind: string; hasNews: boolean }): ReadingLine[] {
  const target = h.analysts?.targetUpside ?? null;
  const fundamental: Omit<ReadingLine, "topic"> = h.record
    ? { dir: h.record.dir, text: h.record.text.charAt(0).toUpperCase() + h.record.text.slice(1), href: "#scorecard" }
    : target !== null
      ? { dir: Math.abs(target) < TARGET_FLAT ? "flat" : target > 0 ? "up" : "down", text: `Analysts' average target is ${pct(target)} ${target >= 0 ? "above" : "below"} the price; targets tend to run high`, href: "#analysts" }
      : { dir: "flat", text: ["stock", "mf", "etf"].includes(h.kind) ? "No figures for it yet" : "No earnings or record to judge it by" };

  const view = h.signal ? technicalView(h.signal) : null;
  const technical: Omit<ReadingLine, "topic"> =
    view && view.checks.length > 0
      ? { dir: view.dir, text: `${view.label}: ${view.checks.filter((c) => c.bull === true).length} of ${view.checks.length} price checks point up`, href: "#direction" }
      : { dir: "flat", text: "Too little price history" };

  const news = toneCount(h.tone);
  const buy = h.analysts?.buyShare ?? null;
  const said = [news ? `This week's news: ${news}` : h.tone.unread > 0 ? "This week's news isn't read for good or bad yet" : "No news this week that matters", buy === null ? null : `${pct(buy, 0)} of ${h.analysts!.analysts} analysts rate it a buy`].filter(Boolean).join("; ");
  const net = h.tone.good - h.tone.bad;
  return [
    { topic: "Fundamental", ...fundamental },
    { topic: "Technical", ...technical },
    { topic: "Sentiment", dir: net > 0 ? "up" : net < 0 ? "down" : "flat", text: said, href: buy !== null ? "#analysts" : h.hasNews ? "#news" : undefined },
  ];
}

/** Your holdings' directions, funds against their index and how spread the money is: the top of Wealth. */
export function portfolioReading(holdings: SignalRow[], cards: FundCard[], overlap: FundOverlap | null, beatTarget: number): ReadingLine[] {
  const lines: ReadingLine[] = [];
  const views = holdings.map((h) => ({ h, v: technicalView(h) })).filter(({ v }) => v.checks.length > 0);
  if (views.length > 0) {
    const by = (d: Direction) => views.filter(({ v }) => v.dir === d).map(({ h }) => h);
    const [up, flat, down] = [by("up"), by("flat"), by("down")];
    const text = [`${up.length} of ${views.length} rising`, flat.length > 0 ? `${flat.length} sideways${names(flat)}` : null, down.length > 0 ? `${down.length} falling${names(down)}` : null].filter(Boolean).join(", ");
    lines.push({ topic: "Yours", dir: up.length > views.length / 2 ? "up" : down.length > views.length / 2 ? "down" : "flat", text, href: "#holdings" });
  }

  // Active funds only: an index fund is meant to match its index, not beat it.
  const scored = cards.filter((c) => c.rolling3yBeatShare !== null && !isIndexFund("", c.name, c.category));
  if (scored.length > 0) {
    const beat = scored.filter((c) => c.rolling3yBeatShare! >= beatTarget);
    const trail = scored.filter((c) => c.rolling3yBeatShare! < 0.4).map((c) => c.name.replace(/\s*-\s*(direct|regular)\b.*$/i, ""));
    const text = `${beat.length} of ${scored.length} usually beat${beat.length === 1 ? "s" : ""} ${scored.length === 1 ? "its" : "their"} index${trail.length > 0 ? `; ${trail.join(", ")} usually trail${trail.length === 1 ? "s" : ""} it` : ""}`;
    lines.push({ topic: "Funds", dir: trail.length > 0 ? "down" : beat.length === scored.length ? "up" : "flat", text, href: "#holdings" });
  }
  if (overlap && overlap.look.top.length > 0) {
    const top = overlap.look.top[0]!;
    const pair = overlap.pairs[0];
    const text = `Biggest stock, through funds and shares: ${top.name} at ${pct(top.share)}, top ${overlap.look.top.length} at ${pct(overlap.look.topShare, 0)}${pair ? `; most alike funds share ${Math.round(pair.overlap)}% (${overlapWord(pair.overlap)})` : ""}`;
    lines.push({ topic: "Spread", dir: top.share > 0.1 || (pair?.overlap ?? 0) > 50 ? "down" : "flat", text, href: overlap.pairs.length > 0 ? "/wealth/inside#overlap" : "/wealth/inside#look-through" });
  }
  return lines;
}
