import { FRSB_SPREAD } from "../analysis/fixedincome";
import { fundStats } from "../analysis/fundstats";
import { computeSignal, zoneChanges, type Point, type Zones } from "../analysis/indicators";
import type { StepOutcome } from "../collector/steps";
import { adjustUnitChanges } from "../lab/series";
import { addDays, addMonths } from "../lib/dates";
import { BROWSER_USER_AGENT, fetchJson, parseMfapiHistory, parseYahooEvents, parseYahooHistory, SOURCE_URLS, type Fetcher, type PricePoint } from "../prices/sources";
import { insertRows, insertStatements } from "../valuation/backfill";
import { eventStatements } from "../valuation/events";
import {
  callNse,
  companyKey,
  fetchMarketText,
  MARKET_URLS,
  parseIndexHistory,
  parseIndexSnapshot,
  parseMarketMood,
  parseMmi,
  parseMmiPast,
  parseNsiRates,
  parseNsdlFpi,
  parseParticipantOi,
  parseRbiRates,
  parseRss,
  parseSebiMfDaily,
  parseValuation,
  type IndexDay,
  type FeedItem,
  type NewsEdition,
  FUND_DATA,
  lookupInJsonMap,
  parseFundDataMonth,
  parseFundPortfolio,
} from "./sources";

// The collector's "markets" part (fetch index, holding and fund series; market readings) and "research" part
// (signals, fund scorecard, news). Free-plan budget per part: 50 outside calls and 50 D1 queries shared by its
// back-to-back steps, so each step makes one fetch and one batched write, and lists are read once up front.

/** NSE indices on the Markets page; India VIX is a level, so it gets no trend signals. */
export const NSE_INDICES = ["Nifty 50", "Nifty Next 50", "Nifty 500", "Nifty Midcap 150", "Nifty Smallcap 250", "Nifty Bank", "India VIX"] as const;
export const VIX_SERIES = "nse:India VIX";
/** US indices for the US holdings, from Yahoo. */
export const US_INDICES: readonly { ticker: string; label: string }[] = [
  { ticker: "^GSPC", label: "S&P 500" },
  { ticker: "^NDX", label: "Nasdaq 100" },
];
/** US VIX: a level, stored as a series for its 1-year percentile; no trend signals. */
export const US_VIX = { ticker: "^VIX", label: "US VIX" } as const;
export const US_VIX_SERIES = `yahoo:${US_VIX.ticker}`;
/** CNN's momentum measure for the US market: the S&P 500 against its average over this many trading days. */
const US_MOMENTUM_DAYS = 125;
const TRADING_DAYS_1Y = 252;
/** NSI's site takes about 26 seconds to answer (from a Worker and from a laptop). */
const NSI_TIMEOUT_MS = 60_000;

