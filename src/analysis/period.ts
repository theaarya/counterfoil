import { daysBetween } from "../lib/dates";
import { xirr, type CashFlow } from "../valuation/xirr";

// Return between any two dates for any set of holdings, and what the same money, put in and taken out on the same
// days, would have become in an index fund. Pure arithmetic over lines built in src/db/periods.ts.

/** Under this many days a yearly rate says nothing. */
export const MIN_RATE_DAYS = 60;

/** Money in (+) or out (−) of one holding on a day, with the units it moved (dividends move none). */
export interface Move {
  date: string;
  units: number;
  paise: number;
}

/** One holding, at one person's share. */
export interface Line {
  personId: string;
  instrumentId: number;
  assetClass: string;
  platform: string;
  moves: Move[];
  /** Set for a holding whose buys no source reports: its value on each day it was seen, ascending. */
  seen?: { date: string; paise: number }[];
}

/** INR paise per unit on or before a date, on the same footing as the moves' units; undefined when nothing is known. */
export type UnitPrice = (instrumentId: number, date: string) => number | undefined;

/** The index fund's price on or before a date. */
export type IndexPrice = (date: string) => number | undefined;

export interface PeriodResult {
  from: string;
  to: string;
  days: number;
  startPaise: number;
  inPaise: number;
  outPaise: number;
  endPaise: number;
  gainPaise: number;
  /** Yearly rate (money-weighted); null under MIN_RATE_DAYS or when the flows have no single answer. */
  yearly: number | null;
  /** The gain over the most money that was in at once, not scaled to a year. */
  overPeriod: number | null;
  /** The same money in each index fund. */
  index: Record<string, { endPaise: number; yearly: number | null; overPeriod: number | null }>;
  /** Holdings left out: bought before anything here saw them, so their start or their cost is not known. */
  leftOut: number[];
}

const UNITS_DUST = 1e-9;

const unitsOn = (line: Line, date: string) => line.moves.reduce((n, m) => (m.date <= date ? n + m.units : n), 0);

const seenOn = (line: Line, date: string) => {
  let paise: number | undefined;
  for (const s of line.seen ?? []) {
    if (s.date > date) break;
    paise = s.paise;
  }
  return paise;
};

/** A line's value at the end of `date`; undefined when it is held but has no known value then. */
export function valueOn(line: Line, date: string, price: UnitPrice): number | undefined {
  if (line.seen) return seenOn(line, date);
  const units = unitsOn(line, date);
  if (Math.abs(units) <= UNITS_DUST) return 0;
  const p = price(line.instrumentId, date);
  return p === undefined ? undefined : units * p;
}

/**
 * `overPeriod` is the gain over the most money that was in at once (`most`). Scaling a yearly rate down instead made
 * 10% in nine days read as thousands of percent for the year it was sold in.
 */
const rates = (flows: CashFlow[], days: number, gain: number, most: number): { yearly: number | null; overPeriod: number | null } => ({
  yearly: days >= MIN_RATE_DAYS ? xirr(flows) : null,
  overPeriod: most > 0 ? gain / most : null,
});

