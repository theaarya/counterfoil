import type { StepOutcome } from "../collector/steps";
import { eventStatements, splitsStatement, splitTrades, type SplitEvent } from "./events";
import type { FifoTxn } from "./fifo";
import { addDays, nowIso } from "../lib/dates";
import {
  BROWSER_USER_AGENT,
  fetchJson,
  parseFrankfurterSeries,
  parseMfapiHistory,
  asTraded,
  parseYahooEvents,
  parseYahooHistory,
  SOURCE_URLS,
  type Fetcher,
  type PricePoint,
} from "../prices/sources";
import { TOTAL_KEY, type Owner } from "./aggregate";
import type { DepositTerms } from "./deposits";
import { backRolledBalances, lastOnOrBefore, netWorthOn, statementBalances, type BalanceSeries, type DatedValue } from "./history";
import { covers, remittancesOf, remittanceStatement, type Remittance } from "./funded";
import { ownReadingsStatement, type OwnReading } from "./own";
import { manualItemStatements, ownItemsOn, valueManualItems } from "./run";

// Net worth for every day the collector did not value, from the start of the bank history (a linked source may keep about a
// year) to today. The nightly run fills whatever is missing, so a missed night heals itself and nothing is
// typed in by hand. Past prices come from the same keyless sources as today's, fetched once per holding.

/** Days per Workflow step: one step reads its inputs once and writes about 40 rows a day. */
export const HISTORY_DAYS_PER_STEP = 31;
/** Past prices and rates fetched for the history are counted apart from the days it rewrites. */
export const PAST_PRICES_SOURCE = "past_prices";
/** A stored price this close after the day it is needed from counts as covering it (weekends, holidays). */
const PRICE_GAP_DAYS = 7;
/** A Yahoo symbol guessed for a holding without a ticker is used only if its last close is this close to today's price. */
const GUESSED_TICKER_TOLERANCE = 0.1;
/** Rows per multi-row INSERT, within D1's 100 bound parameters per statement. */
const PRICE_ROWS_PER_INSERT = 16;
const NET_WORTH_ROWS_PER_INSERT = 25;


/**
 * First day with a known balance for every account whose balance is rolled back from today (linked accounts):
 * the latest of their first transactions. Null before any such account has transactions.
 */
export async function historyStart(db: D1Database): Promise<string | null> {
  return db
    .prepare(
      `SELECT MAX(first) AS start FROM (
         SELECT MIN(t.txn_date) AS first FROM bank_txns t JOIN accounts a ON a.id = t.account_id
         WHERE a.closed_on IS NULL AND t.source = 'linked' GROUP BY t.account_id)`,
    )
    .first<string | null>("start");
}

// Bank rows a feed brings within this many days are the night's news, not history arriving late.
const LATE_ROW_DAYS = 2;

/**
 * Days from the history start up to the last valued day, oldest first. Every such day is worked out again each
 * night, so a deposit, trade or category added later reaches the past too; fillHistoryDays writes only the days
 * whose figures changed. A day the collector valued itself is left alone (its balances are what the sources said
 * that day) unless it was valued before the collector knew something that applies to it: bank rows that arrived
 * late (an account linked later brings its past; a statement imported late), or a deposit, holding, trade or split added
 * later with an earlier date. Left alone, such a day misses that money, and the change from it (the week's)
 * counts the whole amount as new.
 */
