// Fixed income rates side by side, before and after each person's tax. Rates come from RBI's and NSI's pages
// each night (market_daily) and are shown as stated; this module only names them and applies tax rules. It describes, it doesn't advise.

export interface FixedIncomeOption {
  /** market_daily metric holding the rate, in percent. */
  metric: string;
  name: string;
  /** Tenor or condition, a few words. */
  meta: string;
  /** Interest exempt from income tax (PPF and Sukanya Samriddhi: EEE). */
  taxFree?: boolean;
  /** Open only from this age (Senior Citizens' Savings Scheme). */
  minAge?: number;
  /** The low end of a range stored as a separate metric (banks' term deposit rates). */
  lowMetric?: string;
}

/** RBI Floating Rate Savings Bonds 2020 (Taxable) pay the NSC rate plus this, reset each 1 January and 1 July. */
export const FRSB_SPREAD = 0.35;
export const FRSB_RESET_MONTHS = ["01", "07"];
/** DICGC insures deposits up to this per depositor per bank (small finance banks included; NBFC and company FDs are not). */
export const DICGC_COVER = 500_000;

export const FIXED_INCOME: FixedIncomeOption[] = [
  { metric: "ss_ppf", name: "PPF", meta: "15 years · tax-free", taxFree: true },
  { metric: "ss_ssy", name: "Sukanya Samriddhi", meta: "for a girl under 10 · tax-free", taxFree: true },
  { metric: "ss_scss", name: "Senior Citizens' Savings", meta: "5 years · age 60+", minAge: 60 },
  { metric: "frsb", name: "RBI Floating Rate Bond", meta: "7 years · paid every half-year" },
  { metric: "ss_nsc", name: "NSC", meta: "5 years" },
  { metric: "ss_td_5y", name: "Post office deposit", meta: "5 years" },
  { metric: "ss_td_3y", name: "Post office deposit", meta: "3 years" },
  { metric: "ss_td_1y", name: "Post office deposit", meta: "1 year" },
  { metric: "ss_kvp", name: "Kisan Vikas Patra", meta: "doubles the sum" },
  { metric: "ss_mis", name: "Post office monthly income", meta: "5 years · paid monthly" },
  { metric: "ss_rd_5y", name: "Post office RD", meta: "5 years · monthly deposits" },
  { metric: "bank_fd_high", name: "Bank FD", meta: "over 1 year · range across banks", lowMetric: "bank_fd_low" },
  { metric: "bank_savings", name: "Savings account", meta: "any time" },
  { metric: "gsec_10y", name: "10-year G-sec", meta: "yield" },
  { metric: "tbill_364d", name: "T-bill", meta: "364 days" },
  { metric: "tbill_91d", name: "T-bill", meta: "91 days" },
];

export interface Reading {
  value: number;
  asOf: string;
}

export interface RateRow extends FixedIncomeOption {
  /** Percent. */
  rate: number;
  low: number | null;
  asOf: string;
}

/** The options with a stored rate, highest first. The floating rate bond is stored on the days it resets;
 * before the first of those, it follows the NSC rate. */
export function rateRows(readings: Record<string, Reading>): RateRow[] {
  const nsc = readings.ss_nsc;
  const all: Record<string, Reading> = nsc ? { frsb: { value: nsc.value + FRSB_SPREAD, asOf: nsc.asOf }, ...readings } : readings;
  return FIXED_INCOME.flatMap((o) => {
    const r = all[o.metric];
    if (!r) return [];
    return [{ ...o, rate: r.value, low: o.lowMetric ? (all[o.lowMetric]?.value ?? null) : null, asOf: r.asOf }];
  }).sort((a, b) => b.rate - a.rate);
}

/** Yield kept after tax at a marginal rate (0.312 = 31.2%), in percent; tax-free options keep it all. */
export const afterTax = (row: Pick<RateRow, "rate" | "taxFree">, marginalRate: number) => (row.taxFree ? row.rate : row.rate * (1 - marginalRate));