/** From the end of `from` to the end of `to`: what was there, what went in and out, what is there now. */
export function periodResult(lines: readonly Line[], from: string, to: string, price: UnitPrice, indices: Record<string, IndexPrice>): PeriodResult {
  let start = 0;
  let end = 0;
  let moneyIn = 0;
  let moneyOut = 0;
  const leftOut = new Set<number>();
  const byDay = new Map<string, number>();
  for (const line of lines) {
    const before = valueOn(line, from, price);
    const after = valueOn(line, to, price);
    if (before === undefined || after === undefined) {
      // Not held at all between the two dates (seen only later) is nothing to leave out.
      if (line.seen && (line.seen[0]?.date ?? "") > to) continue;
      leftOut.add(line.instrumentId);
      continue;
    }
    start += before;
    end += after;
    for (const m of line.moves) {
      if (m.date <= from || m.date > to) continue;
      if (m.paise > 0) moneyIn += m.paise;
      else moneyOut -= m.paise;
      byDay.set(m.date, (byDay.get(m.date) ?? 0) + m.paise);
    }
  }
  const days = daysBetween(from, to);
  const moves = [...byDay].sort(([a], [b]) => a.localeCompare(b));
  const flows: CashFlow[] = [...(start > 0 ? [{ date: from, amount: -start }] : []), ...moves.map(([date, paise]) => ({ date, amount: -paise }))];
  // Rates run while money was in: from the first of it, to the last sale when nothing is left.
  const firstDay = start > 0 ? from : moves[0]?.[0];
  const lastDay = end > 0 ? to : moves.at(-1)?.[0];
  const span = firstDay && lastDay ? daysBetween(firstDay, lastDay) : 0;
  let most = start;
  let inNow = start;
  // biome-ignore lint/suspicious/noAssignInExpressions: a running total, added up as it is read.
  for (const [, paise] of moves) most = Math.max(most, (inNow += paise));
  const gain = end + moneyOut - start - moneyIn;

  const index: PeriodResult["index"] = {};
  for (const [name, nav] of Object.entries(indices)) {
    const last = nav(to);
    const opening = start > 0 ? nav(from) : 1;
    const bought = moves.map(([date, paise]) => ({ paise, nav: nav(date) }));
    if (last === undefined || opening === undefined || bought.some((b) => b.nav === undefined)) continue;
    const units = (start > 0 ? start / opening : 0) + bought.reduce((n, b) => n + b.paise / (b.nav as number), 0);
    const value = units * last;
    index[name] = { endPaise: Math.round(value), ...rates([...flows, { date: to, amount: value }], span, value - end + gain, most) };
  }
  return {
    from, to, days,
    startPaise: Math.round(start),
    inPaise: Math.round(moneyIn),
    outPaise: Math.round(moneyOut),
    endPaise: Math.round(end),
    gainPaise: Math.round(gain),
    ...rates([...flows, { date: to, amount: end }], span, gain, most),
    index,
    leftOut: [...leftOut].sort((a, b) => a - b),
  };
}

/** A point of the chart: the value, and what the same money would be in each index fund (null where one has no price yet). */
export interface PathPoint {
  date: string;
  paise: number;
  index: Record<string, number | null>;
}

/** Value at each date beside the same money in the index funds, for the chart. Dates must rise; the first is the start. */
export function periodPath(lines: readonly Line[], dates: readonly string[], price: UnitPrice, indices: Record<string, IndexPrice>): PathPoint[] {
  const from = dates[0];
  const to = dates[dates.length - 1];
  if (!from || !to) return [];
  const kept = lines.filter((l) => valueOn(l, from, price) !== undefined && valueOn(l, to, price) !== undefined);
  const moves = kept.flatMap((l) => l.moves).filter((m) => m.date > from && m.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  const start = kept.reduce((s, l) => s + (valueOn(l, from, price) ?? 0), 0);
  const worthIn = (nav: IndexPrice): (number | null)[] => {
    const startNav = nav(from);
    let units: number | null = start === 0 ? 0 : startNav === undefined ? null : start / startNav;
    let next = 0;
    return dates.map((date) => {
      for (; next < moves.length && (moves[next] as Move).date <= date; next++) {
        const m = moves[next] as Move;
        const paid = nav(m.date);
        units = units === null || paid === undefined ? null : units + m.paise / paid;
      }
      const now = nav(date);
      return units === null || now === undefined ? null : Math.round(units * now);
    });
  };
  const same = Object.entries(indices).map(([name, nav]) => [name, worthIn(nav)] as const);
  return dates.map((date, i) => ({
    date,
    paise: Math.round(kept.reduce((s, l) => s + (valueOn(l, date, price) ?? 0), 0)),
    index: Object.fromEntries(same.map(([name, worth]) => [name, worth[i] ?? null])),
  }));
}

export interface InvestedMonth {
  /** YYYY-MM */
  month: string;
  /** Bought, by group; what was taken out is kept apart, as one figure. */
  bought: Record<string, number>;
  boughtPaise: number;
  takenOutPaise: number;
}

/** Money put in and taken out in each of `months`, the buys split by `groupOf`. Dividends are neither. */
export function investedByMonth(lines: readonly Line[], months: readonly string[], groupOf: (line: Line) => string): InvestedMonth[] {
  const byMonth = new Map(months.map((month) => [month, { month, bought: {}, boughtPaise: 0, takenOutPaise: 0 } as InvestedMonth]));
  for (const line of lines) {
    for (const m of line.moves) {
      const row = byMonth.get(m.date.slice(0, 7));
      if (!row || m.units === 0) continue;
      if (m.paise > 0) {
        const group = groupOf(line);
        row.bought[group] = (row.bought[group] ?? 0) + m.paise;
        row.boughtPaise += m.paise;
      } else row.takenOutPaise -= m.paise;
    }
  }
  return [...byMonth.values()];
}
