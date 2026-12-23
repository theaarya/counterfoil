import { NEWS_DAYS, TELLING_FROM } from "../analysis/checks";
import { BAD_TO, groupStories, MATTERS_FROM, newsTone, ruleMatters, type NewsTone } from "../analysis/news";
import { lookThrough, pairOverlaps, type HeldFund, type LookThrough, type Pair } from "../analysis/overlap";
import { NSE_INDICES, newsName, US_INDICES, US_VIX_SERIES, VALUATION_INDICES, VIX_SERIES } from "../markets/collect";
import { addDays, daysBetween } from "../lib/dates";
import type { HoldingRow } from "./queries";

// Reads for the Markets page, the fund scorecard and holding pages. Everything was computed by the collector;
// these only select the latest rows.

export interface SignalRow {
  series: string;
  label: string;
  asOf: string;
  close: number;
  sma50: number | null;
  sma200: number | null;
  ema200: number | null;
  distEma200: number | null;
  rsi14: number | null;
  high52w: number;
  low52w: number;
  fromHigh: number;
  ret1m: number | null;
  ret3m: number | null;
  ret6m: number | null;
  ret1y: number | null;
  trend: "above" | "near" | "below" | null;
  rsiZone: "oversold" | "neutral" | "overbought" | null;
  drawdownZone: "near_high" | "dip" | "correction" | "bear" | null;
  cross: "golden" | "death" | null;
}

export interface SignalEvent {
  asOf: string;
  series: string;
  label: string;
  kind: "trend" | "rsi" | "drawdown" | "cross";
  fromZone: string | null;
  toZone: string;
  close: number;
}

export interface NewsItem {
  subject: string;
  kind: "news" | "filing";
  title: string;
  url: string;
  publisher: string | null;
  publishedAt: string;
  /** How likely it is to matter to the holding, 0 to 1: a decision model's score, else by rules on its kind. */
  matters: number;
  /** Good news for the holding above 0, bad below, as the decision model read it; null when it hasn't. */
  tone: number | null;
  /** What the story is about ("Results", "Rating", …), or null when no rule fits. */
  topic: string | null;
  /** Other publishers' versions of the same story, folded under this one. */
  more: number;
}

type StoredNews = Omit<NewsItem, "topic" | "more" | "matters"> & { matters: number | null };
const NEWS_COLUMNS = "subject, kind, title, url, publisher, published_at AS publishedAt, matters, tone";
/** Opinions and price talk a list keeps, so reporting isn't crowded out (Seeking Alpha runs several a day on big names). */
const MAX_VIEWS = 3;
/** Headlines read per subject before folding repeats into stories. */
const NEWS_READ_PER_SUBJECT = 30;

/**
 * Gather repeats into stories: the ones that matter first, then the rest with at most `maxViews` analysis or opinion rows,
 * each newest first. A story is good or bad news as its shown headline was read, else as another version of it was.
 */
function stories(rows: StoredNews[], name: string | null, limit: number, maxViews = MAX_VIEWS): NewsItem[] {
  const scored = scoredNews(rows);
  const told = (items: typeof scored): NewsItem[] =>
    groupStories(items, name).map(({ lead, members, label, more }) => ({ ...lead, tone: lead.tone ?? members.find((m) => m.tone !== null)?.tone ?? null, topic: label, more }));
  let views = 0;
  const rest = told(scored.filter((n) => n.matters < MATTERS_FROM)).filter((n) => (n.topic !== "Analysis" && n.topic !== "View") || ++views <= maxViews);
  return [...told(scored.filter((n) => n.matters >= MATTERS_FROM)), ...rest].slice(0, limit);
}

export interface Reading {
  value: number;
  asOf: string;
}

export interface MarketOverview {
  indices: SignalRow[];
  readings: Record<string, Reading>;
  /** Foreign investors' net equity flow, ₹ crore, over the last 5 and 20 reported days. */
  fpi5d: number | null;
  fpi20d: number | null;
  /** Mutual funds' net equity flow through the exchanges, ₹ crore, over the last 5 and 20 reported days (SEBI). */
  mf5d: number | null;
  mf20d: number | null;
  /** Both flows summed over the same last 5 and 20 days that both sources reported, so they can be set side by side. */
  paired5d: { fpi: number; mf: number } | null;
  paired20d: { fpi: number; mf: number } | null;
  events: SignalEvent[];
  news: NewsItem[];
}

