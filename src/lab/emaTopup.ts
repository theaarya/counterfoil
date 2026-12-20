// "Add more near the 200-day EMA" against a plain SIP, on daily NAVs. Plain: the whole SIP buys the equity fund
// on the month's first trading day. Top-up: half buys it, half waits in a liquid fund and all of the waiting
// money moves in on any day the NAV is at or below EMA × (1 + band). Both sell everything at the end, after tax.

import { emaSeries } from "../analysis/indicators";
import { daysBetween } from "../lib/dates";
import type { DailyPoint } from "./series";
import type { TaxRules } from "./tax";

export const EMA_DAYS = 200;
const LONG_TERM_DAYS = 365;

export interface TopupWindow {
  start: string;
  plain: number;
  topup: number;
}

interface EquityLot {
  date: string;
  units: number;
  cost: number;
}

/** Liquid NAV on or before each equity date (both ascending). */
function alignOnOrBefore(dates: readonly string[], series: readonly DailyPoint[]): number[] {
  const out: number[] = [];
  let j = 0;
  for (const d of dates) {
    while (j + 1 < series.length && (series[j + 1] as DailyPoint).date <= d) j++;
    const p = series[j] as DailyPoint;
    if (p.date > d) throw new Error(`No liquid NAV on or before ${d}`);
    out.push(p.value);
  }
  return out;
}

function afterTaxEquity(lots: readonly EquityLot[], nav: number, date: string, rules: TaxRules): number {
  let value = 0;
  let longGain = 0;
  let shortGain = 0;
  for (const lot of lots) {
    const proceeds = lot.units * nav;
    value += proceeds;
    if (daysBetween(lot.date, date) > LONG_TERM_DAYS) longGain += proceeds - lot.cost;
    else shortGain += proceeds - lot.cost;
  }
  // A short-term loss can reduce long-term gains; a long-term loss can't reduce short-term ones.
  const shortTax = Math.max(0, shortGain) * rules.equityShortRate * (1 + rules.cess);
  const longTax = Math.max(0, longGain + Math.min(0, shortGain) - rules.longExemption) * rules.longRate * (1 + rules.cess);
  return value - shortTax - longTax;
}

/**
 * Every window of `years` starting on a month's first trading day once the EMA exists, for each band.
 * Returns after-tax final values of both plans per window.
 */
export function emaTopupWindows(equity: readonly DailyPoint[], liquid: readonly DailyPoint[], years: number, band: number, monthly: number, rules: TaxRules): TopupWindow[] {
  const dates = equity.map((p) => p.date);
  const navs = equity.map((p) => p.value);
  const emas = emaSeries(navs, EMA_DAYS);
  const liquidNav = alignOnOrBefore(dates, liquid);
  const isFirstOfMonth = dates.map((d, i) => i === 0 || (dates[i - 1] as string).slice(0, 7) !== d.slice(0, 7));
  const windows: TopupWindow[] = [];

  for (let startIdx = 0; startIdx < dates.length; startIdx++) {
    if (!isFirstOfMonth[startIdx] || emas[startIdx] == null) continue;
    const startDate = dates[startIdx] as string;
    const endDate = `${Number(startDate.slice(0, 4)) + years}${startDate.slice(4)}`;
    if ((dates.at(-1) as string) < endDate) break;
    const endIdx = dates.findLastIndex((d) => d <= endDate);

    const plain: EquityLot[] = [];
    const topup: EquityLot[] = [];
    let reserveUnits = 0;
    let reserveCost = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      const date = dates[i] as string;
      const nav = navs[i] as number;
      if (isFirstOfMonth[i]) {
        plain.push({ date, units: monthly / nav, cost: monthly });
        topup.push({ date, units: monthly / 2 / nav, cost: monthly / 2 });
        reserveUnits += monthly / 2 / (liquidNav[i] as number);
        reserveCost += monthly / 2;
      }
      const e = emas[i];
      if (reserveUnits > 0 && e != null && nav <= e * (1 + band)) {
        const proceeds = reserveUnits * (liquidNav[i] as number);
        const net = proceeds - Math.max(0, proceeds - reserveCost) * rules.slab;
        topup.push({ date, units: net / nav, cost: net });
        reserveUnits = 0;
        reserveCost = 0;
      }
    }
    const endDay = dates[endIdx] as string;
    const endNav = navs[endIdx] as number;
    const reserve = reserveUnits * (liquidNav[endIdx] as number);
    windows.push({
      start: startDate,
      plain: afterTaxEquity(plain, endNav, endDay, rules),
      topup: afterTaxEquity(topup, endNav, endDay, rules) + reserve - Math.max(0, reserve - reserveCost) * rules.slab,
    });
  }
  return windows;
}
