import type { ManualItem } from "./run";
import type { FifoTxn } from "./fifo";
import { addDays } from "../lib/dates";
import { aggregateNetWorth, type NetWorthRow, type Owner, type ValuedItem } from "./aggregate";
import { depositValueMinor, type DepositTerms } from "./deposits";

// Net worth for days the collector did not value (before its first run, every chart range would look
// the same). Worked out from what the store already holds: bank balances from their transactions, units from
// trades, and each day's market price. Pure; src/valuation/backfill.ts reads the inputs and writes the days.

export interface DatedValue {
  date: string;
  value: number;
}

/** The last point on or before `date` in an ascending series. */
export function lastOnOrBefore(series: readonly DatedValue[] | undefined, date: string): number | undefined {
  if (!series || series.length === 0 || series[0]!.date > date) return undefined;
  let lo = 0;
  let hi = series.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (series[mid]!.date <= date) lo = mid;
    else hi = mid - 1;
  }
  return series[lo]!.value;
}

/** A cash account's end-of-day balances, plus the balance before its first known day. */
export interface BalanceSeries {
  accountId: string;
  points: DatedValue[];
  opening: number;
  /** Currency of the balance as its source reports it (INDmoney reports its USD wallet in rupees). */
  currency?: string;
}

/**
 * End-of-day balances rolled back from one known balance: each earlier day is the known balance minus every
 * movement after that day. For accounts whose source gives today's balance (linked accounts), not a running one.
 */
export function backRolledBalances(accountId: string, known: { date: string; balanceMinor: number }, moves: readonly { date: string; amountMinor: number }[]): BalanceSeries {
  const net = new Map<string, number>();
  for (const m of moves) if (m.date <= known.date) net.set(m.date, (net.get(m.date) ?? 0) + m.amountMinor);
  const dates = [...net.keys()].sort().reverse();
  const points: DatedValue[] = [];
  let balance = known.balanceMinor;
  points.push({ date: known.date, value: balance });
  for (const date of dates) {
    // `balance` is the end of `date`; the day before it ended without this day's movements.
    if (date !== known.date) points.push({ date, value: balance });
    balance -= net.get(date)!;
  }
  points.reverse();
  return { accountId, points: dedupe(points), opening: balance };
}

/** End-of-day balances from statement rows that carry a running balance, in statement order. */
export function statementBalances(accountId: string, rows: readonly { date: string; amountMinor: number; balanceMinor: number }[]): BalanceSeries | undefined {
  if (rows.length === 0) return undefined;
  const points: DatedValue[] = [];
  for (const r of rows) {
    if (points.length > 0 && points[points.length - 1]!.date === r.date) points[points.length - 1]!.value = r.balanceMinor;
    else points.push({ date: r.date, value: r.balanceMinor });
  }
  return { accountId, points, opening: rows[0]!.balanceMinor - rows[0]!.amountMinor };
}

/** A balance series' value at the end of `date`. */
export const balanceOn = (series: BalanceSeries, date: string) => lastOnOrBefore(series.points, date) ?? series.opening;

function dedupe(points: DatedValue[]): DatedValue[] {
  return points.filter((p, i) => i === points.length - 1 || points[i + 1]!.date !== p.date);
}

export interface HistoryInput {
  dates: readonly string[];
  accounts: Map<string, { platform: string; currency: string; owners: Owner[] }>;
  balances: readonly BalanceSeries[];
  /**
   * Buys and sells. A sale uses up the oldest units in its `pool` first, whichever account bought them, as the
   * lots are built (one pool per owner and instrument: an IPO allotment one account reports can be sold in another).
   */
  trades: readonly { pool: string; accountId: string; instrumentId: number; date: string; kind: FifoTxn["kind"]; quantity: number; price: number | null; currency: string; ratio?: number }[];
  /** Holdings a source reports as today's units only: held at those units from `acquiredOn`, or throughout when unknown (⚠). */
  fixed: readonly { accountId: string; instrumentId: number; personId: string; quantity: number; acquiredOn: string | null; /** The day it counts from when its own date is not known: when the money for it left the bank. */ countedFrom?: string | null }[];
  /** Such holdings on the nights they were read, by date: what was held then, not today's units. */
  nightly?: ReadonlyMap<string, readonly { accountId: string; instrumentId: number; valueInrPaise: number }[]>;
  instruments: Map<number, { assetClass: string }>;
  /** Market prices, ascending by date, with the currency they are quoted in. */
  prices: Map<number, { currency: string; points: DatedValue[] }>;
  /** INR per unit of each other currency, ascending by date. */
  fx: Map<string, DatedValue[]>;
  /** FDs and RDs (linked or added by hand), each counted from its start until it matures at its accrued value, as a valuation run does. */
  deposits?: readonly (DepositTerms & { personId: string; institution: string; autoRenews?: number })[];
  /**
   * Cash in hand, gold items, IOUs and figures a source reports, at today's value: from the day each began, or
   * throughout when nothing says (⚠ as balance-only accounts are), so adding one never reads as a gain.
   */
  manual?: readonly ManualItem[];
  /** What changes from day to day by its own rule (balances kept by hand). */
  daily?: (date: string) => ValuedItem[];
}

export interface HistoryDay {
  date: string;
  rows: NetWorthRow[];
  /** Positions left out that day for want of any price or FX rate. */
  unpriced: number;
}

const DUST_UNITS = 1e-9;