const US_LABELS = new Map(US_INDICES.map((u) => [`yahoo:${u.ticker}`, u.label]));
const INDEX_ORDER = [...NSE_INDICES.map((n) => `nse:${n}`), ...US_INDICES.map((u) => `yahoo:${u.ticker}`)];

/** Display name of a series: the index's name, or the holding's `name` (joined from instruments). */
export function seriesLabel(series: string, name: string | null): string {
  if (series.startsWith("nse:")) return series.slice(4);
  return US_LABELS.get(series) ?? name ?? series;
}

/** The first string after all strings starting with `prefix`: a range an index can seek, unlike LIKE (which ignores case). */
const prefixEnd = (prefix: string) => prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);

/** Joins a holding's instrument (as `i`) to an `ins:<id>` series column by its key, so pages needn't read every instrument. */
const instrumentJoin = (seriesColumn: string) =>
  `LEFT JOIN instruments i ON i.id = CASE WHEN substr(${seriesColumn}, 1, 4) = 'ins:' THEN CAST(substr(${seriesColumn}, 5) AS INTEGER) END`;

const rowsOf = <T>(result: D1Result<unknown> | undefined) => (result?.results ?? []) as T[];

const SIGNAL_FIELDS: readonly (readonly [column: string, alias?: string])[] = [
  ["series"], ["as_of", "asOf"], ["close"], ["sma50"], ["sma200"], ["ema200"], ["dist_ema200", "distEma200"], ["rsi14"],
  ["high_52w", "high52w"], ["low_52w", "low52w"], ["from_high", "fromHigh"], ["ret_1m", "ret1m"], ["ret_3m", "ret3m"],
  ["ret_6m", "ret6m"], ["ret_1y", "ret1y"], ["trend"], ["rsi_zone", "rsiZone"], ["drawdown_zone", "drawdownZone"], ["cross"],
];
const signalColumns = (table: string) => SIGNAL_FIELDS.map(([column, alias]) => `${table}.${column}${alias ? ` AS ${alias}` : ""}`).join(", ");
const SIGNAL_COLUMNS = signalColumns("signals_daily");

type NamedSignal = Omit<SignalRow, "label"> & { name: string | null };
const labelled = ({ name, ...row }: NamedSignal): SignalRow => ({ ...row, label: seriesLabel(row.series, name) });

/**
 * Newest signal row of each series starting with `prefix`, with a holding's name. A skip scan: one index seek per
 * series on signals_daily_series (series, as_of), not a read of every day of every series.
 */
function latestSignalsQuery(db: D1Database, prefix: string): D1PreparedStatement {
  return db
    .prepare(
      `WITH RECURSIVE k(series) AS (
         SELECT MIN(series) FROM signals_daily WHERE series >= ?1 AND series < ?2
         UNION ALL SELECT (SELECT MIN(series) FROM signals_daily WHERE series > k.series AND series < ?2) FROM k WHERE k.series IS NOT NULL)
       SELECT ${signalColumns("d")}, COALESCE(i.name, i.symbol) AS name
       FROM k JOIN signals_daily d ON d.series = k.series AND d.as_of = (SELECT MAX(as_of) FROM signals_daily WHERE series = k.series)
       ${instrumentJoin("d.series")}`,
    )
    .bind(prefix, prefixEnd(prefix));
}

/** Each market reading's newest value: one seek per metric on market_daily_metric (metric, as_of). */
function latestReadingsQuery(db: D1Database): D1PreparedStatement {
  return db.prepare(
    `WITH RECURSIVE k(metric) AS (
       SELECT MIN(metric) FROM market_daily
       UNION ALL SELECT (SELECT MIN(metric) FROM market_daily WHERE metric > k.metric) FROM k WHERE k.metric IS NOT NULL)
     SELECT m.metric, m.value, m.as_of AS asOf
     FROM k JOIN market_daily m ON m.metric = k.metric AND m.as_of = (SELECT MAX(as_of) FROM market_daily WHERE metric = k.metric)`,
  );
}

const toReadings = (rows: { metric: string; value: number; asOf: string }[]): Record<string, Reading> =>
  Object.fromEntries(rows.map((r) => [r.metric, { value: r.value, asOf: r.asOf }]));

export async function latestReadings(db: D1Database): Promise<Record<string, Reading>> {
  const { results } = await latestReadingsQuery(db).all<{ metric: string; value: number; asOf: string }>();
  return toReadings(results);
}

