import { z } from "zod";
import { cards, type Card } from "../analysis/advice";
import { checkHoldings, NEWS_DAYS, type CheckedHolding } from "../analysis/checks";
import type { MoneyView } from "../analysis/money";
import { unusualMove, type PricePoint } from "../analysis/moves";
import { needsFrom, type HoldingMove, type Needs } from "../analysis/needs";
import type { StepOutcome } from "../collector/steps";
import { oddPayments, regularBuys, type Buy, type Sip } from "../analysis/sips";
import { duesFor, mergeDues, sourceLabel, taxDues, upcomingDues } from "../dashboard/attention";
import { payee } from "../dashboard/payee";
import { addDays, daysBetween, nowIso } from "../lib/dates";
import { ENDED_SQL, SOURCE_IDS, SOURCES } from "../sources/connection";
import { OWN_STALE_DAYS } from "../valuation/own";
import type { Advice } from "./advice";
import type { dueChecks } from "./decisions";
import { holdingSignalsStatement, indexYear, indexYearStatement, recentNewsStatement, scoredNews, signalsById } from "./markets";
import { prefsOf, prefsStatement, type Prefs } from "./prefs";
import { flowSql, narrationRail, type AssetsView, type DataHealth } from "./queries";
import type { TaxPosition } from "./tax";

// What "Needs you" reads besides what Home already has: the switches and limits, the last two weeks' payments, the
// buys behind every regular buy, headlines on holdings, and the moves last night found. One round trip.

/** Days of payments looked through for one paid twice, a bank charge or someone new. */
const ODD_DAYS = 14;
/** Enough history for "never paid before" to mean something. */
const KNOWN_DAYS = 90;
/** Half a year of monthly buys, and a little over. */
const BUY_DAYS = 220;

const MOVES = "moves";
const moves = z.array(z.object({ instrumentId: z.number(), name: z.string(), date: z.string(), move: z.number(), usual: z.number() }));

export const buysStatement = (db: D1Database, today: string, personId: string | null) =>
  db
    .prepare(
      `SELECT t.instrument_id AS instrumentId, COALESCE(i.name, i.symbol) AS name, t.trade_date AS date, SUM(t.amount_minor * COALESCE(o.share, 1)) AS minor
       FROM inv_txns t JOIN instruments i ON i.id = t.instrument_id
       LEFT JOIN account_owners o ON o.account_id = t.account_id AND o.person_id = ?1
       WHERE t.kind = 'buy' AND t.currency = 'INR' AND t.amount_minor > 0 AND t.trade_date >= ?2 AND (?1 IS NULL OR o.person_id IS NOT NULL)
       GROUP BY t.instrument_id, t.trade_date`,
    )
    .bind(personId, addDays(today, -BUY_DAYS));

const paymentsStatement = (db: D1Database, today: string, personId: string | null) =>
  db
    .prepare(
      `WITH recent AS (
         SELECT t.id, t.account_id, t.txn_date, t.merchant, t.narration, -t.amount_minor AS minor, t.category FROM bank_txns t
         WHERE t.txn_date >= ?1 AND t.amount_minor < 0 AND ${flowSql("?2")} = 'spent'
           AND (?2 IS NULL OR t.account_id IN (SELECT account_id FROM account_owners WHERE person_id = ?2))),
       earlier AS (SELECT merchant, COUNT(*) AS n FROM bank_txns WHERE merchant IN (SELECT merchant FROM recent) AND txn_date < ?1 GROUP BY merchant)
       SELECT r.id, r.txn_date AS date, r.merchant, r.narration, r.minor, r.category, CASE WHEN r.merchant IS NULL THEN NULL ELSE COALESCE(e.n, 0) END AS earlier,
              (SELECT MIN(txn_date) FROM bank_txns WHERE account_id = r.account_id) AS since
       FROM recent r LEFT JOIN earlier e ON e.merchant = r.merchant`,
    )
    .bind(addDays(today, -ODD_DAYS), personId);

export interface NeedsReads {
  prefs: Prefs;
  signals: ReturnType<typeof signalsById>;
  news: ReturnType<typeof scoredNews>;
  index: ReturnType<typeof indexYear>;
  moves: HoldingMove[];
  buys: Buy[];
  payments: { id: number; date: string; merchant: string | null; narration: string | null; minor: number; category: string | null; earlier: number | null; since: string }[];
  ended: Set<string>;
}