export async function historyDays(db: D1Database, start: string): Promise<string[]> {
  const [last, valued, ...missed] = await db.batch<{ d: string | null } | { asOf: string } | { from: string | null; until: string | null }>([
    db.prepare("SELECT MAX(as_of) AS d FROM net_worth_daily WHERE dimension = 'total' AND dim_key = ?").bind(TOTAL_KEY),
    db.prepare("SELECT DISTINCT as_of AS asOf FROM balances_daily WHERE as_of >= ?").bind(start),
    // Windows of days valued before something reached them: [from, until).
    db.prepare(
      `SELECT MIN(txn_date) AS "from", date(MAX(created_at), '+1 day') AS until FROM bank_txns
       WHERE txn_date < date(created_at, '-${LATE_ROW_DAYS} day') GROUP BY account_id, substr(created_at, 1, 10)
       UNION ALL SELECT start_date, date(created_at, '+1 day') FROM deposits WHERE status IN ('active', 'matured')
       UNION ALL SELECT acquired_on, date(created_at, '+1 day') FROM manual_assets WHERE status = 'active' AND acquired_on IS NOT NULL
       UNION ALL SELECT trade_date, date(created_at, '+1 day') FROM inv_txns WHERE kind <> 'dividend'`,
    ),
    // Apart from the rest: D1 takes five SELECTs in one UNION at most. The first reading of a balance kept by hand
    // reaches all the past, a later one only the days since it; a split is often announced the day after it.
    db.prepare(
      `SELECT CASE WHEN r.as_of = (SELECT MIN(as_of) FROM own_readings WHERE balance_id = r.balance_id) THEN '' ELSE r.as_of END AS "from", date(r.typed_at, '+1 day') AS until FROM own_readings r
       UNION ALL SELECT ex_date, date(fetched_at, '+1 day') FROM instrument_events WHERE kind = 'split'`,
    ),
  ]);
  const until = (last!.results[0] as { d: string | null } | undefined)?.d;
  if (!until) return [];
  const own = new Set((valued!.results as { asOf: string }[]).map((r) => r.asOf));
  const windows = missed.flatMap((m) => m.results as { from: string | null; until: string | null }[]).filter((w) => w.from !== null && w.until && w.from < w.until);
  const rebuild = (d: string) => windows.some((w) => (w.from as string) <= d && d < (w.until as string));
  const out: string[] = [];
  for (let d = start; d < until; d = addDays(d, 1)) if (!own.has(d) || rebuild(d)) out.push(d);
  return out;
}

/** The day of the first trade on record, or null. */
export const firstTradeDate = (db: D1Database) => db.prepare("SELECT MIN(trade_date) AS d FROM inv_txns WHERE kind = 'buy'").first<string | null>("d");

export interface HistoryPriceTarget {
  instrumentId: number;
  source: "mfapi" | "yahoo";
  key: string;
  from: string;
  /** Set when the Yahoo symbol is a guess: today's price it must match. */
  check?: { price: number; currency: string };
}