/** Signal events since `since`, newest first, with a holding's name. */
const eventsQuery = (db: D1Database, since: string, limit: number) =>
  db
    .prepare(
      `SELECT e.as_of AS asOf, e.series, e.kind, e.from_zone AS fromZone, e.to_zone AS toZone, e.close, COALESCE(i.name, i.symbol) AS name
       FROM signal_events e ${instrumentJoin("e.series")}
       WHERE e.as_of >= ? ORDER BY e.as_of DESC, e.id DESC LIMIT ?`,
    )
    .bind(since, limit);

type NamedEvent = Omit<SignalEvent, "label"> & { name: string | null };
const labelledEvent = ({ name, ...e }: NamedEvent): SignalEvent => ({ ...e, label: seriesLabel(e.series, name) });

/** Days of foreign and mutual fund flows summed at most. */
const FLOW_DAYS = 20;
/** Rows read per flow: enough for 20 days both sources reported, as SEBI runs a few days behind NSDL. */
const FLOW_ROWS = FLOW_DAYS + 10;
const MARKET_EVENTS = 40;

export async function marketOverview(db: D1Database, today: string, eventDays = 30): Promise<MarketOverview> {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - eventDays * 86_400_000).toISOString().slice(0, 10);
  const flows = (metric: string) => db.prepare("SELECT as_of AS asOf, value FROM market_daily WHERE metric = ? ORDER BY as_of DESC LIMIT ?").bind(metric, FLOW_ROWS);
  const [nse, yahoo, readings, fpi, mf, events, news] = await db.batch([
    latestSignalsQuery(db, "nse:"),
    latestSignalsQuery(db, "yahoo:"),
    latestReadingsQuery(db),
    flows("fpi_equity_cr"),
    flows("mf_equity_cr"),
    eventsQuery(db, since, MARKET_EVENTS),
    db.prepare(`SELECT ${NEWS_COLUMNS} FROM news_items WHERE subject = 'market' ORDER BY published_at DESC LIMIT ?`).bind(NEWS_READ_PER_SUBJECT),
  ]);
  const order = (s: string) => {
    const i = INDEX_ORDER.indexOf(s);
    return i < 0 ? INDEX_ORDER.length : i;
  };
  const sum = (rows: { value: number }[], n: number) => (rows.length >= n ? rows.slice(0, n).reduce((s, r) => s + r.value, 0) : null);
  const fpiRows = rowsOf<{ asOf: string; value: number }>(fpi);
  const mfRows = rowsOf<{ asOf: string; value: number }>(mf);
  const mfOn = new Map(mfRows.map((r) => [r.asOf, r.value]));
  const both = fpiRows.filter((r) => mfOn.has(r.asOf));
  const paired = (n: number) => (both.length >= n ? { fpi: sum(both, n) as number, mf: sum(both.map((r) => ({ value: mfOn.get(r.asOf) as number })), n) as number } : null);
  return {
    indices: [...rowsOf<NamedSignal>(nse), ...rowsOf<NamedSignal>(yahoo)]
      .filter((s) => s.series !== VIX_SERIES)
      .map(labelled)
      .sort((a, b) => order(a.series) - order(b.series)),
    readings: toReadings(rowsOf(readings)),
    fpi5d: sum(fpiRows, 5),
    fpi20d: sum(fpiRows, 20),
    mf5d: sum(mfRows, 5),
    mf20d: sum(mfRows, 20),
    paired5d: paired(5),
    paired20d: paired(20),
    events: rowsOf<NamedEvent>(events).map(labelledEvent),
    news: stories(rowsOf<StoredNews>(news), null, MARKET_NEWS_SHOWN),
  };
}

export const holdingSignalsStatement = (db: D1Database) => latestSignalsQuery(db, "ins:");
export const signalsById = (rows: readonly unknown[]): Map<number, SignalRow> => new Map((rows as NamedSignal[]).map((r) => [Number(r.series.slice(4)), labelled(r)]));
/** Latest signals for every holding that has a series, by instrument id. */
export const holdingSignals = async (db: D1Database): Promise<Map<number, SignalRow>> => signalsById((await holdingSignalsStatement(db).all()).results);