/** First day of the calendar quarter a date is in; small savings rates are set per quarter. */
export const quarterStart = (date: string) => `${date.slice(0, 4)}-${String(Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
/** Indices whose P/E and P/B NSE publishes, read with where they sit in their own recent range. */
export const VALUATION_INDICES = ["Nifty 50", "Nifty 500", "Nifty Midcap 150", "Nifty Smallcap 250"] as const;

/**
 * Benchmarks for the fund scorecard: index funds' direct plans on mfapi, which carry dividends like the index's
 * total-return series, less the index fund's small costs. Two per index, so an index fund we hold is compared
 * with another fund on the same index rather than itself.
 */
export const BENCHMARK_FUNDS: Record<string, readonly string[]> = {
  "Nifty 50": ["120716", "118482"], // UTI, Bandhan Nifty 50 Index Fund
  "Nifty 100": ["147666", "149868"], // Axis, HDFC Nifty 100 Index Fund
  "Nifty 500": ["147625", "152908"], // Motilal Oswal, SBI Nifty 500 Index Fund
  "Nifty Midcap 150": ["147622", "148726"], // Motilal Oswal, Nippon India Nifty Midcap 150 Index Fund
  "Nifty Smallcap 250": ["147623", "148519"], // Motilal Oswal, Nippon India Nifty Smallcap 250 Index Fund
};
/** Index funds whose price stands in for "the same money in the index": costs and dividends included, in rupees. */
export const INDEX_FUNDS: Record<string, string> = {
  "Nifty 50": "120716", // UTI Nifty 50 Index Fund, direct growth
  "S&P 500": "148381", // Motilal Oswal S&P 500 Index Fund, direct growth (since 2020)
  // ICICI Prudential Nasdaq 100 Index Fund, direct growth (since October 2021). Motilal's older fund of fund (145552) holds
  // an exchange fund at its market price and ran up to 20% over the index, so it can't stand in (checked 2026-12-21).
  "Nasdaq 100": "149219",
  Gold: "119788", // SBI Gold Fund, direct growth
};
/** A liquid fund's return stands in for the risk-free (T-bill) rate in Sharpe and Sortino. */
// SBI Liquid Fund, direct growth. (Mirae Asset Liquid's old code 118857 stopped publishing NAVs in 2013.)
export const RISK_FREE_FUND = "119800";
/** Yahoo's suffix for listings INDmoney writes as EXCH~SYMBOL. */
const YAHOO_EXCHANGE_SUFFIX: Record<string, string> = { LSE: ".L" };

/** A series this long is enough for a 200-day EMA; shorter ones get two years fetched. */
const ENOUGH_HISTORY_ROWS = 400;
/**
 * A month-old stored close this far from Yahoo's for the same day means Yahoo re-based the series (a split or
 * bonus: 5:4 and up). A smaller gap is a data slip, not worth rewriting the whole history over.
 */
const SPLIT_RESCALE_MIN = 0.15;
/** Rows read for indicators: about two years of trading days. */
const INDICATOR_ROWS = 520;
/** Fund history kept: 5-year returns plus rolling 3-year windows over the 5 years before. */
const FUND_HISTORY_YEARS = 8;
const NSE_CHUNK_MONTHS = 12;
const NSE_CHUNKS_PER_INDEX = 2;
/** NSE history chunks fetched per run; a longer backfill continues the next night. */
export const NSE_BACKFILL_CHUNKS_PER_RUN = 8;
const SERIES_ROWS_PER_INSERT = 14;
/** Seven columns a row: 14 rows stay under D1's 100 bound parameters. */
const FUND_HOLDING_ROWS_PER_INSERT = 14;
export const SIGNAL_SERIES_PER_STEP = 5;
const NEWS_PER_SUBJECT = 8;
const NEWS_MAX_AGE_DAYS = 14;
const NEWS_KEEP_DAYS = 60;
const MARKET_NEWS_ITEMS = 15;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export const seriesKey = {
  nse: (name: string) => `nse:${name}`,
  yahoo: (ticker: string) => `yahoo:${ticker}`,
  instrument: (id: number) => `ins:${id}`,
  mfapi: (code: string) => `mf:${code}`,
};

/** Benchmark index for a fund, from its name (index funds) or SEBI category; null for non-equity funds. */
export function benchmarkFor(category: string | null, name: string): string | null {
  const n = name.toLowerCase();
  // The plain index only: "Nifty 500 Momentum 50" or "Nifty 50 Equal Weight" track another index, so no parent is given.
  const on = (index: string) => new RegExp(`${index}(?:\\s+(?:index|etf|fund|plan)\\b|\\s*(?:-|$))`).test(n);
  const strategy = /(midcap 150|smallcap 250|nifty 500|nifty 100|nifty 50)\s+(?!index|etf|fund|plan)[a-z]/.test(n);
  if (on("midcap 150")) return "Nifty Midcap 150";
  if (on("smallcap 250")) return "Nifty Smallcap 250";
  if (on("nifty 500")) return "Nifty 500";
  if (on("nifty 100")) return "Nifty 100";
  if (on("nifty 50")) return "Nifty 50";
  if (strategy) return null;
  const c = (category ?? "").toLowerCase();
  if (!c.startsWith("equity")) return null;
  if (/large cap fund/.test(c) && !/mid/.test(c)) return "Nifty 100";
  if (/mid cap fund/.test(c) && !/large/.test(c)) return "Nifty Midcap 150";
  if (/small cap fund/.test(c)) return "Nifty Smallcap 250";
  return "Nifty 500";
}

/** Yahoo symbol for a holding: its ticker, or a foreign listing's own symbol. */
export function yahooSymbol(i: { ticker: string | null; symbol: string; currency: string; kind: string }): string | null {
  if (i.ticker) return i.ticker;
  if (i.currency === "INR" || (i.kind !== "stock" && i.kind !== "etf")) return null;
  const listed = /^([A-Z]+)~([A-Z0-9.]+)$/.exec(i.symbol);
  if (listed) {
    const suffix = YAHOO_EXCHANGE_SUFFIX[listed[1] as string];
    return suffix ? `${listed[2]}${suffix}` : null;
  }
  return /^[A-Z][A-Z.-]{0,9}$/.test(i.symbol) ? i.symbol : null;
}

export interface HeldInstrument {
  id: number;
  kind: string;
  symbol: string;
  name: string | null;
  currency: string;
  ticker: string | null;
  amfiCode: string | null;
  isin: string | null;
  category: string | null;
}

export async function heldInstruments(db: D1Database): Promise<HeldInstrument[]> {
  const { results } = await db
    .prepare(
      `SELECT id, kind, symbol, name, currency, ticker, amfi_code AS amfiCode, isin, sebi_category AS category FROM instruments
       WHERE id IN (SELECT instrument_id FROM lots WHERE quantity_open > 0)
          OR id IN (SELECT instrument_id FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active')
       ORDER BY id`,
    )
    .all<HeldInstrument>();
  return results;
}

export interface SeriesTarget {
  series: string;
  source: "yahoo" | "mfapi";
  key: string;
  /** Rows already stored, so the fetch asks for two years only when it must. */
  stored: number;
  instrumentId?: number;
}

export interface MarketPlan {
  yahoo: SeriesTarget[];
  funds: SeriesTarget[];
  /** NSE indices without enough history, oldest needs first. */
  nseBackfill: string[];
}

/** What the markets part fetches tonight: two queries, whatever the number of holdings. */
export async function planMarkets(db: D1Database): Promise<MarketPlan> {
  const [held, counts] = await Promise.all([
    heldInstruments(db),
    db.prepare("SELECT series, COUNT(*) AS n FROM series_daily GROUP BY series").all<{ series: string; n: number }>(),
  ]);
  const stored = new Map(counts.results.map((r) => [r.series, r.n]));
  const count = (series: string) => stored.get(series) ?? 0;
  const yahoo: SeriesTarget[] = [...US_INDICES, US_VIX].map((u) => ({ series: seriesKey.yahoo(u.ticker), source: "yahoo", key: u.ticker, stored: count(seriesKey.yahoo(u.ticker)) }));
  const funds: SeriesTarget[] = [];
  const fundCodes = new Set<string>();
  for (const i of held) {
    const series = seriesKey.instrument(i.id);
    if (i.kind === "mf" && i.amfiCode) {
      funds.push({ series, source: "mfapi", key: i.amfiCode, stored: count(series), instrumentId: i.id });
      fundCodes.add(i.amfiCode);
      continue;
    }
    const symbol = yahooSymbol(i);
    if (symbol) yahoo.push({ series, source: "yahoo", key: symbol, stored: count(series), instrumentId: i.id });
  }
  const benchmarkCodes = new Set<string>();
  for (const i of held) {
    if (i.kind !== "mf" || !i.amfiCode) continue;
    const index = benchmarkFor(i.category, i.name ?? i.symbol);
    const code = index ? BENCHMARK_FUNDS[index]?.find((c) => c !== i.amfiCode) : undefined;
    if (code) benchmarkCodes.add(code);
  }
  if (benchmarkCodes.size > 0) benchmarkCodes.add(RISK_FREE_FUND);
  for (const code of Object.values(INDEX_FUNDS)) benchmarkCodes.add(code);
  for (const code of benchmarkCodes) funds.push({ series: seriesKey.mfapi(code), source: "mfapi", key: code, stored: count(seriesKey.mfapi(code)) });
  const nseBackfill = NSE_INDICES.filter((name) => count(seriesKey.nse(name)) < ENOUGH_HISTORY_ROWS);
  return { yahoo, funds, nseBackfill };
}

type SeriesRow = [series: string, asOf: string, close: number, pe: number | null, pb: number | null, divYield: number | null, source: string];

function upsertSeries(db: D1Database, rows: SeriesRow[], extra: D1PreparedStatement[] = []): Promise<void> {
  return insertRows(
    db,
    "INSERT INTO series_daily (series, as_of, close, pe, pb, div_yield, source) VALUES ",
    "(?, ?, ?, ?, ?, ?, ?)",
    rows,
    SERIES_ROWS_PER_INSERT,
    extra,
    " ON CONFLICT (series, as_of) DO UPDATE SET close = excluded.close, pe = COALESCE(excluded.pe, pe), pb = COALESCE(excluded.pb, pb), div_yield = COALESCE(excluded.div_yield, div_yield)",
  );
}

const nseRows = (days: IndexDay[]): SeriesRow[] => days.map((d) => [seriesKey.nse(d.name), d.date, d.close, d.pe, d.pb, d.divYield, "nse"]);
const tracked = new Set<string>(NSE_INDICES);

/** Last trading day's close and valuation for every tracked NSE index: one call. */
export async function updateNseIndices(db: D1Database, fetcher: Fetcher): Promise<StepOutcome> {
  try {
    const days = parseIndexSnapshot(await callNse(fetcher, "get_index_snapshot", { date: "today", filter: "" })).filter((d) => tracked.has(d.name));
    await upsertSeries(db, nseRows(days));
    const missing = NSE_INDICES.length - days.length;
    return { source: "nse", ok: missing === 0, rows: days.length, ...(missing > 0 && { detail: `${missing} index(es) missing from NSE's snapshot` }) };
  } catch (error) {
    return { source: "nse", ok: false, rows: 0, detail: errorText(error) };
  }
}