/** Holdings held at some point since `start` whose stored prices do not reach back to when they were needed. */
export async function listHistoryPriceTargets(db: D1Database, start: string, today: string): Promise<HistoryPriceTarget[]> {
  const { results } = await db
    .prepare(
      `WITH held AS (
         SELECT instrument_id AS id, MIN(CASE WHEN trade_date >= ? THEN trade_date END) AS firstIn,
                SUM(CASE WHEN trade_date < ? THEN (CASE kind WHEN 'buy' THEN quantity ELSE -quantity END) ELSE 0 END) AS before
         FROM inv_txns WHERE kind IN ('buy', 'sell') AND instrument_id IS NOT NULL GROUP BY instrument_id
       )
       SELECT i.id, i.kind, i.symbol, i.currency, i.amfi_code AS amfiCode, i.ticker, i.events_from AS eventsFrom,
              h.firstIn, COALESCE(h.before, 0) AS before, m.acquiredOn, m.isFixed,
              (SELECT MIN(price_date) FROM prices_daily WHERE instrument_id = i.id) AS firstPrice,
              (SELECT price FROM prices_daily WHERE instrument_id = i.id ORDER BY price_date DESC LIMIT 1) AS lastPrice,
              (SELECT currency FROM prices_daily WHERE instrument_id = i.id ORDER BY price_date DESC LIMIT 1) AS lastCurrency,
              (SELECT rate FROM fx_daily WHERE base = i.currency AND quote = 'INR' ORDER BY rate_date DESC LIMIT 1) AS lastFx
       FROM instruments i
       LEFT JOIN held h ON h.id = i.id
       LEFT JOIN (SELECT instrument_id, MIN(COALESCE(acquired_on, '')) AS acquiredOn, 1 AS isFixed FROM manual_assets
                  WHERE kind = 'fixed_holding' AND status = 'active' GROUP BY instrument_id) m ON m.instrument_id = i.id
       WHERE h.before > 1e-9 OR h.firstIn IS NOT NULL OR m.isFixed = 1`,
    )
    .bind(start, start)
    .all<{
      id: number;
      kind: string;
      symbol: string;
      currency: string;
      amfiCode: string | null;
      ticker: string | null;
      eventsFrom: string | null;
      firstIn: string | null;
      before: number;
      acquiredOn: string | null;
      isFixed: number | null;
      firstPrice: string | null;
      lastPrice: number | null;
      lastCurrency: string | null;
      lastFx: number | null;
    }>();
  return results.flatMap((r): HistoryPriceTarget[] => {
    const heldFrom = [r.before > 1e-9 || (r.isFixed && !r.acquiredOn) ? start : undefined, r.firstIn ?? undefined, r.acquiredOn || undefined]
      .filter((d): d is string => !!d)
      .map((d) => (d < start ? start : d))
      .sort()[0];
    if (!heldFrom || heldFrom >= today) return [];
    const from = addDays(heldFrom, -PRICE_GAP_DAYS);
    const priced = r.firstPrice !== null && r.firstPrice <= addDays(heldFrom, PRICE_GAP_DAYS);
    // A listed holding also needs its dividends and splits read as far back, once: prices alone may be stored already.
    if (priced && ((r.kind === "mf" && r.amfiCode) || (r.eventsFrom !== null && r.eventsFrom <= from))) return [];
    if (r.kind === "mf" && r.amfiCode) return [{ instrumentId: r.id, source: "mfapi", key: r.amfiCode, from }];
    if (r.ticker) return [{ instrumentId: r.id, source: "yahoo", key: r.ticker, from }];
    // ⚠ A US holding from INDmoney has no ticker; its symbol is tried on Yahoo and kept only if the prices agree.
    if (r.currency !== "INR" && (r.kind === "stock" || r.kind === "etf") && r.lastPrice !== null && r.lastCurrency && /^[A-Z][A-Z.-]{0,9}$/.test(r.symbol)) {
      // INDmoney stores its price in rupees; Yahoo quotes the listing's own currency, so compare in that one.
      const check =
        r.lastCurrency === "INR" && r.lastFx ? { price: r.lastPrice / r.lastFx, currency: r.currency } : { price: r.lastPrice, currency: r.lastCurrency };
      return [{ instrumentId: r.id, source: "yahoo", key: r.symbol, from, check }];
    }
    return [];
  });
}

/** Notes how far back a holding's dividends and splits were asked for, found or not. */
const readUpTo = (db: D1Database, t: HistoryPriceTarget) => db.prepare("UPDATE instruments SET events_from = MIN(COALESCE(events_from, ?1), ?1) WHERE id = ?2").bind(t.from, t.instrumentId);