/** Net worth on each of `dates` (ascending), split the same ways as a valuation run. */
export function netWorthOn(input: HistoryInput): HistoryDay[] {
  // A rate or price before the first stored one: the first one (the closest known).
  const fxOn = (currency: string, date: string) => {
    if (currency === "INR") return 1;
    const series = input.fx.get(currency);
    return lastOnOrBefore(series, date) ?? series?.[0]?.value;
  };
  // Stable sort: same-day trades keep their stored order.
  const trades = [...input.trades].sort((a, b) => a.date.localeCompare(b.date));
  const pools = new Map<string, { accountId: string; instrumentId: number; quantity: number }[]>();
  const lastTrade = new Map<number, { price: number; currency: string }>();

  const days: HistoryDay[] = [];
  let next = 0;
  for (const date of input.dates) {
    for (; next < trades.length && trades[next]!.date <= date; next++) {
      const t = trades[next]!;
      const pool = pools.get(t.pool) ?? [];
      pools.set(t.pool, pool);
      if (t.kind === "buy" || t.kind === "bonus") pool.push({ accountId: t.accountId, instrumentId: t.instrumentId, quantity: t.quantity });
      else if (t.kind === "split") {
        // The units the split added to this account, spread over its open lots, as runFifo does.
        // A split known only by its ratio reaches every lot in the pool.
        const lots = t.ratio === undefined ? pool.filter((lot) => lot.accountId === t.accountId) : pool;
        const held = lots.reduce((n, lot) => n + lot.quantity, 0);
        if (held > DUST_UNITS) for (const lot of lots) lot.quantity *= t.ratio ?? (held + t.quantity) / held;
      } else {
        // Oldest units first; a sale larger than the known buys sells what there is (the review queue flags it).
        let left = t.quantity;
        while (left > DUST_UNITS && pool.length > 0) {
          const lot = pool[0]!;
          const used = Math.min(lot.quantity, left);
          lot.quantity -= used;
          left -= used;
          if (lot.quantity <= DUST_UNITS) pool.shift();
        }
      }
      if (t.price !== null && t.price > 0) lastTrade.set(t.instrumentId, { price: t.price, currency: t.currency });
    }
    const items: ValuedItem[] = [];
    let unpriced = 0;
    const position = (accountId: string, instrumentId: number, quantity: number, owners: Owner[] | undefined) => {
      const account = input.accounts.get(accountId);
      const instrument = input.instruments.get(instrumentId);
      if (!account || !instrument || quantity <= DUST_UNITS) return;
      const market = input.prices.get(instrumentId);
      const marketPrice = lastOnOrBefore(market?.points, date);
      // Before its first market price (an IPO between allotment and listing) a holding is worth what was paid.
      const trade = lastTrade.get(instrumentId);
      const quote =
        marketPrice !== undefined ? { price: marketPrice, currency: market!.currency }
        : trade ?? (market?.points[0] ? { price: market.points[0].value, currency: market.currency } : undefined);
      const fx = quote ? fxOn(quote.currency, date) : undefined;
      if (!quote || fx === undefined) {
        unpriced++;
        return;
      }
      items.push({ valueInrPaise: Math.round(quantity * quote.price * fx * 100), assetClass: instrument.assetClass, platform: account.platform, owners: owners ?? account.owners });
    };
    const units = new Map<string, { accountId: string; instrumentId: number; quantity: number }>();
    for (const pool of pools.values()) {
      for (const lot of pool) {
        const key = `${lot.accountId}\u0000${lot.instrumentId}`;
        const held = units.get(key) ?? { ...lot, quantity: 0 };
        held.quantity += lot.quantity;
        units.set(key, held);
      }
    }
    for (const u of units.values()) position(u.accountId, u.instrumentId, u.quantity, undefined);
    const read = new Set<string>();
    for (const h of input.nightly?.get(date) ?? []) {
      const account = input.accounts.get(h.accountId);
      if (!account) continue;
      read.add(h.accountId);
      items.push({ valueInrPaise: h.valueInrPaise, assetClass: input.instruments.get(h.instrumentId)?.assetClass ?? "other", platform: account.platform, owners: account.owners });
    }
    for (const f of input.fixed) {
      if (read.has(f.accountId) && f.acquiredOn === null) continue;
      const from = f.acquiredOn ?? f.countedFrom ?? null;
      if (from === null || from <= date) position(f.accountId, f.instrumentId, f.quantity, [{ personId: f.personId, share: 1 }]);
    }
    for (const d of input.deposits ?? []) {
      if (d.startDate <= date && (date < d.maturityDate || d.autoRenews)) items.push({ valueInrPaise: depositValueMinor(d, date), assetClass: "deposits", platform: d.institution, owners: [{ personId: d.personId, share: 1 }] });
    }
    for (const m of input.manual ?? []) if (m.from === null || m.from <= date) items.push(m);
    items.push(...(input.daily?.(date) ?? []));
    for (const b of input.balances) {
      const account = input.accounts.get(b.accountId);
      const fx = account ? fxOn(b.currency ?? account.currency, date) : undefined;
      if (!account || fx === undefined) continue;
      items.push({ valueInrPaise: Math.round(balanceOn(b, date) * fx), assetClass: "cash", platform: account.platform, owners: account.owners });
    }
    days.push({ date, rows: aggregateNetWorth(items), unpriced });
  }
  return days;
}

/** Every day from `from` to `to` inclusive. */
export function daysFrom(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
