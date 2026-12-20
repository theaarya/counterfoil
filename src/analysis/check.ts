import type { FundStats } from "./fundstats";
import type { Mix, Sleeve } from "./advice";
import { SLEEVES } from "./advice";
import type { Pair } from "./overlap";

// Before buying something: what the record says against it, and what it would do to the portfolio. Facts with the
// figure beside each; what to do with them is the reader's decision.

export interface CheckFacts {
  name: string;
  kind: "mf" | "stock";
  plan: "direct" | "regular" | null;
  indexName: string;
  stats: FundStats;
  /** Years of prices behind the figures. */
  years: number;
  worstFall: { share: number; years: number } | null;
  /** Held already, in rupees. */
  held: number;
  amount: number;
  investments: number;
  pairs: Pair[];
  /** For a share: how much of it the family already holds through its funds, in rupees. */
  throughFunds: number;
  sleeve: Sleeve | null;
  mixAfter: Mix | null;
  target: Mix | null;
}

export interface Point {
  text: string;
  /** "against" counts against buying, "know" is worth knowing. */
  side: "against" | "know";
}

const pc = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;
/** One holding past this share of investments carries the portfolio's result on its own. */
const BIG_SHARE = 0.1;
const ALIKE_PCT = 50;
const SHORT_RECORD_YEARS = 5;
const BEAT_HALF = 0.5;
const MIX_OVER = 0.05;

/** Share of investments the holding would be once `amount` more is in it. */
export const shareAfter = (f: Pick<CheckFacts, "held" | "amount" | "investments">) => (f.investments + f.amount > 0 ? (f.held + f.amount) / (f.investments + f.amount) : 0);

export function checkPoints(f: CheckFacts): Point[] {
  const out: Point[] = [];
  const add = (side: Point["side"], text: string) => out.push({ side, text });
  if (f.plan === "regular") add("against", "This is the regular plan: part of every year's return goes to a distributor. The direct plan holds the same portfolio without that cost");
  for (const [years, own, index] of [["5", f.stats.return5y, f.stats.benchmark5y], ["3", f.stats.return3y, f.stats.benchmark3y]] as const) {
    if (own === null || index === null) continue;
    if (own < index) add("against", `Behind the ${f.indexName} over ${years} years: ${pc(own, 1)} a year against ${pc(index, 1)}`);
    else add("know", `Ahead of the ${f.indexName} over ${years} years: ${pc(own, 1)} a year against ${pc(index, 1)}. Past leads rarely last`);
    break;
  }
  if (f.stats.rolling3yBeatShare !== null && f.stats.rolling3yBeatShare < BEAT_HALF) add("against", `It beat the ${f.indexName} in only ${pc(f.stats.rolling3yBeatShare)} of all 3-year stretches`);
  if (f.worstFall) add("against", `It has fallen ${pc(Math.abs(f.worstFall.share))} from a high within the last ${f.worstFall.years} year${f.worstFall.years === 1 ? "" : "s"}${f.amount > 0 ? `: ₹${f.amount.toLocaleString("en-IN")} would have shrunk to ₹${Math.round(f.amount * (1 - Math.abs(f.worstFall.share))).toLocaleString("en-IN")}` : ""}`);
  if (f.years < SHORT_RECORD_YEARS) add("against", `Only ${f.years < 1 ? "months" : `${Math.floor(f.years)} year${Math.floor(f.years) === 1 ? "" : "s"}`} of prices: too short to have seen a full rise and fall`);
  const after = shareAfter(f);
  if (f.kind === "stock" && after > BIG_SHARE) add("against", `One company would be ${pc(after)} of your investments`);
  else if (after > 0 && f.amount > 0) add("know", `It would be ${pc(after)} of your investments`);
  if (f.held > 0) add("know", `You already hold it: ${pc(f.held / Math.max(1, f.investments))} of your investments`);
  if (f.throughFunds > 0) add("know", `Your funds already hold it for you: ${pc(f.throughFunds / Math.max(1, f.investments), 1)} of your investments`);
  const alike = f.pairs[0];
  if (alike && alike.overlap >= ALIKE_PCT) add("against", `${pc(alike.overlap / 100)} of it is the same as ${alike.b}, which you hold`);
  else if (alike) add("know", `Most like your ${alike.b}: ${pc(alike.overlap / 100)} the same`);
  if (f.target && f.mixAfter && f.sleeve) {
    const gap = f.mixAfter[f.sleeve] - f.target[f.sleeve];
    if (gap > MIX_OVER) add("against", `${SLEEVES[f.sleeve]} would be ${pc(f.mixAfter[f.sleeve])} against your target of ${pc(f.target[f.sleeve])}`);
    else if (gap < 0) add("know", `${SLEEVES[f.sleeve]} is below your target, so this moves towards it`);
  } else if (!f.target) add("know", "No target mix is set, so nothing says whether this fits it");
  return out.sort((a, b) => Number(a.side === "know") - Number(b.side === "know"));
}