/** One holding's daily prices since `from`, stored beside the collector's own. */
export async function fetchPriceHistory(db: D1Database, fetcher: Fetcher, target: HistoryPriceTarget, today: string): Promise<StepOutcome> {
  const source = `history:${target.source}`;
  try {
    let points: PricePoint[];
    let events: D1PreparedStatement[] = [];
    let currency = "INR";
    if (target.source === "mfapi") {
      points = parseMfapiHistory(await fetchJson(fetcher, SOURCE_URLS.mfapiHistory(target.key, target.from, today)));
    } else {
      const json = await fetchJson(fetcher, SOURCE_URLS.yahooChartBetween(target.key, unixDay(target.from), unixDay(addDays(today, 1))), {
        headers: { "User-Agent": BROWSER_USER_AGENT },
      });
      points = parseYahooHistory(json);
      currency = (json as { chart?: { result?: { meta?: { currency?: string } }[] } }).chart?.result?.[0]?.meta?.currency ?? "";
      const found = parseYahooEvents(json);
      events = eventStatements(db, target.instrumentId, found, currency, "yahoo");
      if (target.check) {
        const last = points[points.length - 1]?.value;
        const agrees = currency === target.check.currency && last !== undefined && Math.abs(last / target.check.price - 1) <= GUESSED_TICKER_TOLERANCE;
        if (!agrees) {
          await readUpTo(db, target).run();
          return { source: PAST_PRICES_SOURCE, ok: true, rows: 0, detail: `instrument ${target.instrumentId}: symbol is not its Yahoo ticker; held at today's price` };
        }
      }
      points = asTraded(points, found.splits);
    }
    points = points.filter((p) => p.date >= target.from && p.date < today);
    await insertRows(
      db,
      "INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES ",
      "(?, ?, ?, ?, ?, ?)",
      points.map((p) => [target.instrumentId, p.date, p.value, currency, source, nowIso()]),
      PRICE_ROWS_PER_INSERT,
      [...events, readUpTo(db, target)],
      // A price a source gave on the day stays; one fetched for the past may have been rewritten for a later split.
      " ON CONFLICT (instrument_id, price_date) DO UPDATE SET price = excluded.price, fetched_at = excluded.fetched_at WHERE source = excluded.source AND ABS(price - excluded.price) > 1e-9",
    );
    return { source: PAST_PRICES_SOURCE, ok: true, rows: points.length };
  } catch (error) {
    // A listing renamed or gone from the source (its own trade prices stand in) is not a failing source.
    if (error instanceof Error && / HTTP 404$/.test(error.message)) {
      await readUpTo(db, target).run();
      return { source: PAST_PRICES_SOURCE, ok: true, rows: 0, detail: `instrument ${target.instrumentId}: no past prices under its ticker` };
    }
    return { source: PAST_PRICES_SOURCE, ok: false, rows: 0, detail: `instrument ${target.instrumentId}: ${error instanceof Error ? error.message.slice(0, 160) : "unknown"}` };
  }
}

/** Past INR rates for each other currency in use, when the stored ones start after `start`. */
export async function fetchFxHistory(db: D1Database, fetcher: Fetcher, start: string, today: string): Promise<StepOutcome> {
  const { results } = await db
    .prepare(
      `SELECT c.currency, (SELECT MIN(rate_date) FROM fx_daily WHERE base = c.currency AND quote = 'INR') AS first FROM (
         SELECT currency FROM accounts WHERE closed_on IS NULL UNION SELECT currency FROM instruments UNION SELECT currency FROM prices_daily) c
       WHERE c.currency <> 'INR'`,
    )
    .all<{ currency: string; first: string | null }>();
  let rows = 0;
  try {
    for (const c of results) {
      if (c.first && c.first <= addDays(start, PRICE_GAP_DAYS)) continue;
      const from = addDays(start, -PRICE_GAP_DAYS);
      const points = parseFrankfurterSeries(await fetchJson(fetcher, SOURCE_URLS.frankfurterSeries(from, today, c.currency, "INR")), "INR");
      await insertRows(
        db,
        "INSERT OR IGNORE INTO fx_daily (base, quote, rate_date, rate, source, fetched_at) VALUES ",
        "(?, 'INR', ?, ?, 'frankfurter', ?)",
        points.map((p) => [c.currency, p.date, p.value, nowIso()]),
        PRICE_ROWS_PER_INSERT,
      );
      rows += points.length;
    }
    return { source: PAST_PRICES_SOURCE, ok: true, rows };
  } catch (error) {
    return { source: PAST_PRICES_SOURCE, ok: false, rows, detail: `fx: ${error instanceof Error ? error.message.slice(0, 160) : "unknown"}` };
  }
}

