// FX lookups for valuation and transfer matching. Rows are grouped per currency and sorted once,
// then each lookup is a binary search: O(log n) instead of a scan over every stored day.

export interface FxRow {
  base: string;
  rateDate: string;
  rate: number;
}

/** INR per unit of `currency` on the latest stored date on or before `date`; undefined when none. */
export type FxOn = (currency: string, date: string) => number | undefined;

export function createFxLookup(rows: readonly FxRow[]): FxOn {
  const byCurrency = new Map<string, FxRow[]>();
  for (const row of rows) {
    const list = byCurrency.get(row.base);
    if (list) list.push(row);
    else byCurrency.set(row.base, [row]);
  }
  for (const list of byCurrency.values()) list.sort((a, b) => a.rateDate.localeCompare(b.rateDate));
  return (currency, date) => {
    if (currency === "INR") return 1;
    const list = byCurrency.get(currency);
    if (!list) return undefined;
    // Last index whose date is <= date.
    let lo = 0;
    let hi = list.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid] as FxRow).rateDate <= date) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found < 0 ? undefined : (list[found] as FxRow).rate;
  };
}
