// How money flows: this month so far beside a usual month, and each month beside the others. Pure; amounts are paise,
// from flowsByMonth.

import { INVESTMENT_BACK, type MonthlyFlow } from "../db/queries";
import { addMonths } from "../lib/dates";

export interface MonthMoney {
  earned: number;
  spent: number;
  /** Put into investments, less what came back from them: negative when more was taken out. */
  invested: number;
  /** What came in and was neither spent nor invested; negative when more went out. */
  left: number;
}

export interface CategoryMoney {
  category: string;
  now: number;
  /** A usual month's, whole. */
  usual: number;
  /** A usual month's by this day of the month. */
  usualByToday: number;
}

export interface MoneyView {
  now: MonthMoney;
  /** The average of the full months before this one; null without any. */
  usual: MonthMoney | null;
  /** The same average, counted only up to today's day of the month. */
  usualByToday: MonthMoney | null;
  usualMonths: number;
  /** Lent, borrowed and refunded this month, in less out: neither earned nor spent. */
  other: number;
  /** Spending by category, largest first: this month so far, and in a usual month. */
  categories: CategoryMoney[];
  /** This month's payments without a tag. */
  untagged: number;
}

/** How the monthly totals name a payment with no tag. */
export const UNTAGGED = "uncategorised";

const isBack = (f: MonthlyFlow) => f.flow === "returned" && INVESTMENT_BACK.some((c) => c.toLowerCase() === f.category.toLowerCase());

function total(rows: readonly MonthlyFlow[], over: number, amount: (f: MonthlyFlow) => number = (f) => f.totalMinor): MonthMoney {
  const sum = (of: (f: MonthlyFlow) => boolean) => rows.reduce((s, f) => (of(f) ? s + amount(f) : s), 0) / over;
  const earned = sum((f) => f.flow === "earned");
  const spent = sum((f) => f.flow === "spent");
  const invested = sum((f) => f.flow === "invested") - sum(isBack);
  return { earned, spent, invested, left: earned - spent - invested };
}

/** "2026-09" to "2026-12" → every month between, both ends in; none when there is no first month. */
export const monthsThrough = (first: string | undefined, last: string): string[] => {
  const out: string[] = [];
  for (let m = first; m !== undefined && m <= last; m = addMonths(`${m}-01`, 1).slice(0, 7)) out.push(m);
  return out;
};

/** Every month from the first with rows to this one, or to a later one a row was moved into; one with none shows as zero. */
export function monthsOf(flows: readonly Pick<MonthlyFlow, "month">[], today: string): string[] {
  const all = flows.map((f) => f.month).sort();
  const last = all[all.length - 1];
  return monthsThrough(all[0], last !== undefined && last > today.slice(0, 7) ? last : today.slice(0, 7));
}

export const moneyByMonth = (flows: readonly MonthlyFlow[], months: readonly string[]): (MonthMoney & { month: string })[] =>
  months.map((month) => ({ month, ...total(flows.filter((f) => f.month === month), 1) }));

/** `usualOver`: at most this many full months before this one make the usual month, from the first that has any rows. */
export function moneyView(flows: readonly MonthlyFlow[], today: string, usualOver: number): MoneyView {
  const thisMonth = today.slice(0, 7);
  const earliest = addMonths(`${thisMonth}-01`, -usualOver).slice(0, 7);
  const before = flows.filter((f) => f.month >= earliest && f.month < thisMonth);
  const usualMonths = before.length === 0 ? 0 : monthsThrough(before.map((f) => f.month).sort()[0], thisMonth).length - 1;
  const current = flows.filter((f) => f.month === thisMonth);
  const categories = new Map<string, CategoryMoney>();
  const of = (f: MonthlyFlow) => {
    const row = categories.get(f.category) ?? { category: f.category, now: 0, usual: 0, usualByToday: 0 };
    categories.set(f.category, row);
    return row;
  };
  for (const f of current) if (f.flow === "spent") of(f).now += f.totalMinor;
  for (const f of before) {
    if (f.flow !== "spent") continue;
    of(f).usual += f.totalMinor / usualMonths;
    of(f).usualByToday += f.byTodayMinor / usualMonths;
  }
  return {
    now: total(current, 1),
    usual: usualMonths > 0 ? total(before, usualMonths) : null,
    usualByToday: usualMonths > 0 ? total(before, usualMonths, (f) => f.byTodayMinor) : null,
    usualMonths,
    other: current.reduce((s, f) => (f.flow === "returned" && !isBack(f) ? s + f.netMinor : s), 0),
    categories: [...categories.values()].sort((a, b) => b.now - a.now || b.usual - a.usual),
    untagged: current.reduce((s, f) => (f.flow === "spent" && f.category === UNTAGGED ? s + f.count : s), 0),
  };
}

/** A category is worth naming once it is off by this share of a usual month's spending. */
const DIFFERENT = 0.03;
/** Spending well above or below what it usually is by this day, furthest first. */
export function different(view: MoneyView, most: number): (CategoryMoney & { gap: number })[] {
  const floor = (view.usual?.spent ?? Infinity) * DIFFERENT;
  return view.categories
    .map((c) => ({ ...c, gap: c.now - c.usualByToday }))
    .filter((c) => Math.abs(c.gap) >= floor)
    .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
    .slice(0, most);
}

/** The longest month: every running total is drawn over this many days. */
const MONTH_DAYS = 31;

/**
 * A month's spending as running totals by day, beside a usual month's. `days` holds the chosen month and the `usualMonths`
 * full ones before it; this month stops at today.
 */
export function paceOf(days: readonly { month: string; day: number; minor: number }[], month: string, today: string, usualMonths: number): { now: number[]; usual: number[] | null } {
  const running = (rows: typeof days, over: number) => {
    const byDay = new Array<number>(MONTH_DAYS).fill(0);
    for (const r of rows) byDay[r.day - 1] = (byDay[r.day - 1] ?? 0) + r.minor / over;
    let sum = 0;
    return byDay.map((v) => (sum += v));
  };
  const last = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  // As moneyView counts them: from the first month there is anything for, an empty one after it included.
  const since = addMonths(`${month}-01`, -usualMonths).slice(0, 7);
  const before = days.filter((d) => d.month >= since && d.month < month);
  const over = before.length === 0 ? 0 : monthsThrough(before.map((d) => d.month).sort()[0], month).length - 1;
  return { now: running(days.filter((d) => d.month === month), 1).slice(0, last), usual: over > 0 ? running(before, over) : null };
}