/** Works out net worth for `dates` (ascending, one step's worth) and stores it; days already valued are kept. */
export async function fillHistoryDays(db: D1Database, dates: readonly string[]): Promise<{ days: number; unpriced: number }> {
  if (dates.length === 0) return { days: 0, unpriced: 0 };
  const first = dates[0]!;
  const last = dates[dates.length - 1]!;
  const windowFrom = addDays(first, -31);
  const [owners, accounts, instruments, trades, fixed, prices, firstPrices, fx, latestBalances, bankRows, depositRows, stored, splits, readings, sentRows, nightRows, ...manualRows] = await db.batch<unknown>([
    db.prepare("SELECT account_id AS accountId, person_id AS personId, share FROM account_owners"),
    db.prepare("SELECT id, kind, platform, currency FROM accounts WHERE closed_on IS NULL"),
    db.prepare("SELECT id, asset_class AS assetClass FROM instruments"),
    db.prepare(
      `SELECT account_id AS accountId, instrument_id AS instrumentId, trade_date AS date, kind, quantity, price, currency
       FROM inv_txns t WHERE kind IN ('buy', 'sell', 'bonus', 'split') AND instrument_id IS NOT NULL AND trade_date <= ?
       ORDER BY trade_date, id`,
    ).bind(last),
    db.prepare(
      `SELECT account_id AS accountId, instrument_id AS instrumentId, person_id AS personId, quantity, acquired_on AS acquiredOn
       FROM manual_assets m WHERE kind = 'fixed_holding' AND status = 'active'`,
    ),
    // Both driven from instruments so each reads only its own rows through the (instrument_id, price_date) key;
    // filtering prices_daily by date alone read the whole table in every chunk.
    db.prepare(
      `SELECT p.instrument_id AS instrumentId, p.price_date AS date, p.price AS value, p.currency
       FROM instruments i CROSS JOIN prices_daily p ON p.instrument_id = i.id AND p.price_date BETWEEN ? AND ? ORDER BY p.price_date`,
    ).bind(windowFrom, last),
    db.prepare(
      `SELECT p.instrument_id AS instrumentId, p.price_date AS date, p.price AS value, p.currency
       FROM instruments i CROSS JOIN prices_daily p ON p.instrument_id = i.id
         AND p.price_date = (SELECT MIN(price_date) FROM prices_daily WHERE instrument_id = i.id)`,
    ),
    db.prepare("SELECT base, rate_date AS date, rate AS value FROM fx_daily WHERE quote = 'INR' AND (rate_date BETWEEN ? AND ? OR rate_date = (SELECT MIN(rate_date) FROM fx_daily f WHERE f.base = fx_daily.base AND f.quote = 'INR')) ORDER BY rate_date").bind(windowFrom, last),
    db.prepare(
      `SELECT b.account_id AS accountId, b.balance_minor AS balanceMinor, b.balance_date AS balanceDate, b.currency,
              (SELECT f.balance_minor FROM balances_daily f WHERE f.account_id = a.id ORDER BY f.as_of LIMIT 1) AS firstBalanceMinor,
              (SELECT MIN(f.as_of) FROM balances_daily f WHERE f.account_id = a.id) AS firstBalanceOn
       FROM accounts a CROSS JOIN balances_daily b ON b.account_id = a.id
         AND b.as_of = (SELECT MAX(as_of) FROM balances_daily WHERE account_id = a.id)
       WHERE a.closed_on IS NULL`,
    ),
    db.prepare(
      `SELECT account_id AS accountId, txn_date AS date, amount_minor AS amountMinor, balance_minor AS balanceMinor, source
       FROM bank_txns WHERE account_id IN (SELECT id FROM accounts WHERE closed_on IS NULL) ORDER BY account_id, txn_date, id`,
    ),
    db.prepare(
      `SELECT person_id AS personId, kind, institution, principal_minor AS principalMinor, installment_minor AS installmentMinor, rate_pct AS ratePct,
              compounding, start_date AS startDate, maturity_date AS maturityDate, pays_out AS paysOut, auto_renews AS autoRenews
       FROM deposits WHERE status IN ('active', 'matured') AND start_date <= ?`,
    ).bind(last),
    db.prepare("SELECT as_of AS date, dimension, dim_key AS key, value_inr_paise AS v FROM net_worth_daily WHERE as_of BETWEEN ? AND ?").bind(first, last),
    splitsStatement(db),
    ownReadingsStatement(db),
    remittanceStatement(db),
    // What accounts known only by today's units held on each night they were read.
    db.prepare(
      `SELECT h.as_of AS date, h.account_id AS accountId, h.instrument_id AS instrumentId, h.value_inr_paise AS valueInrPaise, h.cost_inr_paise AS costPaise,
              (SELECT MIN(as_of) FROM holdings_daily f WHERE f.account_id = h.account_id) AS firstNight
       FROM holdings_daily h
       WHERE (h.as_of BETWEEN ? AND ? OR h.as_of = (SELECT MIN(as_of) FROM holdings_daily f WHERE f.account_id = h.account_id))
         AND EXISTS (SELECT 1 FROM manual_assets m WHERE m.account_id = h.account_id AND m.kind = 'fixed_holding' AND m.acquired_on IS NULL)
         AND NOT EXISTS (SELECT 1 FROM manual_assets m WHERE m.account_id = h.account_id AND m.instrument_id = h.instrument_id AND m.kind = 'fixed_holding' AND m.acquired_on IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM inv_txns t WHERE t.account_id = h.account_id AND t.instrument_id = h.instrument_id)`,
    ).bind(first, last),
    ...manualItemStatements(db, last),
  ]);
  const rows = <T>(r: D1Result<unknown> | undefined) => (r?.results ?? []) as T[];

  const ownersByAccount = new Map<string, Owner[]>();
  for (const o of rows<{ accountId: string; personId: string; share: number }>(owners)) {
    ownersByAccount.set(o.accountId, [...(ownersByAccount.get(o.accountId) ?? []), { personId: o.personId, share: o.share }]);
  }
  const accountMap = new Map(
    rows<{ id: string; kind: string; platform: string; currency: string }>(accounts).map((a) => [a.id, { kind: a.kind, platform: a.platform, currency: a.currency, owners: ownersByAccount.get(a.id) ?? [] }]),
  );
  // Nothing was at a US broker before the first transfer abroad left the bank.
  const nights = rows<{ date: string; accountId: string; instrumentId: number; valueInrPaise: number; costPaise: number; firstNight: string }>(nightRows);
  const firstAbroad = nights.filter((n) => accountMap.get(n.accountId)?.kind === "broker_us" && n.date === n.firstNight);
  const sent = remittancesOf(rows<Remittance & { narration: string }>(sentRows), firstAbroad.map((n) => n.firstNight).sort()[0]);
  const fundedOn = covers(sent, firstAbroad.reduce((s, n) => s + n.costPaise, 0)) ? (sent[0] as Remittance).date : null;
  const abroad = (accountId: string) => ["broker_us", "wallet"].includes(accountMap.get(accountId)?.kind ?? "") && accountMap.get(accountId)?.currency !== "INR";
  const priceMap = new Map<number, { currency: string; points: DatedValue[] }>();
  for (const p of [...rows<{ instrumentId: number; date: string; value: number; currency: string }>(firstPrices), ...rows<{ instrumentId: number; date: string; value: number; currency: string }>(prices)]) {
    const series = priceMap.get(p.instrumentId) ?? { currency: p.currency, points: [] };
    // ⚠ A holding priced in two currencies over time keeps the first one's series only.
    if (series.currency === p.currency && series.points[series.points.length - 1]?.date !== p.date) series.points.push({ date: p.date, value: p.value });
    priceMap.set(p.instrumentId, series);
  }
  for (const s of priceMap.values()) s.points.sort((a, b) => a.date.localeCompare(b.date));
  const fxMap = new Map<string, DatedValue[]>();
  for (const r of rows<{ base: string; date: string; value: number }>(fx)) fxMap.set(r.base, [...(fxMap.get(r.base) ?? []), { date: r.date, value: r.value }]);

  // Cash: statement accounts from their running balance; linked accounts rolled back from today's balance
  // through their transactions; any other account (a broker wallet) at its first known balance ⚠.
  const byAccount = new Map<string, { date: string; amountMinor: number; balanceMinor: number | null; source: string }[]>();
  const bankTxns = rows<{ accountId: string; date: string; amountMinor: number; balanceMinor: number | null; source: string }>(bankRows);
  for (const t of bankTxns) {
    const list = byAccount.get(t.accountId);
    if (list) list.push(t);
    else byAccount.set(t.accountId, [t]);
  }
  const balances: BalanceSeries[] = [];
  const latest = rows<{ accountId: string; balanceMinor: number; balanceDate: string; currency: string; firstBalanceMinor: number; firstBalanceOn: string }>(latestBalances);
  for (const b of latest) {
    const txns = byAccount.get(b.accountId) ?? [];
    const statement = txns.filter((t) => t.source !== "linked" && t.balanceMinor !== null);
    let series: BalanceSeries | undefined;
    if (statement.length > 0) series = statementBalances(b.accountId, statement.map((t) => ({ date: t.date, amountMinor: t.amountMinor, balanceMinor: t.balanceMinor! })));
    else if (txns.length > 0) series = backRolledBalances(b.accountId, { date: b.balanceDate, balanceMinor: b.balanceMinor }, txns);
    // No rows to roll back through: before the collector saw it, held at the first balance it saw (the closest
    // known), so the past stays put when today's balance moves. ⚠ Earlier changes in it are not known.
    else if (fundedOn !== null && abroad(b.accountId)) series = { accountId: b.accountId, points: [{ date: fundedOn, value: b.firstBalanceMinor }], opening: 0 };
    else series = { accountId: b.accountId, points: [], opening: b.firstBalanceMinor };
    if (series) balances.push({ ...series, currency: b.currency });
  }
  // A night that read the shares abroad but not yet the cash beside them misses what was still to be invested: until
  // the cash is read too, such a day holds what the transfer became.
  const cashAbroadFrom = latest.filter((b) => abroad(b.accountId)).map((b) => b.firstBalanceOn).sort()[0] ?? "";
  // One pool of units per owner and instrument, as rebuildLots keys its FIFO.
  const ownerKey = new Map<string, string>();
  for (const o of [...rows<{ accountId: string; personId: string; share: number }>(owners)].sort((x, y) => x.personId.localeCompare(y.personId))) {
    ownerKey.set(o.accountId, `${ownerKey.get(o.accountId) ?? ""}${o.personId}:${o.share};`);
  }

  const poolOf = (t: { accountId: string; instrumentId: number }) => `${ownerKey.get(t.accountId) ?? `account:${t.accountId}`}\u0000${t.instrumentId}`;
  const tradeRows = rows<{ accountId: string; instrumentId: number; date: string; kind: FifoTxn["kind"]; quantity: number; price: number | null; currency: string }>(trades);

  const days = netWorthOn({
    dates,
    accounts: accountMap,
    balances,
    trades: [
      // Splits first, so one takes effect before the day's own trades.
      ...splitTrades(rows<SplitEvent>(splits), tradeRows, poolOf).map((s) => ({ ...s, kind: "split" as const, quantity: 0, price: null, currency: "INR" })),
      ...tradeRows.map((t) => ({ ...t, pool: poolOf(t) })),
    ],
    fixed: rows<{ accountId: string; instrumentId: number; personId: string; quantity: number; acquiredOn: string | null }>(fixed).map((f) => ({ ...f, countedFrom: f.acquiredOn ?? (abroad(f.accountId) ? fundedOn : null) })),
    nightly: nights.filter((n) => n.date >= first && !(abroad(n.accountId) && n.date < cashAbroadFrom)).reduce((m, n) => m.set(n.date, [...(m.get(n.date) ?? []), n]), new Map<string, typeof nights>()),
    instruments: new Map(rows<{ id: number; assetClass: string }>(instruments).map((i) => [i.id, { assetClass: i.assetClass }])),
    prices: priceMap,
    fx: fxMap,
    deposits: rows<DepositTerms & { personId: string; institution: string; autoRenews: number }>(depositRows),
    // Deposits come from their own rows above, by date.
    manual: valueManualItems(manualRows, last, (c, d) => (c === "INR" ? 1 : (lastOnOrBefore(fxMap.get(c), d) ?? fxMap.get(c)?.[0]?.value)), (id) => lastOnOrBefore(priceMap.get(id)?.points, last)).items.filter(
      (m) => m.kind !== "deposit" && m.kind !== "own",
    ),
    daily: (date) => ownItemsOn(rows<OwnReading>(readings), date),
  });
  // Only figures that differ from what is stored are written: one account's balance moving touches a handful of
  // a day's rows, not all of them. Figures no longer worked out for a day are removed.
  const storedByDay = new Map<string, Map<string, number>>();
  for (const r of rows<{ date: string; dimension: string; key: string; v: number }>(stored)) {
    const day = storedByDay.get(r.date) ?? new Map<string, number>();
    day.set(`${r.dimension}\u0000${r.key}`, r.v);
    storedByDay.set(r.date, day);
  }
  const upserts: unknown[][] = [];
  const removals: D1PreparedStatement[] = [];
  let changedDays = 0;
  for (const d of days) {
    const before = storedByDay.get(d.date) ?? new Map<string, number>();
    const now = new Set<string>();
    let changed = false;
    for (const r of d.rows) {
      const key = `${r.dimension}\u0000${r.key}`;
      now.add(key);
      if (before.get(key) !== r.valueInrPaise) {
        upserts.push([d.date, r.dimension, r.key, r.valueInrPaise]);
        changed = true;
      }
    }
    for (const key of before.keys()) {
      if (now.has(key)) continue;
      const [dimension, dimKey] = key.split("\u0000");
      removals.push(db.prepare("DELETE FROM net_worth_daily WHERE as_of = ? AND dimension = ? AND dim_key = ?").bind(d.date, dimension, dimKey));
      changed = true;
    }
    if (changed) changedDays++;
  }
  // One batch per chunk, so a day never shows half old and half new figures.
  await insertRows(
    db,
    "INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES ",
    "(?, ?, ?, ?)",
    upserts,
    NET_WORTH_ROWS_PER_INSERT,
    removals,
    " ON CONFLICT (as_of, dimension, dim_key) DO UPDATE SET value_inr_paise = excluded.value_inr_paise",
  );
  return { days: changedDays, unpriced: Math.max(0, ...days.map((d) => d.unpriced)) };
}

export async function insertRows(db: D1Database, head: string, tuple: string, values: unknown[][], perStatement: number, before: D1PreparedStatement[] = [], tail = ""): Promise<void> {
  const statements = [...before, ...insertStatements(db, head, tuple, values, perStatement, tail)];
  if (statements.length > 0) await db.batch(statements);
}

/** Multi-row INSERTs of `perStatement` rows each, for a caller's own batch. */
export function insertStatements(db: D1Database, head: string, tuple: string, values: unknown[][], perStatement: number, tail = ""): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < values.length; i += perStatement) {
    const chunk = values.slice(i, i + perStatement);
    statements.push(db.prepare(head + chunk.map(() => tuple).join(", ") + tail).bind(...chunk.flat()));
  }
  return statements;
}

function unixDay(isoDate: string): number {
  return Math.floor(Date.parse(`${isoDate}T00:00:00Z`) / 1000);
}