export async function readNeeds(db: D1Database, today: string, personId: string | null): Promise<NeedsReads> {
  const [prefs, signals, news, index, moved, buys, payments, ended] = await db.batch<unknown>([
    prefsStatement(db),
    holdingSignalsStatement(db),
    recentNewsStatement(db, addDays(today, -NEWS_DAYS)),
    indexYearStatement(db),
    db.prepare("SELECT value FROM settings WHERE key = ?").bind(MOVES),
    buysStatement(db, today, personId),
    paymentsStatement(db, today, personId),
    db.prepare(`SELECT source FROM source_connections WHERE ${ENDED_SQL}`),
  ]);
  const rows = <T>(r: D1Result<unknown> | undefined) => (r?.results ?? []) as T[];
  const stored = rows<{ value: string }>(moved)[0]?.value;
  return {
    prefs: prefsOf(rows(prefs)[0]),
    signals: signalsById(rows(signals)),
    news: scoredNews(rows(news)),
    index: indexYear(rows(index)[0]),
    moves: stored ? moves.catch([]).parse(JSON.parse(stored)) : [],
    buys: rows(buys),
    payments: rows(payments),
    ended: new Set(rows<{ source: string }>(ended).map((r) => r.source)),
  };
}

/** Price history read for the unusual-move check: a year of trading days and some slack. */
const PRICE_LOOKBACK_DAYS = 400;
/** The id is from when this step also sent phone alerts (until 2026-12-21). A new one would leave the last of those standing on the Data page for good. */
const MOVES_SOURCE = "alerts";

/** The night's unusual moves, kept for Home. */
export async function findMoves(db: D1Database, asOf: string): Promise<StepOutcome> {
  const { results } = await db
    .prepare(
      `SELECT p.instrument_id AS id, COALESCE(i.name, i.symbol) AS name, p.price_date AS date, p.price
       FROM prices_daily p JOIN instruments i ON i.id = p.instrument_id
       WHERE p.instrument_id IN (SELECT instrument_id FROM holdings_daily WHERE as_of = ?1 AND value_inr_paise > 0) AND p.price_date >= ?2
       ORDER BY p.instrument_id, p.price_date`,
    )
    .bind(asOf, addDays(asOf, -PRICE_LOOKBACK_DAYS))
    .all<{ id: number; name: string } & PricePoint>();
  const series = new Map<number, { name: string; points: PricePoint[] }>();
  for (const r of results) {
    const one = series.get(r.id) ?? { name: r.name, points: [] };
    one.points.push({ date: r.date, price: r.price });
    series.set(r.id, one);
  }
  const found: HoldingMove[] = [...series].map(([id, one]) => unusualMove(id, one.name, one.points, asOf)).filter((m) => m !== null);
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(MOVES, JSON.stringify(found), nowIso())
    .run();
  return { source: MOVES_SOURCE, ok: true, rows: found.length };
}

export interface NeedsContext {
  today: string;
  personId: string | null;
  nameOf: (id: string) => string;
  advice: Advice;
  money: MoneyView;
  assets: AssetsView;
  health: DataHealth;
  tax: TaxPosition | null;
  lookBacks: Awaited<ReturnType<typeof dueChecks>>;
}

export interface NeedsView extends Needs {
  holdings: CheckedHolding[];
  sips: Sip[];
  cards: Card[];
}

export function buildNeeds(reads: NeedsReads, c: NeedsContext): NeedsView {
  const { today, personId, advice, assets } = c;
  const { limits, off } = reads.prefs;
  const facts = advice.facts;
  const holdings = checkHoldings(facts.holdings, reads.signals, reads.news, reads.index, today, limits.share / 100);
  const sips = regularBuys(reads.buys, today);
  const suggested = cards(facts).filter((card) => personId === null || card.personIds.length === 0 || card.personIds.includes(personId));
  const theirs = (x: { personId: string | null }) => personId === null || x.personId === null || x.personId === personId;
  const seen = reads.payments.map((p) => ({
    id: p.id,
    date: p.date,
    payee: payee(p),
    minor: p.minor,
    charge: narrationRail(p.narration) === "Charges" || /^hidden charges$/i.test(p.category ?? ""),
    before: p.earlier === null || daysBetween(p.since, today) < KNOWN_DAYS ? null : p.earlier + reads.payments.filter((o) => o.merchant === p.merchant && (o.date < p.date || (o.date === p.date && o.id < p.id))).length,
  }));
  const { items, fine } = needsFrom({
    today,
    limits,
    off,
    personId,
    money: c.money,
    untagged: c.money.untagged,
    odd: oddPayments(seen),
    dues: duesFor(mergeDues(upcomingDues(assets, c.nameOf, today, limits.days), taxDues(c.tax, today, limits.days)), personId),
    holdings,
    moves: reads.moves,
    sips,
    cards: suggested,
    tax: c.tax,
    health: c.health,
    unconnected: SOURCE_IDS.filter((s) => reads.ended.has(s)).map((source) => ({ source, label: SOURCES[source].label })),
    lookBacks: c.lookBacks.filter(theirs),
    staleBalances: assets.own.filter((b) => theirs(b) && daysBetween(b.asOf, today) > OWN_STALE_DAYS),
    sourceLabel,
  });
  return { items, fine, holdings, sips, cards: suggested };
}
