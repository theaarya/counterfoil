import { nseLists, nseSymbolIn } from "../prices/nse";
import {
  assetClassForCategory,
  BROWSER_USER_AGENT,
  fetchJson,
  fetchText,
  goldInrPerGram,
  parseAmfiNavAll,
  parseCoinGecko,
  parseFrankfurter,
  parseMfapiLatest,
  parseYahooChart,
  parseYahooEvents,
  SOURCE_URLS,
  taxClassForCategory,
  type Fetcher,
} from "../prices/sources";
import { nowIso } from "../lib/dates";
import { eventStatements } from "../valuation/events";
import { GOLD_GRAM_INSTRUMENT } from "../valuation/run";

// Collector steps. Each is small enough for one Workflow step (10 ms CPU on Free; network waits
// don't count) and returns a plain, serialisable result. Errors in one source never stop the others.

export type PriceSource = "mfapi" | "yahoo" | "coingecko";

export interface PriceTarget {
  instrumentId: number;
  source: PriceSource;
  key: string;
}

export interface StepOutcome {
  source: string;
  ok: boolean;
  rows: number;
  detail?: string;
  /** Source not configured yet (INDmoney); recorded so data health shows it. */
  skipped?: boolean;
}

// COMEX gold futures, USD per troy ounce, on Yahoo.
const GOLD_FUTURES_TICKER = "GC=F";
const FX_BASES = ["USD"] as const;


function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Fills amfi_code, scheme name, SEBI category and asset class for MF instruments that lack a code. */
export async function resolveMfSchemes(db: D1Database, fetcher: Fetcher): Promise<StepOutcome> {
  const { results } = await db
    .prepare("SELECT id, isin FROM instruments WHERE kind = 'mf' AND amfi_code IS NULL AND isin IS NOT NULL")
    .all<{ id: number; isin: string }>();
  if (results.length === 0) return { source: "amfi", ok: true, rows: 0, detail: "nothing to resolve" };
  try {
    const found = parseAmfiNavAll(await fetchText(fetcher, SOURCE_URLS.amfiNavAll), new Set(results.map((r) => r.isin)));
    const updates = results.flatMap((r) => {
      const scheme = found.get(r.isin);
      if (!scheme) return [];
      const assetClass = assetClassForCategory(scheme.category ?? "", scheme.name);
      const taxClass = taxClassForCategory(scheme.category ?? "", scheme.name);
      return [
        db
          .prepare("UPDATE instruments SET amfi_code = ?, name = ?, sebi_category = ?, asset_class = ?, tax_class = ? WHERE id = ?")
          .bind(scheme.schemeCode, scheme.name, scheme.category, assetClass, taxClass, r.id),
      ];
    });
    if (updates.length > 0) await db.batch(updates);
    const missing = results.length - updates.length;
    return { source: "amfi", ok: missing === 0, rows: updates.length, ...(missing > 0 && { detail: `${missing} ISIN(s) not in NAVAll` }) };
  } catch (error) {
    return { source: "amfi", ok: false, rows: 0, detail: errorText(error) };
  }
}

/** A statement names a share by its ISIN and the company alone; the NSE's own lists give the symbol its price is found by. */
export async function resolveTickers(db: D1Database, fetcher: Fetcher): Promise<StepOutcome> {
  const { results } = await db
    .prepare(
      `SELECT id, isin FROM instruments WHERE kind IN ('stock', 'etf') AND ticker IS NULL AND currency = 'INR' AND asset_class <> 'debt' AND isin LIKE 'IN%'
         AND (id IN (SELECT instrument_id FROM lots) OR id IN (SELECT instrument_id FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active'))`,
    )
    .all<{ id: number; isin: string }>();
  if (results.length === 0) return { source: "nse_symbols", ok: true, rows: 0, detail: "nothing to look up" };
  try {
    const lists = await nseLists(fetcher);
    const found = results.flatMap((r) => {
      const symbol = nseSymbolIn(lists, r.isin);
      return symbol ? [{ id: r.id, symbol }] : [];
    });
    if (found.length > 0) await db.batch(found.map((f) => db.prepare("UPDATE instruments SET symbol = ?, ticker = ? WHERE id = ?").bind(f.symbol, `${f.symbol}.NS`, f.id)));
    const missing = results.length - found.length;
    // Not on the NSE (listed on the BSE alone, or not listed): the price its statement gave stays.
    return { source: "nse_symbols", ok: true, rows: found.length, ...(missing > 0 && { detail: `${missing} not on the NSE keep the price their statement gave` }) };
  } catch (error) {
    return { source: "nse_symbols", ok: false, rows: 0, detail: errorText(error) };
  }
}