/** The past year's change of the index each kind of share is held against: the Nifty 50 at home, the S&P 500 for US ones. */
export const indexYearStatement = (db: D1Database) =>
  db.prepare(
    `SELECT (SELECT ret_1y FROM signals_daily WHERE series = 'nse:Nifty 50' ORDER BY as_of DESC LIMIT 1) AS india,
            (SELECT ret_1y FROM signals_daily WHERE series = 'yahoo:^GSPC' ORDER BY as_of DESC LIMIT 1) AS us`,
  );
export const indexYear = (row: unknown) => (row as { india: number | null; us: number | null } | undefined) ?? { india: null, us: null };

/** Headlines on holdings since a day that may change the case for one, newest first: the model's score, or rules for one it hasn't read. */
export const recentNewsStatement = (db: D1Database, since: string) =>
  db.prepare(`SELECT ${NEWS_COLUMNS} FROM news_items WHERE subject >= 'ins:' AND subject < 'ins;' AND published_at >= ? AND (matters IS NULL OR matters >= ? OR (matters >= ? AND tone <= ?)) ORDER BY published_at DESC LIMIT 300`).bind(since, TELLING_FROM, MATTERS_FROM, BAD_TO);
export const scoredNews = (rows: readonly unknown[]) => (rows as StoredNews[]).map((n) => ({ ...n, matters: n.matters ?? ruleMatters(n) }));

export async function holdingSignal(db: D1Database, instrumentId: number): Promise<SignalRow | null> {
  const row = await db
    .prepare(`SELECT ${SIGNAL_COLUMNS} FROM signals_daily WHERE series = ? ORDER BY as_of DESC LIMIT 1`)
    .bind(`ins:${instrumentId}`)
    .first<Omit<SignalRow, "label">>();
  return row ? { ...row, label: "" } : null;
}

export interface AnalystView {
  consensus: string | null;
  analysts: number;
  buyShare: number | null;
  holdShare: number | null;
  sellShare: number | null;
  targetUpside: number | null;
  asOf: string;
}

/** INDmoney's analyst consensus for one held stock, if it has one. */
export function analystView(db: D1Database, instrumentId: number): Promise<AnalystView | null> {
  return db
    .prepare(
      `SELECT consensus, analysts, buy_share AS buyShare, hold_share AS holdShare, sell_share AS sellShare, target_upside AS targetUpside, as_of AS asOf
       FROM analyst_views WHERE instrument_id = ?`,
    )
    .bind(instrumentId)
    .first<AnalystView>();
}

/** A holding's page lists every story that matters, however busy the share, and fills up to this many with the rest. */
const HOLDING_STORIES = 40;
/** The last NEWS_DAYS of one holding: the same window and the same stories `weekTones` counts. */
export async function newsFor(db: D1Database, subject: string, today: string): Promise<NewsItem[]> {
  // The holding's own name is left out when comparing headlines, so "Acme falls" and "Acme rises" stay apart.
  const id = /^ins:(\d+)$/.exec(subject)?.[1];
  const [news, named] = await db.batch<StoredNews | { name: string | null }>([
    db.prepare(`SELECT ${NEWS_COLUMNS} FROM news_items WHERE subject = ? AND published_at >= ? ORDER BY published_at DESC`).bind(subject, addDays(today, -NEWS_DAYS)),
    db.prepare("SELECT COALESCE(name, symbol) AS name FROM instruments WHERE id = ?").bind(id === undefined ? null : Number(id)),
  ]);
  const name = (named?.results[0] as { name: string | null } | undefined)?.name ?? null;
  const all = stories((news?.results ?? []) as StoredNews[], name, Infinity);
  return all.slice(0, Math.max(HOLDING_STORIES, all.filter((n) => n.matters >= MATTERS_FROM).length));
}

/** Market headlines shown on Markets. */
const MARKET_NEWS_SHOWN = 12;
/** Each holding's newest stories get at most this many rows of the combined list, so one busy name can't fill it. */
export const NEWS_PER_HOLDING = 3;

