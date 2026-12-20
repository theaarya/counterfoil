import { addDays, nowIso } from "../lib/dates";
import type { PriceEvents } from "../prices/sources";

// Dividends and splits from the exchanges' announcements (instrument_events). A split no source recorded as a
// trade is applied to the lots; dividends become inv_txns rows worked out from the units held on the ex-date.

/** A source may date a split or bonus a few days before the ex-date, or report it weeks later. */
const RECORDED_BEFORE_DAYS = 7;
const RECORDED_AFTER_DAYS = 60;
/** An ex-date moved by at most this much is the same event. */
const MOVED_DAYS = 7;
const DIVIDEND_SOURCE = "dividend_per_unit";

export interface SplitEvent {
  instrumentId: number;
  exDate: string;
  /** New units per old unit. */
  ratio: number;
}

export const eventStatements = (db: D1Database, instrumentId: number, events: PriceEvents, currency: string, source: string): D1PreparedStatement[] =>
  (["dividends", "splits"] as const).flatMap((list) =>
    events[list].flatMap((e) => [
      // The same event on another date close by: the exchange moved it.
      db
        .prepare(`DELETE FROM instrument_events WHERE instrument_id = ?1 AND kind = ?2 AND ex_date <> ?3 AND ABS(julianday(ex_date) - julianday(?3)) <= ${MOVED_DAYS} AND ABS(value - ?4) <= 1e-6 * ?4 AND ex_date NOT IN (SELECT value FROM json_each(?5))`)
        .bind(instrumentId, list === "dividends" ? "dividend" : "split", e.date, e.value, JSON.stringify(events[list].map((x) => x.date))),
      db
        .prepare(
          `INSERT INTO instrument_events (instrument_id, ex_date, kind, value, currency, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (instrument_id, ex_date, kind) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at WHERE ABS(value - excluded.value) > 1e-9`,
        )
        .bind(instrumentId, e.date, list === "dividends" ? "dividend" : "split", e.value, currency, source, nowIso()),
    ]),
  );

export const splitsStatement = (db: D1Database) =>
  db.prepare("SELECT instrument_id AS instrumentId, ex_date AS exDate, value AS ratio FROM instrument_events WHERE kind = 'split' ORDER BY ex_date");

type Recorded = { instrumentId: number; kind: string; date: string };
/** Whether one owner's own trades already hold this split, as any of `kinds`. */
export const coveredBy = (e: SplitEvent, trades: readonly Recorded[], kinds: readonly string[]) =>
  trades.some((t) => kinds.includes(t.kind) && t.instrumentId === e.instrumentId && t.date >= addDays(e.exDate, -RECORDED_BEFORE_DAYS) && t.date <= addDays(e.exDate, RECORDED_AFTER_DAYS));

/** Splits an owner's source did not send, as FIFO trades: one per pool that held it before (the ratio reaches every lot in the pool). */
export function splitTrades<T extends Recorded & { accountId: string }>(events: readonly SplitEvent[], trades: readonly T[], poolOf: (t: T) => string) {
  const pools = new Map<string, T[]>();
  for (const t of trades) pools.set(poolOf(t), [...(pools.get(poolOf(t)) ?? []), t]);
  return [...pools].flatMap(([pool, own]) =>
    events.flatMap((e) => {
      const first = own.find((t) => t.instrumentId === e.instrumentId && t.date < e.exDate);
      return first && !coveredBy(e, own, ["split", "bonus"]) ? [{ pool, accountId: first.accountId, instrumentId: e.instrumentId, date: e.exDate, ratio: e.ratio }] : [];
    }),
  );
}

/** Two accounts with an owner in common (or one account twice). */
export const sameOwnerSql = (a: string, b: string) =>
  `(${a} = ${b} OR EXISTS (SELECT 1 FROM account_owners x JOIN account_owners y ON y.person_id = x.person_id WHERE x.account_id = ${a} AND y.account_id = ${b}))`;

/** Units of every traded lot at each time: still open, or sold on `soldOn`. Quantities are as they stood at the end. */
const LOT_SPANS = `
  SELECT account_id, instrument_id, quantity_open AS quantity, acquired_on, NULL AS sold_on FROM lots
  UNION ALL
  SELECT b.account_id, r.instrument_id, r.quantity, r.acquired_on, r.sold_on FROM realised_gains r JOIN inv_txns b ON b.id = r.buy_txn_id`;

/**
 * One dividend row per account, holding and ex-date: units bought before it and not sold before it, times what was
 * paid per unit (before tax). One its source or its owner recorded, within weeks of the ex-date, is left as recorded.
 */
export async function recordDividends(db: D1Database): Promise<{ rows: number }> {
  const due = `
    SELECT s.account_id, e.instrument_id, e.ex_date, e.currency, e.value AS per_unit,
           SUM(s.quantity / COALESCE((SELECT EXP(SUM(LN(x.value))) FROM instrument_events x
             WHERE x.kind = 'split' AND x.instrument_id = e.instrument_id AND x.ex_date > e.ex_date AND (s.sold_on IS NULL OR x.ex_date <= s.sold_on)
               AND NOT EXISTS (SELECT 1 FROM inv_txns b WHERE b.kind = 'bonus' AND b.instrument_id = x.instrument_id AND ${sameOwnerSql("b.account_id", "s.account_id")}
                 AND b.trade_date BETWEEN date(x.ex_date, '-${RECORDED_BEFORE_DAYS} day') AND date(x.ex_date, '+${RECORDED_AFTER_DAYS} day'))), 1)) AS units
    FROM instrument_events e JOIN (${LOT_SPANS}) s ON s.instrument_id = e.instrument_id AND s.acquired_on < e.ex_date AND (s.sold_on IS NULL OR s.sold_on >= e.ex_date)
    WHERE e.kind = 'dividend' AND NOT EXISTS (SELECT 1 FROM inv_txns t WHERE t.instrument_id = e.instrument_id AND t.account_id = s.account_id AND t.kind = 'dividend' AND t.source <> '${DIVIDEND_SOURCE}'
      AND t.trade_date BETWEEN date(e.ex_date, '-${RECORDED_BEFORE_DAYS} day') AND date(e.ex_date, '+${RECORDED_AFTER_DAYS} day'))
    GROUP BY s.account_id, e.instrument_id, e.ex_date`;
  const [, written] = await db.batch([
    db.prepare(
      `DELETE FROM inv_txns WHERE source = '${DIVIDEND_SOURCE}' AND NOT EXISTS (
         SELECT 1 FROM (${due}) d WHERE d.account_id = inv_txns.account_id AND d.instrument_id = inv_txns.instrument_id AND d.ex_date = inv_txns.trade_date)`,
    ),
    db.prepare(
      `INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, price, amount_minor, currency, source, dedupe_key)
       SELECT account_id, instrument_id, ex_date, 'dividend', units, per_unit, CAST(ROUND(units * per_unit * 100) AS INTEGER), currency, '${DIVIDEND_SOURCE}', 'dividend:' || instrument_id || ':' || ex_date
       FROM (${due}) WHERE units > 0
       ON CONFLICT (account_id, dedupe_key) DO UPDATE SET quantity = excluded.quantity, price = excluded.price, amount_minor = excluded.amount_minor
         WHERE amount_minor <> excluded.amount_minor`,
    ),
  ]);
  return { rows: written?.meta.changes ?? 0 };
}
