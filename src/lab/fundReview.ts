// Does a fund that kept trailing its index keep trailing it? Each December, count how many of a fund's last 12
// rolling 3-year windows trailed the index; then see how the flagged and the rest did over the next 3 years.

import { shiftMonth, type MonthPoint } from "./series";

export const WINDOW_MONTHS = 36;
export const LOOKBACK_WINDOWS = 12;

export interface FundSeries {
  name: string;
  levels: readonly MonthPoint[];
}

export interface ReviewRow {
  decision: string;
  fund: string;
  /** Of the last 12 rolling 3-year windows, how many trailed the index. */
  trailed: number;
  /** Next 3 years, annualised fund return minus annualised index return. */
  nextExcess: number;
}

const annual3y = (end: number, start: number) => (end / start) ** (12 / WINDOW_MONTHS) - 1;

export function reviewRows(index: readonly MonthPoint[], funds: readonly FundSeries[], decisions: readonly string[]): ReviewRow[] {
  const idx = new Map(index.map((p) => [p.month, p.value]));
  const rows: ReviewRow[] = [];
  for (const fund of funds) {
    const f = new Map(fund.levels.map((p) => [p.month, p.value]));
    for (const decision of decisions) {
      const months = [];
      for (let k = -(WINDOW_MONTHS + LOOKBACK_WINDOWS - 1); k <= WINDOW_MONTHS; k++) months.push(shiftMonth(decision, k));
      if (!months.every((m) => f.has(m) && idx.has(m))) continue;
      const at = (series: Map<string, number>, offset: number) => series.get(shiftMonth(decision, offset)) as number;
      let trailed = 0;
      for (let k = 0; k < LOOKBACK_WINDOWS; k++) {
        if (at(f, -k) / at(f, -k - WINDOW_MONTHS) < at(idx, -k) / at(idx, -k - WINDOW_MONTHS)) trailed++;
      }
      rows.push({ decision, fund: fund.name, trailed, nextExcess: annual3y(at(f, WINDOW_MONTHS), at(f, 0)) - annual3y(at(idx, WINDOW_MONTHS), at(idx, 0)) });
    }
  }
  return rows;
}