/** Holdings' stories and filings, newest first, with the holding's name; what matters first, and one mere opinion per holding at most. */
export async function holdingsNews(db: D1Database, limit = 30): Promise<(NewsItem & { label: string })[]> {
  const prefix = "ins:";
  const { results } = await db
    .prepare(
      `SELECT subject, kind, title, url, publisher, publishedAt, matters, tone, name FROM (
         SELECT n.subject, n.kind, n.title, n.url, n.publisher, n.published_at AS publishedAt, n.matters, n.tone, COALESCE(i.name, i.symbol) AS name,
                ROW_NUMBER() OVER (PARTITION BY n.subject ORDER BY n.published_at DESC) AS rn
         FROM news_items n ${instrumentJoin("n.subject")} WHERE n.subject >= ? AND n.subject < ?)
       WHERE rn <= ? ORDER BY subject, publishedAt DESC`,
    )
    .bind(prefix, prefixEnd(prefix), NEWS_READ_PER_SUBJECT)
    .all<StoredNews & { name: string | null }>();
  const bySubject = new Map<string, { label: string; items: StoredNews[] }>();
  for (const { name, ...item } of results) {
    const entry = bySubject.get(item.subject) ?? { label: seriesLabel(item.subject, name), items: [] };
    entry.items.push(item);
    bySubject.set(item.subject, entry);
  }
  return [...bySubject.values()]
    .flatMap(({ label, items }) => stories(items, label, NEWS_PER_HOLDING, 1).map((n) => ({ ...n, label })))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, limit);
}

/** This week's stories that matter on each holding, counted by what they mean for it: the same stories its own page lists. */
export async function weekTones(db: D1Database, today: string): Promise<{ instrumentId: number; label: string; tone: NewsTone }[]> {
  const prefix = "ins:";
  const { results } = await db
    .prepare(
      `SELECT n.subject, n.kind, n.title, n.url, n.publisher, n.published_at AS publishedAt, n.matters, n.tone, COALESCE(i.name, i.symbol) AS name
       FROM news_items n ${instrumentJoin("n.subject")}
       WHERE n.subject >= ? AND n.subject < ? AND n.published_at >= ? AND (n.matters IS NULL OR n.matters >= ?) ORDER BY n.subject, n.published_at DESC`,
    )
    .bind(prefix, prefixEnd(prefix), addDays(today, -NEWS_DAYS), MATTERS_FROM)
    .all<StoredNews & { name: string | null }>();
  const bySubject = new Map<string, { name: string | null; items: StoredNews[] }>();
  for (const { name, ...item } of results) {
    const entry = bySubject.get(item.subject) ?? { name, items: [] };
    entry.items.push(item);
    bySubject.set(item.subject, entry);
  }
  return [...bySubject].flatMap(([subject, { name, items }]) => {
    const tone = newsTone(stories(items, name, Infinity), today);
    return tone.good + tone.bad + tone.neither + tone.unread > 0 ? [{ instrumentId: Number(subject.slice(prefix.length)), label: seriesLabel(subject, name), tone }] : [];
  });
}

export interface DayValue {
  date: string;
  value: number;
}
export interface MoodHistory {
  india: DayValue[];
  us: DayValue[];
  /** Every mood index reading kept, oldest first: each night's, and the older ones its source names. */
  mmi: DayValue[];
}
const MOOD_DAYS = 365;
/** The oldest reading its source names is a year and a few days back. */
const MMI_DAYS = 400;
/** Both VIXes' daily closes over the past year, and the mood index as far as it is known. */
export async function moodHistory(db: D1Database, today: string): Promise<MoodHistory> {
  const closes = (series: string) => db.prepare("SELECT as_of AS date, close AS value FROM series_daily WHERE series = ? AND as_of >= ? ORDER BY as_of").bind(series, addDays(today, -MOOD_DAYS));
  const [india, us, mmi] = await db.batch<DayValue>([
    closes(VIX_SERIES),
    closes(US_VIX_SERIES),
    db.prepare("SELECT as_of AS date, value FROM market_daily WHERE metric = 'mmi' AND as_of >= ? ORDER BY as_of").bind(addDays(today, -MMI_DAYS)),
  ]);
  return { india: rowsOf(india), us: rowsOf(us), mmi: rowsOf(mmi) };
}

export interface FundCard {
  instrumentId: number;
  name: string;
  category: string | null;
  asOf: string;
  plan: "direct" | "regular" | null;
  expenseRatio: number | null;
  benchmark: string | null;
  return1y: number | null;
  return3y: number | null;
  return5y: number | null;
  benchmark1y: number | null;
  benchmark3y: number | null;
  benchmark5y: number | null;
  rolling3yMedian: number | null;
  rolling3yBeatShare: number | null;
  rollingWindows: number | null;
  volatility3y: number | null;
  sharpe3y: number | null;
  sortino3y: number | null;
  beta3y: number | null;
  upCapture3y: number | null;
  downCapture3y: number | null;
  maxDrawdown3y: number | null;
  riskFree3y: number | null;
  historyFrom: string | null;
  benchmarkSharpe3y: number | null;
  benchmarkVolatility3y: number | null;
  benchmarkMaxDrawdown3y: number | null;
  /** From INDmoney (fund_facts): the official total-return index and the fund's category, null when INDmoney has no match. */
  benchmarkTri1y: number | null;
  benchmarkTri3y: number | null;
  benchmarkTri5y: number | null;
  benchmarkTriName: string | null;
  categoryRank3y: number | null;
  categoryCount3y: number | null;
  categoryReturn3y: number | null;
}

