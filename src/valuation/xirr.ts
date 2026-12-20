import { DAYS_PER_YEAR, daysBetween } from "../lib/dates";

export interface CashFlow {
  date: string;
  /** Negative = money put in, positive = money out or current value. */
  amount: number;
}

const NEWTON_MAX_ITERATIONS = 100;
const BISECTION_MAX_ITERATIONS = 300;
const RATE_TOLERANCE = 1e-10;
const LOWEST_RATE = -0.999999;
const HIGHEST_RATE_SEARCH = 1e6;

function presentValue(flows: { years: number; amount: number }[], rate: number): number {
  return flows.reduce((sum, f) => sum + f.amount / (1 + rate) ** f.years, 0);
}

function derivative(flows: { years: number; amount: number }[], rate: number): number {
  return flows.reduce((sum, f) => sum - (f.years * f.amount) / (1 + rate) ** (f.years + 1), 0);
}

/**
 * Annualised internal rate of return for dated cash flows (Excel XIRR, actual/365).
 * Newton-Raphson from 10%; if it diverges, leaves the domain or stalls, bisection over a
 * bracket that has a sign change. Returns null when no rate exists (all flows one sign,
 * or every flow on one day).
 */
export function xirr(cashFlows: CashFlow[]): number | null {
  const flows = cashFlows.filter((f) => f.amount !== 0);
  if (!flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0)) return null;
  const start = flows.map((f) => f.date).sort()[0] as string;
  const timed = flows.map((f) => ({ years: daysBetween(start, f.date) / DAYS_PER_YEAR, amount: f.amount }));
  if (timed.every((f) => f.years === 0)) return null;
  const scale = Math.max(...timed.map((f) => Math.abs(f.amount)));

  let rate = 0.1;
  for (let i = 0; i < NEWTON_MAX_ITERATIONS; i++) {
    const value = presentValue(timed, rate);
    const slope = derivative(timed, rate);
    if (!Number.isFinite(value) || !Number.isFinite(slope) || slope === 0) break;
    const next = rate - value / slope;
    if (!Number.isFinite(next) || next <= LOWEST_RATE) break;
    if (Math.abs(next - rate) < RATE_TOLERANCE) {
      if (Math.abs(presentValue(timed, next)) < scale * 1e-6) return next;
      break;
    }
    rate = next;
  }

  let low = LOWEST_RATE;
  let high = 1;
  let lowValue = presentValue(timed, low);
  while (Math.sign(presentValue(timed, high)) === Math.sign(lowValue) && high < HIGHEST_RATE_SEARCH) high *= 2;
  if (Math.sign(presentValue(timed, high)) === Math.sign(lowValue)) return null;
  for (let i = 0; i < BISECTION_MAX_ITERATIONS; i++) {
    const mid = (low + high) / 2;
    const midValue = presentValue(timed, mid);
    if (Math.abs(high - low) < RATE_TOLERANCE) return mid;
    if (Math.sign(midValue) === Math.sign(lowValue)) {
      low = mid;
      lowValue = midValue;
    } else {
      high = mid;
    }
  }
  return (low + high) / 2;
}
