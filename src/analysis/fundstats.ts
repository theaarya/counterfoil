import { addMonths, daysBetween } from "../lib/dates";
import { indexOnOrBefore, type Point } from "./indicators";

// Fund scorecard maths (the metrics Zerodha's "Why mutual funds are not performing?" and Varsity's risk-metrics
// chapter use): returns against the benchmark, rolling 3-year returns, volatility, Sharpe, Sortino, beta,
// up/down capture and drawdown. Pure functions over daily NAV series, oldest first.
// The benchmark is an index fund's NAV, so it carries dividends (like the index's total-return series) less
// that fund's small costs; the risk-free rate is a liquid fund's return over the same window.

export const RISK_WINDOW_MONTHS = 36;
/** Rolling 3-year windows are sampled every 5 trading days: enough to read the spread, small on CPU. */
const ROLLING_STEP = 5;

export interface FundStats {
  return1y: number | null;
  return3y: number | null;
  return5y: number | null;
  benchmark1y: number | null;
  benchmark3y: number | null;
  benchmark5y: number | null;
  /** Median of every rolling 3-year CAGR the history allows. */
  rolling3yMedian: number | null;
  /** Share of those windows in which the fund beat the benchmark. */
  rolling3yBeatShare: number | null;
  rollingWindows: number;
  /** Annualised standard deviation of monthly returns over 3 years. */
  volatility3y: number | null;
  sharpe3y: number | null;
  sortino3y: number | null;
  beta3y: number | null;
  upCapture3y: number | null;
  downCapture3y: number | null;
  maxDrawdown3y: number | null;
  riskFree3y: number | null;
}

function valueOn(points: readonly Point[], date: string): number | null {
  const i = indexOnOrBefore(points, date);
  // A value more than a week older than the date asked for means the series has a gap there.
  if (i < 0 || daysBetween((points[i] as Point).date, date) > 7) return null;
  return (points[i] as Point).close;
}

/** Annualised growth from `years` before the last point to it; null when the series is shorter. */
export function cagr(points: readonly Point[], years: number, asOf?: string): number | null {
  const end = asOf ?? points.at(-1)?.date;
  if (!end) return null;
  const start = addMonths(end, -12 * years);
  const first = points[0];
  if (!first || first.date > start) return null;
  const from = valueOn(points, start);
  const to = valueOn(points, end);
  if (!from || !to) return null;
  return (to / from) ** (1 / years) - 1;
}

/** Monthly returns over the `months` before `asOf`, on month anchors counted back from asOf; null if any is missing. */
export function monthlyReturns(points: readonly Point[], asOf: string, months = RISK_WINDOW_MONTHS): number[] | null {
  const values: number[] = [];
  for (let m = months; m >= 0; m--) {
    const v = valueOn(points, addMonths(asOf, -m));
    if (v === null) return null;
    values.push(v);
  }
  return values.slice(1).map((v, i) => v / (values[i] as number) - 1);
}

const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
function stdev(xs: readonly number[]): number {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}
const geoMean = (xs: readonly number[]) => xs.reduce((p, x) => p * (1 + x), 1) ** (1 / xs.length) - 1;

/** Largest fall from a running peak between `from` and the end of the series (negative, or 0). */
export function maxDrawdown(points: readonly Point[], from: string): number | null {
  const start = indexOnOrBefore(points, from);
  if (start < 0) return null;
  let peak = (points[start] as Point).close;
  let worst = 0;
  for (let i = start; i < points.length; i++) {
    const c = (points[i] as Point).close;
    if (c > peak) peak = c;
    worst = Math.min(worst, c / peak - 1);
  }
  return worst;
}