/** The latest scorecard row for each fund held now. */
export async function fundScorecard(db: D1Database): Promise<FundCard[]> {
  const { results } = await db
    .prepare(
      `SELECT f.instrument_id AS instrumentId, COALESCE(i.name, i.symbol) AS name, i.sebi_category AS category, f.as_of AS asOf, f.plan,
              ff.expense_ratio AS expenseRatio, f.benchmark, f.return_1y AS return1y, f.return_3y AS return3y, f.return_5y AS return5y,
              f.benchmark_1y AS benchmark1y, f.benchmark_3y AS benchmark3y, f.benchmark_5y AS benchmark5y, f.rolling_3y_median AS rolling3yMedian,
              f.rolling_3y_beat_share AS rolling3yBeatShare, f.rolling_windows AS rollingWindows, f.volatility_3y AS volatility3y,
              f.sharpe_3y AS sharpe3y, f.sortino_3y AS sortino3y, f.beta_3y AS beta3y, f.up_capture_3y AS upCapture3y,
              f.down_capture_3y AS downCapture3y, f.max_drawdown_3y AS maxDrawdown3y, f.risk_free_3y AS riskFree3y, f.history_from AS historyFrom,
              f.benchmark_sharpe_3y AS benchmarkSharpe3y, f.benchmark_volatility_3y AS benchmarkVolatility3y, f.benchmark_max_drawdown_3y AS benchmarkMaxDrawdown3y,
              ff.benchmark_tri_1y AS benchmarkTri1y, ff.benchmark_tri_3y AS benchmarkTri3y, ff.benchmark_tri_5y AS benchmarkTri5y,
              ff.benchmark_name AS benchmarkTriName, ff.category_rank_3y AS categoryRank3y, ff.category_count_3y AS categoryCount3y,
              ff.category_return_3y AS categoryReturn3y
       FROM fund_stats f JOIN instruments i ON i.id = f.instrument_id LEFT JOIN fund_facts ff ON ff.instrument_id = f.instrument_id
       WHERE f.as_of = (SELECT MAX(as_of) FROM fund_stats WHERE instrument_id = f.instrument_id)
         AND f.instrument_id IN (SELECT instrument_id FROM lots WHERE quantity_open > 0)
       ORDER BY name`,
    )
    .all<FundCard>();
  return results;
}

export { VALUATION_INDICES };

export interface FundOverlap {
  /** Disclosure month the holdings are for ("2026-11"), or null before the first read. */
  month: string | null;
  funds: number;
  pairs: Pair[];
  look: LookThrough;
}

export interface OverlapData {
  portfolios: { id: number; month: string }[];
  holdings: { id: number; isin: string; name: string; asset: string; weight: number }[];
  stocks: { id: number; isin: string | null; name: string; currency: string }[];
}

const HELD = "SELECT instrument_id FROM lots WHERE quantity_open > 0";

/** What overlap needs besides today's holdings, for held instruments only, in one round trip. */
export async function overlapData(db: D1Database): Promise<OverlapData> {
  const [portfolios, holdings, stocks] = await db.batch([
    db.prepare(`SELECT instrument_id AS id, month FROM fund_portfolios WHERE instrument_id IN (${HELD})`),
    db.prepare(`SELECT instrument_id AS id, isin, name, asset, weight FROM fund_holdings WHERE instrument_id IN (${HELD})`),
    // Shares held through INDmoney are fixed holdings without an ISIN; the instrument's currency says where it is listed.
    db.prepare(
      `SELECT id, isin, COALESCE(name, symbol) AS name, currency FROM instruments
       WHERE kind = 'stock' AND (id IN (${HELD}) OR id IN (SELECT instrument_id FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active'))`,
    ),
  ]);
  return { portfolios: rowsOf(portfolios), holdings: rowsOf(holdings), stocks: rowsOf(stocks) };
}

