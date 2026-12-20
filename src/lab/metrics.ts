// Risk and return figures for a simulated run, from its time-weighted monthly returns (which ignore when money
// went in) and its cash flows (which don't).

import { xirr } from "../valuation/xirr";

export interface RiskStats {
  /** Annualised time-weighted return. */
  cagr: number;
  /** Deepest fall from a peak, as a negative fraction. */
  maxDrawdown: number;
  /** Worst annualised return over any 36 months; null for runs shorter than that. */
  worst3y: number | null;
  /** Longest run of months spent below an earlier peak. */
  longestUnderwater: number;
}

const WORST_WINDOW = 36;

export function riskStats(returns: readonly number[]): RiskStats {
  const index = [1];
  for (const r of returns) index.push((index.at(-1) as number) * (1 + r));
  let peak = 1;
  let maxDrawdown = 0;
  let underwater = 0;
  let longestUnderwater = 0;
  for (const v of index) {
    if (v >= peak) {
      peak = v;
      underwater = 0;
    } else {
      underwater++;
      longestUnderwater = Math.max(longestUnderwater, underwater);
      maxDrawdown = Math.min(maxDrawdown, v / peak - 1);
    }
  }
  let worst3y: number | null = null;
  for (let i = WORST_WINDOW; i < index.length; i++) {
    const annual = ((index[i] as number) / (index[i - WORST_WINDOW] as number)) ** (12 / WORST_WINDOW) - 1;
    worst3y = worst3y == null ? annual : Math.min(worst3y, annual);
  }
  const cagr = returns.length ? (index.at(-1) as number) ** (12 / returns.length) - 1 : 0;
  return { cagr, maxDrawdown, worst3y, longestUnderwater };
}

/** Last day of a "YYYY-MM" month. */
export function monthEndDate(month: string): string {
  const [y = 0, m = 1] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Return on a SIP of `monthly` paid at each month end, worth `final` at the last one. */
export function sipXirr(months: readonly string[], monthly: number, final: number): number | null {
  const flows = months.map((m) => ({ date: monthEndDate(m), amount: -monthly }));
  flows.push({ date: monthEndDate(months.at(-1) as string), amount: final });
  return xirr(flows);
}

/** Value at quantile q (0..1) of numbers, by linear interpolation. */
export function quantile(values: readonly number[], q: number): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (pos - lo);
}