/** Median 3-year CAGR over every window the fund history allows, and the share that beat the benchmark. */
export function rolling3y(fund: readonly Point[], benchmark: readonly Point[]): { median: number | null; beatShare: number | null; windows: number } {
  const fundCagrs: number[] = [];
  let compared = 0;
  let beat = 0;
  for (let i = fund.length - 1; i >= 0; i -= ROLLING_STEP) {
    const end = (fund[i] as Point).date;
    const start = addMonths(end, -36);
    if ((fund[0] as Point).date > start) break;
    const from = valueOn(fund, start);
    if (!from) continue;
    const f = ((fund[i] as Point).close / from) ** (1 / 3) - 1;
    fundCagrs.push(f);
    const b0 = valueOn(benchmark, start);
    const b1 = valueOn(benchmark, end);
    if (b0 && b1) {
      compared++;
      if (f > (b1 / b0) ** (1 / 3) - 1) beat++;
    }
  }
  if (fundCagrs.length === 0) return { median: null, beatShare: null, windows: 0 };
  const sorted = [...fundCagrs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  return { median, beatShare: compared > 0 ? beat / compared : null, windows: fundCagrs.length };
}

/** Every scorecard figure for one fund as of `asOf`. Figures the history can't support are null. */
export function fundStats(fund: readonly Point[], benchmark: readonly Point[] | null, riskFree: readonly Point[] | null, asOf: string): FundStats {
  const bench = benchmark ?? [];
  const r = monthlyReturns(fund, asOf);
  const b = bench.length > 0 ? monthlyReturns(bench, asOf) : null;
  const rf = riskFree ? cagr(riskFree, 3, asOf) : null;
  const rfMonthly = rf === null ? null : (1 + rf) ** (1 / 12) - 1;

  let volatility3y: number | null = null;
  let sharpe3y: number | null = null;
  let sortino3y: number | null = null;
  if (r) {
    volatility3y = stdev(r) * Math.sqrt(12);
    if (rfMonthly !== null) {
      const excess = r.map((x) => x - rfMonthly);
      const annualExcess = mean(excess) * 12;
      sharpe3y = volatility3y > 0 ? annualExcess / volatility3y : null;
      const downside = Math.sqrt(mean(excess.map((x) => Math.min(0, x) ** 2))) * Math.sqrt(12);
      sortino3y = downside > 0 ? annualExcess / downside : null;
    }
  }

  let beta3y: number | null = null;
  let upCapture3y: number | null = null;
  let downCapture3y: number | null = null;
  if (r && b) {
    const mr = mean(r);
    const mb = mean(b);
    const cov = r.reduce((s, x, i) => s + (x - mr) * ((b[i] as number) - mb), 0) / (r.length - 1);
    const varB = stdev(b) ** 2;
    beta3y = varB > 0 ? cov / varB : null;
    const up = r.flatMap((x, i) => ((b[i] as number) > 0 ? [[x, b[i] as number] as const] : []));
    const down = r.flatMap((x, i) => ((b[i] as number) < 0 ? [[x, b[i] as number] as const] : []));
    if (up.length > 0) upCapture3y = geoMean(up.map(([x]) => x)) / geoMean(up.map(([, y]) => y));
    if (down.length > 0) downCapture3y = geoMean(down.map(([x]) => x)) / geoMean(down.map(([, y]) => y));
  }

  const roll = rolling3y(fund, bench);
  return {
    return1y: cagr(fund, 1, asOf),
    return3y: cagr(fund, 3, asOf),
    return5y: cagr(fund, 5, asOf),
    benchmark1y: bench.length > 0 ? cagr(bench, 1, asOf) : null,
    benchmark3y: bench.length > 0 ? cagr(bench, 3, asOf) : null,
    benchmark5y: bench.length > 0 ? cagr(bench, 5, asOf) : null,
    rolling3yMedian: roll.median,
    rolling3yBeatShare: roll.beatShare,
    rollingWindows: roll.windows,
    volatility3y,
    sharpe3y,
    sortino3y,
    beta3y,
    upCapture3y,
    downCapture3y,
    maxDrawdown3y: fund.length > 0 && (fund[0] as Point).date <= addMonths(asOf, -36) ? maxDrawdown(fund, addMonths(asOf, -36)) : null,
    riskFree3y: rf,
  };
}
