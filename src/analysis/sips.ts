// Regular buys, read off the buys themselves: no source reports a SIP, so its rhythm and amount are what the last buys
// show, and every date ahead is "about". Pure.

import { addDays, daysBetween } from "../lib/dates";

/** Buys of one instrument this many times in a steady rhythm read as a regular buy. */
const MIN_BUYS = 3;
/** The last buys looked at. */
const LAST_BUYS = 6;
const WEEKLY = [5, 9] as const;
const MONTHLY = [24, 37] as const;
/** Days after the usual date before a buy counts as missing: units take a few working days to arrive. */
export const LATE_DAYS = 5;
/** This many whole rhythms without a buy and it reads as stopped, not late. */
const STOPPED_AFTER = 2;

export interface Buy {
  instrumentId: number;
  name: string;
  /** Any day part works: only the date counts. */
  date: string;
  /** Paise. */
  minor: number;
}

export interface Sip {
  instrumentId: number;
  name: string;
  every: "week" | "month";
  /** Paise: the middle of the last buys. */
  usualMinor: number;
  last: string;
  /** When the next one would usually show. */
  next: string;
  /** Days past that, beyond the few a buy usually takes to arrive; 0 when on time. */
  late: number;
  /** Put in over the last 30 days. */
  monthMinor: number;
}

const middle = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] as number;
};
const within = (n: number, [lo, hi]: readonly [number, number]) => n >= lo && n <= hi;

/** `buys` in any order; several on one day count as one. */
export function regularBuys(buys: readonly Buy[], today: string): Sip[] {
  const byId = new Map<number, Map<string, Buy>>();
  for (const b of buys) {
    const days = byId.get(b.instrumentId) ?? new Map<string, Buy>();
    const day = b.date.slice(0, 10);
    const known = days.get(day);
    days.set(day, known ? { ...known, minor: known.minor + b.minor } : { ...b, date: day });
    byId.set(b.instrumentId, days);
  }
  const out: Sip[] = [];
  for (const days of byId.values()) {
    const all = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    const seen = all.slice(-LAST_BUYS);
    if (seen.length < MIN_BUYS) continue;
    const gaps = seen.slice(1).map((b, i) => daysBetween((seen[i] as Buy).date, b.date));
    const gap = middle(gaps);
    const every = within(gap, WEEKLY) ? ("week" as const) : within(gap, MONTHLY) ? ("month" as const) : null;
    // Most gaps must keep the rhythm: a few buys at random can have a middle gap that looks like one.
    if (every === null || gaps.filter((g) => within(g, every === "week" ? WEEKLY : MONTHLY)).length < Math.ceil(gaps.length * 0.6)) continue;
    const last = seen.at(-1) as Buy;
    const next = addDays(last.date, gap);
    const past = daysBetween(next, today);
    if (past > gap * (STOPPED_AFTER - 1) + LATE_DAYS) continue;
    const from = addDays(today, -30);
    out.push({
      instrumentId: last.instrumentId,
      name: last.name,
      every,
      usualMinor: middle(seen.map((b) => b.minor)),
      last: last.date,
      next,
      late: Math.max(0, past - LATE_DAYS),
      monthMinor: all.reduce((s, b) => (b.date > from ? s + b.minor : s), 0),
    });
  }
  return out.sort((a, b) => b.monthMinor - a.monthMinor || b.usualMinor - a.usualMinor);
}

export interface SeenPayment {
  id: number;
  date: string;
  payee: string;
  /** Paise, as a positive amount. */
  minor: number;
  /** Earlier payments to the same payee that Counterfoil has; null when that can't be told. */
  before: number | null;
  /** The bank took it as a charge of its own. */
  charge: boolean;
}

/** A payment the size of this or more to someone never paid before is worth a second look (₹10,000). */
export const BIG_NEW_MINOR = 1_000_000;
/** Two payments of at least this much, alike in payee and amount, can be one paid twice (₹500). */
const TWICE_MINOR = 50_000;

export interface Odd {
  id: number;
  why: "twice" | "new" | "charge";
  payee: string;
  minor: number;
  date: string;
}

/** A bank charge smaller than this (₹50) is the price of a message or a withdrawal. */
const CHARGE_MINOR = 5_000;
/** Bought at one price more often than this, it is a habit (a fare, a canteen), not a slip. */
const HABIT = 2;

/** Payments that look odd: the same amount to the same payee twice within a day, a bank charge, or a large one to someone new. */
export function oddPayments(rows: readonly SeenPayment[]): Odd[] {
  const out: Odd[] = [];
  const sorted = [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const taken = new Set<number>();
  for (const r of sorted) {
    if (taken.has(r.id)) continue;
    if (r.charge) {
      if (r.minor >= CHARGE_MINOR) out.push({ id: r.id, why: "charge", payee: r.payee, minor: r.minor, date: r.date });
      continue;
    }
    const twin = r.minor >= TWICE_MINOR ? sorted.find((o) => o.id !== r.id && !taken.has(o.id) && o.payee === r.payee && o.minor === r.minor && Math.abs(daysBetween(o.date, r.date)) <= 1) : undefined;
    if (twin) {
      taken.add(r.id).add(twin.id);
      if (r.before !== null && r.before <= HABIT) out.push({ id: r.id, why: "twice", payee: r.payee, minor: r.minor, date: r.date });
    } else if (r.minor >= BIG_NEW_MINOR && r.before === 0) out.push({ id: r.id, why: "new", payee: r.payee, minor: r.minor, date: r.date });
  }
  return out;
}