/** Instruments currently held (open lots or fixed holdings) that have a price key, plus gold if any gold items exist. */
export async function listPriceTargets(db: D1Database): Promise<{ targets: PriceTarget[]; needsGold: boolean }> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT i.id, i.kind, i.amfi_code AS amfiCode, i.ticker, i.coingecko_id AS coingeckoId FROM instruments i
       WHERE i.id IN (SELECT instrument_id FROM lots WHERE quantity_open > 0)
          OR i.id IN (SELECT instrument_id FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active')`,
    )
    .all<{ id: number; kind: string; amfiCode: string | null; ticker: string | null; coingeckoId: string | null }>();
  const targets = results.flatMap((r): PriceTarget[] => {
    if (r.kind === "mf" && r.amfiCode) return [{ instrumentId: r.id, source: "mfapi", key: r.amfiCode }];
    if (r.coingeckoId) return [{ instrumentId: r.id, source: "coingecko", key: r.coingeckoId }];
    if (r.ticker) return [{ instrumentId: r.id, source: "yahoo", key: r.ticker }];
    return [];
  });
  const gold = await db.prepare("SELECT COUNT(*) AS n FROM manual_assets WHERE kind = 'gold_item' AND status = 'active'").first<number>("n");
  return { targets, needsGold: (gold ?? 0) > 0 };
}

/** One batch, so one query, whatever comes with the price. */
async function storePrice(db: D1Database, instrumentId: number, price: number, date: string, currency: string, source: string, also: D1PreparedStatement[] = []) {
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?)").bind(instrumentId, date, price, currency, source, nowIso()),
    ...also,
  ]);
}

export async function fetchPrice(db: D1Database, fetcher: Fetcher, target: PriceTarget): Promise<StepOutcome & { date?: string }> {
  try {
    if (target.source === "mfapi") {
      const quote = parseMfapiLatest(await fetchJson(fetcher, SOURCE_URLS.mfapiLatest(target.key)));
      const category = quote.category ? [db.prepare("UPDATE instruments SET sebi_category = COALESCE(sebi_category, ?) WHERE id = ?").bind(quote.category, target.instrumentId)] : [];
      await storePrice(db, target.instrumentId, quote.price, quote.date, quote.currency, "mfapi", category);
      return { source: "mfapi", ok: true, rows: 1, date: quote.date };
    }
    if (target.source === "coingecko") {
      const quote = parseCoinGecko(await fetchJson(fetcher, SOURCE_URLS.coingeckoSimple([target.key], "inr")), target.key, "inr");
      await storePrice(db, target.instrumentId, quote.price, quote.date, quote.currency, "coingecko");
      return { source: "coingecko", ok: true, rows: 1, date: quote.date };
    }
    const json = await fetchJson(fetcher, SOURCE_URLS.yahooChart(target.key), { headers: { "User-Agent": BROWSER_USER_AGENT } });
    const quote = parseYahooChart(json);
    // A split or dividend of the last few days comes with the price, in time for tonight's lots.
    await storePrice(db, target.instrumentId, quote.price, quote.date, quote.currency, "yahoo", eventStatements(db, target.instrumentId, parseYahooEvents(json), quote.currency, "yahoo"));
    return { source: "yahoo", ok: true, rows: 1, date: quote.date };
  } catch (error) {
    return { source: target.source, ok: false, rows: 0, detail: errorText(error) };
  }
}