/** One 12-month chunk of an index's history; returns the end date of the next, older chunk. */
export async function backfillNseIndex(db: D1Database, fetcher: Fetcher, name: string, endDate: string): Promise<StepOutcome & { nextEndDate: string | null }> {
  try {
    const { days, nextEndDate } = parseIndexHistory(await callNse(fetcher, "get_index_history", { indexName: name, months: NSE_CHUNK_MONTHS, endDate }));
    await upsertSeries(db, nseRows(days.filter((d) => d.name.toLowerCase() === name.toLowerCase()).map((d) => ({ ...d, name }))));
    return { source: "nse", ok: true, rows: days.length, nextEndDate };
  } catch (error) {
    return { source: "nse", ok: false, rows: 0, detail: `${name}: ${errorText(error)}`, nextEndDate: null };
  }
}
export { NSE_CHUNKS_PER_INDEX };

/** A holding's or US index's daily closes from Yahoo: two years when the series is short, else the last month. */
export async function updateYahooSeries(db: D1Database, fetcher: Fetcher, target: SeriesTarget): Promise<StepOutcome> {
  try {
    const json = await fetchJson(fetcher, MARKET_URLS.yahooChartRange(target.key, target.stored >= ENOUGH_HISTORY_ROWS ? "1mo" : "2y"), { headers: { "User-Agent": BROWSER_USER_AGENT } });
    const points = parseYahooHistory(json);
    const meta = (json as { chart?: { result?: { meta?: { longName?: string; shortName?: string; currency?: string } }[] } }).chart?.result?.[0]?.meta;
    const name = meta?.longName ?? meta?.shortName;
    // A holding that came without a name gets the listing's own (exchange filings are matched on it).
    const naming = target.instrumentId && name ? [db.prepare("UPDATE instruments SET name = ? WHERE id = ? AND name IS NULL").bind(name, target.instrumentId)] : [];
    const events = target.instrumentId && meta?.currency ? eventStatements(db, target.instrumentId, parseYahooEvents(json), meta.currency, "yahoo") : [];
    // After a split Yahoo sends the month split-adjusted, but older stored closes are not: rescale them by the change at the
    // month's first day before it is overwritten, so the split doesn't read as a fall (or rise) in the signals.
    const first = points[0];
    const rescale =
      target.stored >= ENOUGH_HISTORY_ROWS && first
        ? [
            db
              .prepare(
                `UPDATE series_daily SET close = close * (?2 / (SELECT close FROM series_daily WHERE series = ?1 AND as_of = ?3))
                 WHERE series = ?1 AND as_of < ?3 AND ABS(?2 / (SELECT close FROM series_daily WHERE series = ?1 AND as_of = ?3) - 1) > ?4`,
              )
              .bind(target.series, first.value, first.date, SPLIT_RESCALE_MIN),
          ]
        : [];
    await upsertSeries(db, points.map((p) => [target.series, p.date, p.value, null, null, null, "yahoo"]), [...rescale, ...naming, ...events]);
    return { source: "yahoo", ok: true, rows: points.length };
  } catch (error) {
    return { source: "yahoo", ok: false, rows: 0, detail: `${target.key}: ${errorText(error)}` };
  }
}

/** A fund's (or benchmark's) NAV history from mfapi, the last FUND_HISTORY_YEARS of it. */
export async function updateFundSeries(db: D1Database, fetcher: Fetcher, target: SeriesTarget, asOf: string): Promise<StepOutcome> {
  try {
    // Once the history is stored, only the last month is asked for and rewritten (about 1 KB instead of 50 KB).
    const from = target.stored >= ENOUGH_HISTORY_ROWS ? addDays(asOf, -31) : addMonths(asOf, -12 * FUND_HISTORY_YEARS);
    const url = SOURCE_URLS.mfapiHistory(target.key, from, asOf);
    // mfapi now and then hangs on one request and answers the next at once.
    const body = await fetchJson(fetcher, url).catch(() => fetchJson(fetcher, url));
    const points: PricePoint[] = parseMfapiHistory(body).filter((p) => p.date >= from);
    await upsertSeries(db, points.map((p) => [target.series, p.date, p.value, null, null, null, "mfapi"]));
    return { source: "mfapi", ok: true, rows: points.length };
  } catch (error) {
    return { source: "mfapi", ok: false, rows: 0, detail: `${target.key}: ${errorText(error)}` };
  }
}