/** Overlap between held funds and the biggest stocks across funds, ETFs and Indian shares, by today's values. */
export function fundOverlap(data: OverlapData, held: readonly HoldingRow[]): FundOverlap {
  const value = new Map<number, number>();
  const label = new Map<number, string>();
  const row = new Map<number, HoldingRow>();
  for (const h of held) {
    value.set(h.instrumentId, (value.get(h.instrumentId) ?? 0) + h.valueInrPaise / 100);
    label.set(h.instrumentId, newsName(h.name ?? h.symbol));
    row.set(h.instrumentId, h);
  }
  const byFund = new Map<number, OverlapData["holdings"]>();
  for (const r of data.holdings) {
    const list = byFund.get(r.id);
    if (list) list.push(r);
    else byFund.set(r.id, [r]);
  }
  // Every fund and share held counts in the whole, with holdings data or not, so a fund without data can't make the
  // stocks known through the others look bigger. A share without an ISIN (US, from INDmoney) is its own stock.
  const ids = [...value].filter(([, v]) => v > 0).map(([id]) => id);
  const funds: HeldFund[] = ids
    .filter((id) => ["mf", "etf"].includes(row.get(id)!.kind))
    .map((id) => ({ id, name: label.get(id) ?? String(id), value: value.get(id)!, holdings: byFund.get(id) ?? [] }));
  const listed = new Map(data.stocks.map((s) => [s.id, s]));
  const shares = ids.filter((id) => row.get(id)!.kind === "stock");
  const direct = shares.map((id) => ({ isin: listed.get(id)?.isin ?? `ins:${id}`, name: listed.get(id)?.name ?? label.get(id) ?? String(id), value: value.get(id)! }));
  const look = lookThrough(funds, direct);
  // lookThrough counts funds' foreign holdings as abroad; shares listed abroad are too.
  const abroadShares = shares.filter((id) => (listed.get(id)?.currency ?? row.get(id)!.currency) !== "INR").reduce((sum, id) => sum + value.get(id)!, 0);
  const month = data.portfolios.map((p) => p.month).sort().at(-1) ?? null;
  return { month, funds: funds.length, pairs: pairOverlaps(funds), look: { ...look, abroadShare: look.total > 0 ? look.abroadShare + abroadShares / look.total : 0 } };
}

/**
 * Closes of several series on evenly spaced days from `from` to `to`, oldest first; a series without one by a day skips it.
 * One index seek per series and day. The stored closes are split-adjusted, so a split never reads as a fall.
 */
export const closesStatement = (db: D1Database, series: readonly string[], from: string, to: string, points: number) => {
  const step = Math.max(1, daysBetween(from, to) / (points - 1));
  const days = [...new Set(Array.from({ length: points }, (_, i) => addDays(from, Math.round(i * step))).filter((d) => d < to).concat(to))];
  return db
    .prepare(
      `SELECT s.value AS series, d.value AS date, (SELECT close FROM series_daily WHERE series = s.value AND as_of <= d.value ORDER BY as_of DESC LIMIT 1) AS close
       FROM json_each(?) s CROSS JOIN json_each(?) d`,
    )
    .bind(JSON.stringify(series), JSON.stringify(days));
};
export function closesOf(rows: readonly unknown[]): Map<string, { date: string; value: number }[]> {
  const out = new Map<string, { date: string; value: number }[]>();
  for (const r of rows as { series: string; date: string; close: number | null }[]) {
    if (r.close !== null) out.set(r.series, [...(out.get(r.series) ?? []), { date: r.date, value: r.close }]);
  }
  return out;
}

export interface FlowMonth {
  month: string;
  /** Net buying of Indian shares, ₹ crore; null when nothing was reported. */
  fpi: number | null;
  mf: number | null;
}
/** Foreign investors' and mutual funds' net buying by month, newest first. */
export async function flowMonths(db: D1Database, count = 13): Promise<FlowMonth[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(as_of, 1, 7) AS month, SUM(CASE WHEN metric = 'fpi_equity_cr' THEN value END) AS fpi, SUM(CASE WHEN metric = 'mf_equity_cr' THEN value END) AS mf
       FROM market_daily WHERE metric IN ('fpi_equity_cr', 'mf_equity_cr') GROUP BY 1 ORDER BY 1 DESC LIMIT ?`,
    )
    .bind(count)
    .all<FlowMonth>();
  return results;
}
