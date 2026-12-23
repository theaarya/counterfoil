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
  /** A usual month's, whole; 0 for what is paid by the year. */
  usual: number;
  /** A usual month's by this day of the month. */
  usualByToday: number;
}

export interface MoneyView {
  now: MonthMoney;
  /** The middle one of the full months before this one, figure by figure; null without any. */
  usual: MonthMoney | null;
  /** The same, counted only up to today's day of the month. */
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

/** Bills that come on their own dates, once or twice a year: no month is a usual one for them, so none is over it. */
export const paidByTheYear = (category: string): boolean => /^(insurance|tax(es)?)$/i.test(category);

const isBack = (f: MonthlyFlow) => f.flow === "returned" && INVESTMENT_BACK.some((c) => c.toLowerCase() === f.category.toLowerCase());

/** The middle of some amounts, or halfway between the middle two: one month of travel or a yearly premium doesn't move it. */
export function middle(amounts: readonly number[]): number {
  if (amounts.length === 0) return 0;
  const sorted = [...amounts].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[half] as number) : ((sorted[half - 1] as number) + (sorted[half] as number)) / 2;
}

function total(rows: readonly MonthlyFlow[], amount: (f: MonthlyFlow) => number = (f) => f.totalMinor): MonthMoney {
  const sum = (of: (f: MonthlyFlow) => boolean) => rows.reduce((s, f) => (of(f) ? s + amount(f) : s), 0);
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
  months.map((month) => ({ month, ...total(flows.filter((f) => f.month === month)) }));

/** The full months a usual one is taken from: at most `over` before `month`, from the first that has any rows; an empty one after it counts. */
export function fullMonths(flows: readonly Pick<MonthlyFlow, "month">[], month: string, over: number): string[] {
  const earliest = addMonths(`${month}-01`, -over).slice(0, 7);
  const first = flows.map((f) => f.month).filter((m) => m >= earliest && m < month).sort()[0];
  return monthsThrough(first, month).slice(0, -1);
}

/** The middle month, figure by figure; what is left follows from the other three, so the four still add up. */
function usualOf(months: readonly MonthMoney[]): MonthMoney {
  const of = (key: "earned" | "spent" | "invested") => middle(months.map((m) => m[key]));
  const [earned, spent, invested] = [of("earned"), of("spent"), of("invested")];
  return { earned, spent, invested, left: earned - spent - invested };
}

/**
 * `usualOver`: the usual month is the middle one of at most this many full months before `month`, from the first that has any rows.
 * A month that is over has no "by today": its usualByToday means nothing.
 */
export function moneyView(flows: readonly MonthlyFlow[], today: string, usualOver: number, month = today.slice(0, 7)): MoneyView {
  const thisMonth = month;
  const full = fullMonths(flows, thisMonth, usualOver);
  const before = flows.filter((f) => full.includes(f.month));
  const current = flows.filter((f) => f.month === thisMonth);
  const categories = new Map<string, CategoryMoney>();
  const of = (f: MonthlyFlow) => {
    const row = categories.get(f.category) ?? { category: f.category, now: 0, usual: 0, usualByToday: 0 };
    categories.set(f.category, row);
    return row;
  };
  for (const f of current) if (f.flow === "spent") of(f).now += f.totalMinor;
  // A category in fewer than half the months is in no usual one.
  const spentBefore = before.filter((f) => f.flow === "spent");
  for (const f of spentBefore) of(f);
  for (const row of categories.values()) {
    if (paidByTheYear(row.category)) continue;
    const by = new Map(spentBefore.filter((f) => f.category === row.category).map((f) => [f.month, f]));
    row.usual = middle(full.map((m) => by.get(m)?.totalMinor ?? 0));
    row.usualByToday = middle(full.map((m) => by.get(m)?.byTodayMinor ?? 0));
  }
  const each = (amount: (f: MonthlyFlow) => number) => full.map((m) => total(before.filter((f) => f.month === m), amount));
  return {
    now: total(current),
    usual: full.length > 0 ? usualOf(each((f) => f.totalMinor)) : null,
    usualByToday: full.length > 0 ? usualOf(each((f) => f.byTodayMinor)) : null,
    usualMonths: full.length,
    other: current.reduce((s, f) => (f.flow === "returned" && !isBack(f) ? s + f.netMinor : s), 0),
    categories: [...categories.values()].sort((a, b) => b.now - a.now || b.usual - a.usual),
    untagged: current.reduce((s, f) => (f.flow === "spent" && f.category === UNTAGGED ? s + f.count : s), 0),
  };
}

/** Where one month's money came from and went. Both sides add up to `total`, and every part is a figure the page also shows. */
export interface MoneyFlow {
  total: number;
  /** Earned by category, largest first. */
  earned: { category: string; minor: number }[];
  /** More went out than came in: the rest came from money already there. */
  fromBefore: number;
  /** More was taken out of investments than put in. */
  fromInvestments: number;
  spent: number;
  invested: number;
  left: number;
}

export function moneyFlow(flows: readonly MonthlyFlow[], month: string): MoneyFlow {
  const rows = flows.filter((f) => f.month === month);
  const { earned, spent, invested, left } = total(rows);
  const fromBefore = Math.max(0, -left);
  const fromInvestments = Math.max(0, -invested);
  return {
    total: earned + fromBefore + fromInvestments,
    earned: rows.filter((f) => f.flow === "earned").map((f) => ({ category: f.category, minor: f.totalMinor })).sort((a, b) => b.minor - a.minor),
    fromBefore,
    fromInvestments,
    spent,
    invested: Math.max(0, invested),
    left: Math.max(0, left),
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

const daysIn = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/**
 * A month's spending as running totals by day, beside a usual month's: the middle of the `full` months, as moneyView
 * takes them. This month stops at today.
 */
export function paceOf(days: readonly { month: string; day: number; minor: number }[], month: string, today: string, full: readonly string[]): { now: number[]; usual: number[] | null } {
  const running = (of: string) => {
    const byDay = new Array<number>(MONTH_DAYS).fill(0);
    for (const r of days) if (r.month === of) byDay[r.day - 1] = (byDay[r.day - 1] ?? 0) + r.minor;
    let sum = 0;
    return byDay.map((v) => (sum += v));
  };
  const last = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : daysIn(month);
  const each = full.map(running);
  return { now: running(month).slice(0, last), usual: each.length > 0 ? Array.from({ length: MONTH_DAYS }, (_, i) => middle(each.map((m) => m[i] as number))) : null };
}

export interface DaySpent<T> {
  day: number;
  minor: number;
  count: number;
  biggest: T | null;
  /** From the 1st to this day: everything, and each of the named categories; what is left of it is every other category. */
  soFar: number;
  byThen: number[];
}
export interface MonthDays<T> {
  /** Days in the month; `days` stops at today in this one. */
  length: number;
  /** The categories with most spent over the month, most first. */
  named: string[];
  days: DaySpent<T>[];
  /** Counted in this month but dated in another, as a source can say: on no day here. */
  elsewhere: { count: number; minor: number };
}

/** A month's payments day by day, with what had been spent by each. `most` categories are named. */
export function monthDays<T extends { txnDate: string; countedMinor: number; countedAs: string }>(rows: readonly T[], month: string, today: string, most: number): MonthDays<T> {
  const length = daysIn(month);
  const last = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : length;
  const here = rows.filter((r) => r.txnDate.slice(0, 7) === month && Number(r.txnDate.slice(8, 10)) <= last);
  const totals = new Map<string, number>();
  for (const r of here) totals.set(r.countedAs, (totals.get(r.countedAs) ?? 0) + r.countedMinor);
  const named = [...totals].filter(([, minor]) => minor > 0).sort((a, b) => b[1] - a[1]).slice(0, most).map(([category]) => category);
  const days: DaySpent<T>[] = Array.from({ length: last }, (_, i) => ({ day: i + 1, minor: 0, count: 0, biggest: null, soFar: 0, byThen: named.map(() => 0) }));
  for (const r of here) {
    const d = days[Number(r.txnDate.slice(8, 10)) - 1]!;
    const at = named.indexOf(r.countedAs);
    d.minor += r.countedMinor;
    d.count++;
    if (!d.biggest || r.countedMinor > d.biggest.countedMinor) d.biggest = r;
    if (at >= 0) d.byThen[at]! += r.countedMinor;
  }
  for (const [i, d] of days.entries()) {
    const before = days[i - 1];
    d.soFar = (before?.soFar ?? 0) + d.minor;
    if (before) d.byThen = d.byThen.map((v, k) => v + before.byThen[k]!);
  }
  return { length, named, days, elsewhere: { count: rows.length - here.length, minor: rows.reduce((s, r) => s + r.countedMinor, 0) - (days.at(-1)?.soFar ?? 0) } };
}