type Reading = [asOf: string, metric: string, value: number | null, source: string];

/**
 * Market-wide readings in one step and one write: NSE mood (VIX, breadth), index valuations, foreign
 * investors' net flow (NSDL), participants' index-futures positions (NSE) and the Market Mood Index.
 * Each source may fail alone; the rest are kept.
 */
export async function recordMarketReadings(db: D1Database, fetcher: Fetcher, lastTradingDay: string | null, today: string): Promise<StepOutcome[]> {
  const readings: Reading[] = [];
  const outcomes: StepOutcome[] = [];
  const attempt = async (source: string, run: () => Promise<number>) => {
    try {
      outcomes.push({ source, ok: true, rows: await run() });
    } catch (error) {
      outcomes.push({ source, ok: false, rows: 0, detail: errorText(error) });
    }
  };
  const add = (rows: Reading[]) => {
    const kept = rows.filter((r) => r[2] !== null);
    readings.push(...kept);
    return kept.length;
  };
  await Promise.all([
    attempt("nse", async () => {
      const m = parseMarketMood(await callNse(fetcher, "get_market_mood", { date: "today" }));
      return add([
        [m.date, "vix", m.vix, "nse"],
        [m.date, "vix_pct_1y", m.vixPercentile1y, "nse"],
        [m.date, "stocks_up", m.stocksUp, "nse"],
        [m.date, "stocks_down", m.stocksDown, "nse"],
        [m.date, "indices_up_share", m.indicesUpShare, "nse"],
      ]);
    }),
    ...VALUATION_INDICES.map((index) =>
      attempt("nse", async () => {
        const v = parseValuation(await callNse(fetcher, "get_index_valuation", { indexName: index, months: 60, date: "today" }));
        return add([
          [v.date, `pe:${index}`, v.pe, "nse"],
          [v.date, `pe_pct:${index}`, v.pePercentile, "nse"],
          [v.date, `pe_median:${index}`, v.peMedian, "nse"],
          [v.date, `pb:${index}`, v.pb, "nse"],
          [v.date, `pb_pct:${index}`, v.pbPercentile, "nse"],
          [v.date, `dy:${index}`, v.divYield, "nse"],
          // The look-back NSE had data for, as a date number (yyyymmdd), so the page can say what the percentile covers.
          [v.date, `pe_window_from:${index}`, v.windowFrom ? Number(v.windowFrom.replaceAll("-", "")) : null, "nse"],
        ]);
      }),
    ),
    attempt("nsdl", async () => {
      const f = parseNsdlFpi(await fetchMarketText(fetcher, MARKET_URLS.nsdlFpiDaily, true));
      return add([
        [f.date, "fpi_equity_cr", f.equityCr, "nsdl"],
        [f.date, "fpi_debt_cr", f.debtCr, "nsdl"],
      ]);
    }),
    ...(lastTradingDay
      ? [
          attempt("nse", async () => {
            const [y, m, d] = lastTradingDay.split("-");
            const oi = parseParticipantOi(await fetchMarketText(fetcher, MARKET_URLS.nseParticipantOi(`${d}${m}${y}`), true));
            return add([
              [lastTradingDay, "fii_index_futures_long", oi.fiiIndexFuturesLong, "nse"],
              [lastTradingDay, "client_index_futures_long", oi.clientIndexFuturesLong, "nse"],
              [lastTradingDay, "pro_index_futures_long", oi.proIndexFuturesLong, "nse"],
            ]);
          }),
        ]
      : []),
    attempt("sebi", async () => {
      const m = parseSebiMfDaily(await fetchMarketText(fetcher, MARKET_URLS.sebiMfDaily));
      return add([
        [m.date, "mf_equity_cr", m.equityCr, "sebi"],
        [m.date, "mf_debt_cr", m.debtCr, "sebi"],
      ]);
    }),
    attempt("rbi", async () => {
      const r = parseRbiRates(await fetchMarketText(fetcher, MARKET_URLS.rbiHome));
      // The 10-year benchmark: the listed G-sec maturing closest to ten years out.
      const target = Number(r.date.slice(0, 4)) + 10;
      const tenYear = [...r.gsecs].sort((a, b) => Math.abs(a.year - target) - Math.abs(b.year - target))[0] ?? null;
      return add([
        [r.date, "rbi_repo", r.repo, "rbi"],
        [r.date, "bank_savings", r.savings, "rbi"],
        [r.date, "bank_fd_low", r.bankDepositLow, "rbi"],
        [r.date, "bank_fd_high", r.bankDepositHigh, "rbi"],
        [r.date, "tbill_91d", r.tbill91, "rbi"],
        [r.date, "tbill_182d", r.tbill182, "rbi"],
        [r.date, "tbill_364d", r.tbill364, "rbi"],
        [r.date, "gsec_10y", tenYear?.yield ?? null, "rbi"],
        [r.date, "gsec_10y_maturity", tenYear?.year ?? null, "rbi"],
      ]);
    }),
    attempt("nsi", async () => {
      // Read only until this quarter's rates are stored: NSI publishes once a quarter and is slow to answer.
      const stored = await db.prepare("SELECT MIN(q) AS q FROM (SELECT MAX(as_of) AS q FROM market_daily WHERE metric IN ('ss_ppf', 'ss_nsc') GROUP BY metric)").first<string | null>("q");
      if (stored !== null && stored >= quarterStart(today)) return 0;
      const n = parseNsiRates(await fetchMarketText(fetcher, MARKET_URLS.nsiSmallSavings, false, NSI_TIMEOUT_MS));
      return add([...n.rates.map((r): Reading => [n.quarterStart, r.metric, r.rate, "nsi"]), ...(n.bondNsc ? [[n.bondNsc.quarterStart, "frsb", n.bondNsc.rate + FRSB_SPREAD, "nsi"] satisfies Reading] : [])]);
    }),
    attempt("tickertape", async () => {
      const reply = await fetchJson(fetcher, MARKET_URLS.tickertapeMmi, { headers: { "User-Agent": BROWSER_USER_AGENT } });
      const mmi = parseMmi(reply);
      // Today's last: if an earlier day it names is the same date, today's value stands.
      return add([...parseMmiPast(reply).filter((p) => p.date < mmi.date), mmi].map((p): Reading => [p.date, "mmi", p.value, "tickertape"]));
    }),
  ]);
  if (readings.length > 0) {
    await insertRows(db, "INSERT INTO market_daily (as_of, metric, value, source) VALUES ", "(?, ?, ?, ?)", readings, 25, [], " ON CONFLICT (as_of, metric) DO UPDATE SET value = excluded.value");
  }
  return outcomes;
}

