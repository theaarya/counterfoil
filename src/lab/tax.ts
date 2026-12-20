// Capital gains tax for the rule lab: today's rates from the app's own tax rules (src/analysis/tax.ts), applied to
// every year of a backtest so strategies are compared under one set of rules.

import { lossesOf, RULES, setOffLosses, type CarriedLoss, type GainClass, type Gains } from "../analysis/tax";

export type { CarriedLoss, GainClass, Gains };

export type Sleeve = "india" | "us" | "gold" | "debt";
export const SLEEVES: readonly Sleeve[] = ["india", "us", "gold", "debt"];

export interface SleeveTax {
  /** Held more than this many months is long term; null = always at slab (debt funds bought after Mar 2023). */
  longAfterMonths: number | null;
  short: "slab" | "equityShort";
  long: "long" | "longExempt";
}

export interface TaxRules {
  /** Marginal slab rate with cess, e.g. 0.312 for 30% + 4%. */
  slab: number;
  /** Short-term gains on listed equity, before cess. */
  equityShortRate: number;
  /** Long-term gains, before cess. */
  longRate: number;
  cess: number;
  /** Long-term gains on listed equity up to this much a year are tax free. */
  longExemption: number;
  /** Losses carry forward this many years. */
  carryYears: number;
  sleeves: Record<Sleeve, SleeveTax>;
}

/** Capital losses carry forward this many years. */
const LOSS_CARRY_YEARS = 8;

export function taxRules(slab: number): TaxRules {
  return {
    slab,
    equityShortRate: RULES.equityStcgRate,
    longRate: RULES.ltcgRate,
    cess: RULES.cess,
    longExemption: RULES.equityLtcgExempt,
    carryYears: LOSS_CARRY_YEARS,
    sleeves: {
      india: { longAfterMonths: RULES.longTermMonths.listed, short: "equityShort", long: "longExempt" },
      // Foreign shares are unlisted in India: slab rate until long term, then the long-term rate with no exemption.
      us: { longAfterMonths: RULES.longTermMonths.unlisted, short: "slab", long: "long" },
      gold: { longAfterMonths: RULES.longTermMonths.listed, short: "slab", long: "long" },
      debt: { longAfterMonths: null, short: "slab", long: "long" },
    },
  };
}

export const emptyGains = (): Gains => ({ slab: 0, equityShort: 0, long: 0, longExempt: 0 });

export function gainClass(rules: TaxRules, sleeve: Sleeve, monthsHeld: number): GainClass {
  const s = rules.sleeves[sleeve];
  return s.longAfterMonths != null && monthsHeld > s.longAfterMonths ? s.long : s.short;
}

export interface Carried {
  short: CarriedLoss[];
  long: CarriedLoss[];
}

/**
 * Tax for one financial year. Losses net within their class first; long-term losses then go against long-term
 * gains only, short-term losses against any gain, highest rate first. The yearly exemption applies to what is
 * left of listed-equity long-term gains. Unused losses carry forward `carryYears`.
 */
export function yearTax(gains: Gains, carried: Carried, fy: number, rules: TaxRules): { tax: number; carried: Carried } {
  const live = (pool: CarriedLoss[]) => pool.filter((l) => l.amount > 0 && fy - l.fy <= rules.carryYears);
  // Current year first, then oldest carried.
  const losses = lossesOf(gains);
  const shortPool = [{ fy, amount: losses.short }, ...live(carried.short).map((l) => ({ ...l }))];
  const longPool = [{ fy, amount: losses.long }, ...live(carried.long).map((l) => ({ ...l }))];

  const rate: Gains = {
    slab: rules.slab,
    equityShort: rules.equityShortRate * (1 + rules.cess),
    long: rules.longRate * (1 + rules.cess),
    longExempt: rules.longRate * (1 + rules.cess),
  };
  const left = setOffLosses(gains, rate, shortPool, longPool);
  const taxable: Gains = { ...left, longExempt: Math.max(0, left.longExempt - rules.longExemption) };
  const tax = (Object.keys(taxable) as GainClass[]).reduce((sum, cls) => sum + taxable[cls] * rate[cls], 0);
  return { tax, carried: { short: live(shortPool), long: live(longPool) } };
}

/** Financial year (April to March) of a "YYYY-MM" month, named by its starting year. */
export function fyOf(month: string): number {
  const [year = 0, m = 1] = month.split("-").map(Number);
  return m >= 4 ? year : year - 1;
}

export const isFyEnd = (month: string) => month.endsWith("-03");