export async function fetchFxRates(db: D1Database, fetcher: Fetcher): Promise<StepOutcome> {
  let rows = 0;
  try {
    for (const base of FX_BASES) {
      const { rate, date } = parseFrankfurter(await fetchJson(fetcher, SOURCE_URLS.frankfurterLatest(base, "INR")), "INR");
      await db
        .prepare("INSERT OR IGNORE INTO fx_daily (base, quote, rate_date, rate, source, fetched_at) VALUES (?, 'INR', ?, ?, 'frankfurter', ?)")
        .bind(base, date, rate, nowIso())
        .run();
      rows++;
    }
    return { source: "frankfurter", ok: true, rows };
  } catch (error) {
    return { source: "frankfurter", ok: false, rows, detail: errorText(error) };
  }
}

/** INR per gram of pure gold = COMEX USD/oz × USD/INR ÷ 31.1035 g. ⚠ excludes Indian duty and GST. */
export async function deriveGoldPrice(db: D1Database, fetcher: Fetcher): Promise<StepOutcome> {
  try {
    const futures = parseYahooChart(await fetchJson(fetcher, SOURCE_URLS.yahooChart(GOLD_FUTURES_TICKER), { headers: { "User-Agent": BROWSER_USER_AGENT } }));
    const fx = await db
      .prepare("SELECT rate FROM fx_daily WHERE base = ? AND quote = 'INR' AND rate_date <= ? ORDER BY rate_date DESC LIMIT 1")
      .bind(futures.currency, futures.date)
      .first<number>("rate");
    if (fx === null) return { source: "gold", ok: false, rows: 0, detail: `no ${futures.currency}/INR rate` };
    await db
      .prepare(`INSERT OR IGNORE INTO instruments (symbol, name, kind, asset_class, currency, ticker, tax_class) VALUES (?, ?, ?, ?, 'INR', ?, 'other')`)
      .bind(GOLD_GRAM_INSTRUMENT.symbol, GOLD_GRAM_INSTRUMENT.name, GOLD_GRAM_INSTRUMENT.kind, GOLD_GRAM_INSTRUMENT.assetClass, GOLD_FUTURES_TICKER)
      .run();
    const id = await db
      .prepare("SELECT id FROM instruments WHERE kind = ? AND symbol = ? AND isin IS NULL")
      .bind(GOLD_GRAM_INSTRUMENT.kind, GOLD_GRAM_INSTRUMENT.symbol)
      .first<number>("id");
    if (id === null) throw new Error("gold instrument missing");
    await storePrice(db, id, goldInrPerGram(futures.price, fx), futures.date, "INR", "derived:GC=F×FX");
    return { source: "gold", ok: true, rows: 1 };
  } catch (error) {
    return { source: "gold", ok: false, rows: 0, detail: errorText(error) };
  }
}

/** One source_runs row per source: ok, partial (some items failed) or failing (all failed). */
export async function recordSourceRuns(db: D1Database, runDate: string, startedAt: string, outcomes: StepOutcome[]): Promise<void> {
  const bySource = new Map<string, StepOutcome[]>();
  for (const o of outcomes) bySource.set(o.source, [...(bySource.get(o.source) ?? []), o]);
  const finishedAt = nowIso();
  await db.batch(
    [...bySource.entries()].map(([source, list]) => {
      const failed = list.filter((o) => !o.ok);
      const status = list.every((o) => o.skipped) ? "skipped" : failed.length === 0 ? "ok" : failed.length === list.length ? "failing" : "partial";
      const detail = [...new Set(list.map((o) => o.detail).filter(Boolean))].slice(0, 3).join("; ") || null;
      return db
        .prepare("INSERT INTO source_runs (source, run_date, status, rows, detail, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(source, runDate, status, list.reduce((n, o) => n + o.rows, 0), detail, startedAt, finishedAt);
    }),
  );
}