export async function lastTradingDay(db: D1Database): Promise<string | null> {
  return db.prepare("SELECT MAX(as_of) AS d FROM series_daily WHERE series = ?").bind(seriesKey.nse("Nifty 50")).first<string>("d");
}

/** Every series that gets indicators: all stored ones but the two VIXes and the benchmark funds. */
export async function listSignalSeries(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT DISTINCT series FROM series_daily WHERE series NOT IN (?, ?) AND series NOT LIKE 'mf:%' ORDER BY series")
    .bind(VIX_SERIES, US_VIX_SERIES)
    .all<{ series: string }>();
  return results.map((r) => r.series);
}

/** US mood from stored Yahoo series: VIX, where it sits in its past year, and the S&P 500 against its 125-day average. */
export async function computeUsMood(db: D1Database): Promise<StepOutcome> {
  const [vix, spx] = await db.batch<{ as_of: string; close: number }>([
    db.prepare("SELECT as_of, close FROM series_daily WHERE series = ? ORDER BY as_of DESC LIMIT ?").bind(US_VIX_SERIES, TRADING_DAYS_1Y),
    db.prepare("SELECT as_of, close FROM series_daily WHERE series = ? ORDER BY as_of DESC LIMIT ?").bind(seriesKey.yahoo("^GSPC"), US_MOMENTUM_DAYS),
  ]);
  const readings: Reading[] = [];
  const lastVix = vix?.results[0];
  if (lastVix && (vix?.results.length ?? 0) >= TRADING_DAYS_1Y / 2) {
    const below = vix!.results.filter((r) => r.close < lastVix.close).length;
    readings.push([lastVix.as_of, "us_vix", lastVix.close, "yahoo"], [lastVix.as_of, "us_vix_pct_1y", (below / vix!.results.length) * 100, "yahoo"]);
  }
  const lastSpx = spx?.results[0];
  if (lastSpx && spx!.results.length === US_MOMENTUM_DAYS) {
    const average = spx!.results.reduce((sum, r) => sum + r.close, 0) / US_MOMENTUM_DAYS;
    readings.push([lastSpx.as_of, "spx_vs_125d", lastSpx.close / average - 1, "yahoo"]);
  }
  if (readings.length > 0) {
    await insertRows(db, "INSERT INTO market_daily (as_of, metric, value, source) VALUES ", "(?, ?, ?, ?)", readings, 25, [], " ON CONFLICT (as_of, metric) DO UPDATE SET value = excluded.value");
  }
  return { source: "us_mood", ok: readings.length === 3, rows: readings.length, ...(readings.length < 3 && { detail: "not enough US VIX or S&P 500 history yet" }) };
}

interface ZoneRow {
  series: string;
  as_of: string;
  trend: Zones["trend"];
  rsi_zone: Zones["rsi"];
  drawdown_zone: Zones["drawdown"];
  cross: Zones["cross"];
}

/**
 * Indicators on each series' latest close, compared with that series' previous signal row: changed zones become
 * signal_events. Three queries for the whole group. A series' first day raises no events.
 */
export async function computeSignals(db: D1Database, series: string[]): Promise<StepOutcome> {
  if (series.length === 0) return { source: "signals", ok: true, rows: 0 };
  const list = JSON.stringify(series);
  const [rows, latest] = await Promise.all([
    db
      .prepare(
        `SELECT series, as_of AS date, close FROM (
           SELECT series, as_of, close, ROW_NUMBER() OVER (PARTITION BY series ORDER BY as_of DESC) AS rn
           FROM series_daily WHERE series IN (SELECT value FROM json_each(?)))
         WHERE rn <= ? ORDER BY series, as_of`,
      )
      .bind(list, INDICATOR_ROWS)
      .all<Point & { series: string }>(),
    db
      .prepare(
        `SELECT series, as_of, trend, rsi_zone, drawdown_zone, cross FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY series ORDER BY as_of DESC) AS rn
           FROM signals_daily WHERE series IN (SELECT value FROM json_each(?)))
         WHERE rn <= 2 ORDER BY series, as_of DESC`,
      )
      .bind(list)
      .all<ZoneRow>(),
  ]);
  const bySeries = new Map<string, Point[]>();
  for (const r of rows.results) {
    const list = bySeries.get(r.series) ?? [];
    list.push({ date: r.date, close: r.close });
    bySeries.set(r.series, list);
  }
  // The last two scored days per series, newest first. A day already scored is scored again (a backfill may have
  // lengthened its history); its zones are compared with the day before, so a rescore raises no events of its own.
  const scored = new Map<string, ZoneRow[]>();
  for (const r of latest.results) scored.set(r.series, [...(scored.get(r.series) ?? []), r]);
  const statements: D1PreparedStatement[] = [];
  let events = 0;
  for (const [key, points] of bySeries) {
    const last = points.at(-1);
    const rows = scored.get(key) ?? [];
    if (!last || (rows[0] && rows[0].as_of > last.date)) continue;
    const prev = rows.find((r) => r.as_of < last.date);
    const zones = prev ? { trend: prev.trend, rsi: prev.rsi_zone, drawdown: prev.drawdown_zone, cross: prev.cross } : null;
    const s = computeSignal(points, zones ?? {});
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO signals_daily (as_of, series, close, sma50, sma200, ema200, dist_ema200, rsi14, high_52w, low_52w, from_high,
             ret_1m, ret_3m, ret_6m, ret_1y, trend, rsi_zone, drawdown_zone, cross) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(s.date, key, s.close, s.sma50, s.sma200, s.ema200, s.distEma200, s.rsi14, s.high52w, s.low52w, s.fromHigh, s.ret1m, s.ret3m, s.ret6m, s.ret1y, s.trend, s.rsi, s.drawdown, s.cross),
    );
    for (const change of zoneChanges(zones, s)) {
      events++;
      statements.push(
        db.prepare("INSERT OR IGNORE INTO signal_events (as_of, series, kind, from_zone, to_zone, close) VALUES (?, ?, ?, ?, ?, ?)").bind(s.date, key, change.kind, change.from, change.to, s.close),
      );
    }
  }
  if (statements.length > 0) await db.batch(statements);
  return { source: "signals", ok: true, rows: statements.length - events, ...(events > 0 && { detail: `${events} zone change(s)` }) };
}

