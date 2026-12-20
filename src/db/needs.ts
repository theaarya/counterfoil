import { z } from "zod";
import { cards, type Card } from "../analysis/advice";
import { checkHoldings, NEWS_DAYS, type CheckedHolding } from "../analysis/checks";
import { moneyView, type MoneyView } from "../analysis/money";
import { forPhone, needsFrom, type HoldingMove, type Needs, type PhoneNeed } from "../analysis/needs";
import { oddPayments, regularBuys, type Buy, type Sip } from "../analysis/sips";
import { duesFor, mergeDues, sourceLabel, taxDues, upcomingDues } from "../dashboard/attention";
import { payee } from "../dashboard/payee";
import { addDays, daysBetween, nowIso } from "../lib/dates";
import { SOURCE_IDS, SOURCES } from "../sources/connection";
import { OWN_STALE_DAYS } from "../valuation/own";
import { meIn } from "../dashboard/format";
import { familyAdvice, SPEND_MONTHS, type Advice } from "./advice";
import type { dueChecks } from "./decisions";
import { holdingSignalsStatement, indexYear, indexYearStatement, recentNewsStatement, scoredNews, signalsById } from "./markets";
import { prefsOf, prefsStatement, type Prefs } from "./prefs";
import { dataHealth, flowSql, listPeople, narrationRail, type AssetsView, type DataHealth } from "./queries";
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
  connected: Set<string>;
}

export async function readNeeds(db: D1Database, today: string, personId: string | null): Promise<NeedsReads> {
  const [prefs, signals, news, index, moved, buys, payments, connected] = await db.batch<unknown>([
    prefsStatement(db),
    holdingSignalsStatement(db),
    recentNewsStatement(db, addDays(today, -NEWS_DAYS)),
    indexYearStatement(db),
    db.prepare("SELECT value FROM settings WHERE key = ?").bind(MOVES),
    buysStatement(db, today, personId),
    paymentsStatement(db, today, personId),
    db.prepare("SELECT source FROM source_connections WHERE tokens_json IS NOT NULL"),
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
    connected: new Set(rows<{ source: string }>(connected).map((r) => r.source)),
  };
}

/** The nightly run's unusual moves, kept for Home. */
export const saveMovesStatement = (db: D1Database, found: readonly HoldingMove[]) =>
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(MOVES, JSON.stringify(found), nowIso());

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
    unconnected: SOURCE_IDS.filter((s) => !reads.connected.has(s)).map((source) => ({ source, label: SOURCES[source].label })),
    lookBacks: c.lookBacks.filter(theirs),
    staleBalances: assets.own.filter((b) => theirs(b) && daysBetween(b.asOf, today) > OWN_STALE_DAYS),
    sourceLabel,
  });
  return { items, fine, holdings, sips, cards: suggested };
}

/** For the phone: what Home's own list holds on the view it opens on (Me, or the family where no one is). */
export async function nightNeeds(db: D1Database, asOf: string): Promise<PhoneNeed[]> {
  const personId = meIn(await listPeople(db, "names"));
  const [{ advice, assets, people, flows, tax, prefs }, reads, health] = await Promise.all([familyAdvice(db, asOf, asOf, personId), readNeeds(db, asOf, personId), dataHealth(db, asOf)]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.displayName ?? id;
  const view = buildNeeds(reads, { today: asOf, personId, nameOf, advice, money: moneyView(flows, asOf, SPEND_MONTHS), assets, health, tax, lookBacks: [] });
  return forPhone(view, asOf, prefs.off, advice.hidden);
}