/** A fund's plan from its scheme name; null when the name doesn't say. Registrar symbols can run words together ("INDEX FUNDDIRECT GR"). */
export const planOf = (text: string): "direct" | "regular" | null =>
  /(?<!in)direct\b/i.test(text) ? "direct" : /\bregular\b|fundregular\b/i.test(text) ? "regular" : null;

export interface FundTarget {
  instrumentId: number;
  amfiCode: string;
  name: string;
  plan: "direct" | "regular" | null;
  benchmark: string | null;
  benchmarkSeries: string | null;
}

export async function listFundTargets(db: D1Database): Promise<FundTarget[]> {
  return (await heldInstruments(db))
    .filter((i) => i.kind === "mf" && i.amfiCode)
    .map((i) => {
      const benchmark = benchmarkFor(i.category, i.name ?? i.symbol);
      const code = benchmark ? BENCHMARK_FUNDS[benchmark]?.find((c) => c !== i.amfiCode) : undefined;
      return { instrumentId: i.id, amfiCode: i.amfiCode as string, name: i.name ?? i.symbol, plan: planOf(`${i.name ?? ""} ${i.symbol}`), benchmark: code ? benchmark : null, benchmarkSeries: code ? seriesKey.mfapi(code) : null };
    });
}

/** The scorecard row for one fund, from its stored NAV history, its benchmark's and the risk-free fund's. */
export async function computeFundStats(db: D1Database, fund: FundTarget, asOf: string): Promise<StepOutcome> {
  const own = seriesKey.instrument(fund.instrumentId);
  const riskFree = seriesKey.mfapi(RISK_FREE_FUND);
  const { results } = await db
    .prepare("SELECT series, as_of AS date, close FROM series_daily WHERE series IN (?, ?, ?) AND as_of >= ? ORDER BY series, as_of")
    .bind(own, fund.benchmarkSeries ?? own, riskFree, addMonths(asOf, -12 * FUND_HISTORY_YEARS))
    .all<Point & { series: string }>();
  // mfapi reports a unit change (a split, ₹10 units becoming ₹1,000) as a price jump; undo it before any return.
  let unitChanges = 0;
  const pick = (key: string | null): Point[] => {
    if (!key) return [];
    const { points, changes } = adjustUnitChanges(results.filter((r) => r.series === key).map((r) => ({ date: r.date, value: r.close })));
    unitChanges += changes.length;
    return points.map((p) => ({ date: p.date, close: p.value }));
  };
  const navs = pick(own);
  const last = navs.at(-1);
  if (!last) return { source: "fund_stats", ok: false, rows: 0, detail: `instrument ${fund.instrumentId}: no NAV history` };
  const bench = pick(fund.benchmarkSeries);
  const rf = pick(riskFree);
  const s = fundStats(navs, bench.length > 0 ? bench : null, rf.length > 0 ? rf : null, last.date);
  const index = bench.length > 0 ? fundStats(bench, null, rf.length > 0 ? rf : null, last.date) : null;
  await db
    .prepare(
      `INSERT OR REPLACE INTO fund_stats (instrument_id, as_of, return_1y, return_3y, return_5y, rolling_3y_median, volatility_3y, plan,
         benchmark, benchmark_1y, benchmark_3y, benchmark_5y, rolling_3y_beat_share, rolling_windows, sharpe_3y, sortino_3y, beta_3y,
         up_capture_3y, down_capture_3y, max_drawdown_3y, risk_free_3y, history_from, benchmark_sharpe_3y, benchmark_volatility_3y,
         benchmark_max_drawdown_3y)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      fund.instrumentId, last.date, s.return1y, s.return3y, s.return5y, s.rolling3yMedian, s.volatility3y, fund.plan,
      fund.benchmark, s.benchmark1y, s.benchmark3y, s.benchmark5y, s.rolling3yBeatShare, s.rollingWindows, s.sharpe3y, s.sortino3y, s.beta3y,
      s.upCapture3y, s.downCapture3y, s.maxDrawdown3y, s.riskFree3y, navs[0]?.date ?? null, index?.sharpe3y ?? null, index?.volatility3y ?? null,
      index?.maxDrawdown3y ?? null,
    )
    .run();
  return { source: "fund_stats", ok: true, rows: 1, ...(unitChanges > 0 && { detail: `instrument ${fund.instrumentId}: undid ${unitChanges} unit change${unitChanges === 1 ? "" : "s"}` }) };
}

export interface NewsTarget {
  subject: string;
  kind: "holding" | "market" | "filings";
  /** Bing News query, past week; null for a feed read whole (market news, exchange filings). */
  query: string | null;
  edition: NewsEdition;
  /** A headline counts only if its title holds one of these (Bing matches words anywhere in an article). */
  gate: string[];
  /** US ticker for Seeking Alpha's feed, which its editors tag by company, so it needs no gate. */
  ticker: string | null;
}

/** Corporate words headlines drop ("Acme Financial Services" is written "Acme Financial"). */
const CORPORATE_WORDS = /\s+(services|industries|corporation|corp\.?|company|co\.?|enterprises|holdings|inc\.?|group|plc)$/i;
/** SEBI scheme category words: what precedes them in a fund's name is the fund house ("Example Flexi Cap" → "Example"). */
const FUND_CATEGORY_WORDS =
  /\s+(flexi|large|mid|small|multi|focused|value|contra|dividend|elss|tax|balanced|aggressive|conservative|equity|arbitrage|liquid|overnight|ultra|short|medium|long|dynamic|corporate|banking|gilt|credit|money|nifty|sensex|bse|india|global|international|us|nasdaq|gold|silver)\b.*$/i;
/** Publishers whose items are machine-written stats pages or listicles, not news. */
const NEWS_SKIP_PUBLISHERS = /^(youtube|marketsmojo|my investment idea|financebuzz)\b/i;

/** Who gets news: stocks, active funds and crypto, each with a query shaped by what it is; plus the market feed and NSE filings. */
export async function listNewsTargets(db: D1Database): Promise<NewsTarget[]> {
  const targets: NewsTarget[] = [];
  for (const i of await heldInstruments(db)) {
    const name = i.name ?? (i.kind === "stock" && !i.symbol.includes("~") ? i.symbol : null);
    if (!name) continue;
    // Index funds and ETFs follow their index: the market feed covers them.
    if (i.kind === "etf" || /\b(index|etf|ucits)\b/i.test(name)) continue;
    const short = newsName(name);
    const core = short.replace(CORPORATE_WORDS, "");
    const subject = seriesKey.instrument(i.id);
    if (i.kind === "stock") {
      const symbol = i.symbol.includes("~") ? null : i.symbol;
      const us = i.currency !== "INR";
      targets.push({
        subject,
        kind: "holding",
        query: symbol ? `"${core}" ${us ? "" : "OR "}${symbol}`.replace(/\s+/g, " ") : `"${core}"`,
        edition: us ? "US" : "IN",
        gate: symbol ? [core, symbol] : [core],
        ticker: us ? symbol : null,
      });
    } else if (i.kind === "mf") {
      const house = short.replace(FUND_CATEGORY_WORDS, "");
      targets.push({ subject, kind: "holding", query: `"${short}"`, edition: "IN", gate: [house], ticker: null });
    } else {
      targets.push({ subject, kind: "holding", query: `"${short}"`, edition: "IN", gate: [short], ticker: null });
    }
  }
  const feed = { query: null, edition: "IN" as const, gate: [], ticker: null };
  targets.push({ subject: "market", kind: "market", ...feed }, { subject: "filings", kind: "filings", ...feed });
  return targets;
}

/** The name people write in headlines: no "Limited", share class or trailing "Fund" ("Example Flexi Cap Fund" → "Example Flexi Cap"). */
export const newsName = (name: string) =>
  name
    .replace(/\s+-\s+(direct|regular)\b.*$/i, "")
    .replace(/\s+(limited|ltd\.?)$/i, "")
    .replace(/\s+class\s+[a-c]$/i, "")
    .replace(/\s+fund$/i, "")
    .trim();

/** Quote, topic and fact-sheet pages that come back as "news": the title is just the name, or a plan or managers page. */
export const isListingTitle = (title: string, gate: string[]) => {
  const key = companyKey(title);
  return gate.some((g) => key === companyKey(g) || key.replace(CORPORATE_WORDS, "") === companyKey(g)) || /\b(direct|regular)\s+plan\b|\bgrowth\s*$|\bfund managers?\s*$/i.test(title);
};

/** True when the title names the holding: one gate term as whole words, case aside. */
export const passesGate = (title: string, gate: string[]) => {
  const words = ` ${companyKey(title)} `;
  return gate.some((g) => companyKey(g) !== "" && words.includes(` ${companyKey(g)} `));
};

/** Seeking Alpha's news items all link to the ticker's news list; their guid ("…/MarketCurrent:4681805") names the story. */
export function seekingAlphaUrl(item: FeedItem): string {
  const id = /MarketCurrent:(\d+)/.exec(item.guid ?? "")?.[1];
  return id ? `https://seekingalpha.com/news/${id}` : item.url.replace(/\?source=.*$/, "");
}

type NewsRow = [subject: string, kind: string, title: string, url: string, publisher: string | null, publishedAt: string, fetchedAt: string];

/** Headlines for one target, or NSE filings matched to the Indian stocks held. Titles and links only. */
export async function fetchNews(db: D1Database, fetcher: Fetcher, target: NewsTarget, now = new Date()): Promise<StepOutcome> {
  const since = new Date(now.getTime() - NEWS_MAX_AGE_DAYS * 86_400_000).toISOString();
  const fetchedAt = now.toISOString();
  const recent = (items: FeedItem[]) => items.filter((i) => i.publishedAt >= since).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const failures: string[] = [];
  let rows: NewsRow[] = [];
  try {
    if (target.kind === "holding" && target.query) {
      const { query, gate } = target;
      const [bing, sa] = await Promise.allSettled([
        fetchMarketText(fetcher, MARKET_URLS.bingNews(query, target.edition)),
        target.ticker ? fetchMarketText(fetcher, MARKET_URLS.seekingAlpha(target.ticker)) : Promise.resolve(null),
      ]);
      if (bing.status === "fulfilled") {
        const items = recent(parseRss(bing.value)).filter((i) => passesGate(i.title, gate) && !isListingTitle(i.title, gate) && !NEWS_SKIP_PUBLISHERS.test(i.publisher ?? ""));
        rows.push(...items.slice(0, NEWS_PER_SUBJECT).map((i): NewsRow => [target.subject, "news", i.title, i.url, i.publisher, i.publishedAt, fetchedAt]));
      } else failures.push(`bing: ${errorText(bing.reason)}`);
      if (sa.status === "fulfilled" && sa.value !== null) {
        const items = recent(parseRss(sa.value));
        rows.push(...items.slice(0, NEWS_PER_SUBJECT).map((i): NewsRow => [target.subject, "news", i.title, seekingAlphaUrl(i), "Seeking Alpha", i.publishedAt, fetchedAt]));
      } else if (sa.status === "rejected") failures.push(`seeking alpha: ${errorText(sa.reason)}`);
      if (failures.length === (target.ticker ? 2 : 1)) throw new Error(failures.join("; "));
    } else if (target.kind === "market") {
      const items = recent(parseRss(await fetchMarketText(fetcher, MARKET_URLS.etMarketsRss, true)));
      rows = items.slice(0, MARKET_NEWS_ITEMS).map((i): NewsRow => ["market", "news", i.title, i.url, "Economic Times", i.publishedAt, fetchedAt]);
    } else {
      const { results } = await db
        .prepare("SELECT id, name FROM instruments WHERE kind = 'stock' AND currency = 'INR' AND name IS NOT NULL AND id IN (SELECT instrument_id FROM lots WHERE quantity_open > 0)")
        .all<{ id: number; name: string }>();
      if (results.length === 0) return { source: "news", ok: true, rows: 0 };
      const byCompany = new Map(results.map((r) => [companyKey(r.name), r.id]));
      const items = parseRss(await fetchMarketText(fetcher, MARKET_URLS.nseAnnouncementsRss, true));
      rows = items.flatMap((i) => {
        const id = byCompany.get(companyKey(i.title));
        // NSE's item title is the company; the description says what was filed.
        return id === undefined ? [] : [[seriesKey.instrument(id), "filing", (i.description ?? i.title).slice(0, 300), i.url, "NSE", i.publishedAt, fetchedAt] as NewsRow];
      });
    }
    if (rows.length > 0) {
      await insertRows(db, "INSERT OR IGNORE INTO news_items (subject, kind, title, url, publisher, published_at, fetched_at) VALUES ", "(?, ?, ?, ?, ?, ?, ?)", rows, 14);
    }
    // One of two sources down still stores the other's headlines, but the run says which failed.
    return { source: "news", ok: failures.length === 0, rows: rows.length, ...(failures.length > 0 && { detail: `${target.subject}: ${failures.join("; ")}` }) };
  } catch (error) {
    return { source: "news", ok: false, rows: 0, detail: `${target.subject}: ${errorText(error)}` };
  }
}

/**
 * What each held fund and ETF holds, from Capital Friends' open data. One small index read a night; a fund's scheme file
 * only when the dataset has a newer month than stored; the two large code lists only for a fund not yet matched.
 */
export async function syncFundHoldings(db: D1Database, fetcher: Fetcher, now = new Date()): Promise<StepOutcome> {
  try {
    const funds = (await heldInstruments(db)).filter((i) => (i.kind === "mf" || i.kind === "etf") && i.currency === "INR");
    if (funds.length === 0) return { source: "fund_holdings", ok: true, rows: 0 };
    const { results: stored } = await db.prepare("SELECT instrument_id AS id, scheme_id AS scheme, month FROM fund_portfolios").all<{ id: number; scheme: string; month: string }>();
    const latest = parseFundDataMonth(await fetchJson(fetcher, FUND_DATA.index));
    const due = funds.filter((f) => (stored.find((s) => s.id === f.id)?.month ?? "") < latest);
    if (due.length === 0) return { source: "fund_holdings", ok: true, rows: 0 };

    // Match funds not seen before: by AMFI code, or for ETFs by ISIN → AMFI code.
    const schemeOf = new Map(stored.map((s) => [s.id, s.scheme]));
    const unmatched = due.filter((f) => !schemeOf.has(f.id));
    if (unmatched.length > 0) {
      const needIsins = unmatched.some((f) => !f.amfiCode && f.isin);
      const [codes, isins] = await Promise.all([fetchMarketText(fetcher, FUND_DATA.amfiCodes), needIsins ? fetchMarketText(fetcher, FUND_DATA.fundIsins) : Promise.resolve("")]);
      for (const f of unmatched) {
        const code = f.amfiCode ?? (f.isin ? lookupInJsonMap(isins, f.isin) : null);
        const scheme = code ? lookupInJsonMap(codes, code) : null;
        if (scheme) schemeOf.set(f.id, scheme);
      }
    }

    const fetchedAt = now.toISOString();
    let rows = 0;
    const missing: string[] = [];
    for (const f of due) {
      const scheme = schemeOf.get(f.id);
      if (!scheme) {
        missing.push(`${f.symbol}: not in the dataset`);
        continue;
      }
      try {
        const p = parseFundPortfolio(await fetchJson(fetcher, FUND_DATA.scheme(scheme)));
        // One batch, all or nothing: a failed write leaves last month's holdings and month, so the fund is read again.
        await db.batch([
          db.prepare("DELETE FROM fund_holdings WHERE instrument_id = ?").bind(f.id),
          ...insertStatements(
            db,
            "INSERT INTO fund_holdings (instrument_id, isin, name, industry, asset, cap, weight) VALUES ",
            "(?, ?, ?, ?, ?, ?, ?)",
            p.holdings.map((h) => [f.id, h.isin, h.name, h.industry, h.asset, h.cap, h.weight]),
            FUND_HOLDING_ROWS_PER_INSERT,
          ),
          db
            .prepare("INSERT OR REPLACE INTO fund_portfolios (instrument_id, scheme_id, month, equity_india, equity_abroad, fetched_at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(f.id, scheme, p.month, p.equityIndia, p.equityAbroad, fetchedAt),
        ]);
        rows += p.holdings.length;
      } catch (error) {
        missing.push(`${f.symbol}: ${errorText(error)}`);
      }
    }
    return { source: "fund_holdings", ok: missing.length === 0, rows, ...(missing.length > 0 && { detail: missing.join("; ") }) };
  } catch (error) {
    return { source: "fund_holdings", ok: false, rows: 0, detail: errorText(error) };
  }
}

export async function pruneNews(db: D1Database, now = new Date()): Promise<void> {
  await db.prepare("DELETE FROM news_items WHERE published_at < ?").bind(new Date(now.getTime() - NEWS_KEEP_DAYS * 86_400_000).toISOString()).run();
}
