import { istDate } from "../lib/dates";

// Keyless public price and FX sources. Each has a URL builder and a pure
// parser tested on fixtures; fetchJson/fetchText do the I/O. Smoke-tested in December 2026:
// mfapi ✓, AMFI ✓ (moved to portal.amfiindia.com), Frankfurter ✓, CoinGecko ✓ (needs a User-Agent; but HTTP 429
// on every request from Cloudflare, so Bitcoin uses Yahoo's BTC-INR),
// Yahoo ✓ from local workerd but ✗ 429 from curl on the same IP ⚠ flaky; valuation falls back to the last trade price.

export const SOURCE_URLS = {
  mfapiLatest: (schemeCode: string) => `https://api.mfapi.in/mf/${encodeURIComponent(schemeCode)}/latest`,
  amfiNavAll: "https://portal.amfiindia.com/spages/NAVAll.txt",
  /** Every share and ETF on the NSE with its symbol and ISIN. */
  nseShares: "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
  nseEtfs: "https://nsearchives.nseindia.com/content/equities/eq_etfseclist.csv",
  yahooChart: (ticker: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=5d&interval=1d&events=div%2Csplit`,
  frankfurterLatest: (base: string, quote: string) => `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${quote}`,
  // Daily history, for rebuilding net worth before the collector ran.
  mfapiHistory: (schemeCode: string, from: string, to: string) => `https://api.mfapi.in/mf/${encodeURIComponent(schemeCode)}?startDate=${from}&endDate=${to}`,
  yahooChartBetween: (ticker: string, fromUnix: number, toUnix: number) =>
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${fromUnix}&period2=${toUnix}&interval=1d&events=div%2Csplit`,
  frankfurterSeries: (from: string, to: string, base: string, quote: string) => `https://api.frankfurter.dev/v1/${from}..${to}?base=${base}&symbols=${quote}`,
  coingeckoSimple: (ids: string[], vsCurrency: string) =>
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids.map(encodeURIComponent).join(",")}&vs_currencies=${vsCurrency}&include_last_updated_at=true`,
} as const;

// Yahoo's chart endpoint rejects requests without a browser User-Agent.
export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// CoinGecko answers 403 to requests without a User-Agent (workerd sends none); a generic client name, nothing identifying.
export const CLIENT_USER_AGENT = "family-finance-collector/1.0";

const FETCH_TIMEOUT_MS = 15_000;

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

async function fetchOk(fetcher: Fetcher, url: string, init?: RequestInit, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has("User-Agent")) headers.set("User-Agent", CLIENT_USER_AGENT);
  const res = await fetcher(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered HTTP ${res.status}`);
  return res;
}

export async function fetchJson(fetcher: Fetcher, url: string, init?: RequestInit): Promise<unknown> {
  return (await fetchOk(fetcher, url, init)).json();
}

export async function fetchText(fetcher: Fetcher, url: string, init?: RequestInit, timeoutMs?: number): Promise<string> {
  return (await fetchOk(fetcher, url, init, timeoutMs)).text();
}

export interface Quote {
  price: number;
  /** Date the price is for, YYYY-MM-DD. */
  date: string;
  currency: string;
}

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** "04-12-2026" (mfapi) or "04-Dec-2026" (AMFI) → "2026-12-04". */
function parseNavDate(text: string): string {
  const [day = "", month = "", year = ""] = text.trim().split("-");
  const mm = /^\d+$/.test(month) ? month.padStart(2, "0") : MONTHS[month.toLowerCase()];
  if (!mm || !/^\d{4}$/.test(year)) throw new Error(`Not a NAV date: "${text}"`);
  return `${year}-${mm}-${day.padStart(2, "0")}`;
}

function positiveNumber(value: unknown, what: string): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) throw new Error(`${what}: not a positive number`);
  return n;
}

export interface MfapiLatest extends Quote {
  schemeName: string;
  category: string | null;
}

export function parseMfapiLatest(json: unknown): MfapiLatest {
  const body = json as { status?: string; meta?: { scheme_name?: string; scheme_category?: string }; data?: { date?: string; nav?: string }[] };
  const latest = body.data?.[0];
  if (body.status !== "SUCCESS" || !latest?.date) throw new Error("mfapi: no NAV in response");
  return {
    price: positiveNumber(latest.nav, "mfapi nav"),
    date: parseNavDate(latest.date),
    currency: "INR",
    schemeName: body.meta?.scheme_name ?? "",
    category: body.meta?.scheme_category ?? null,
  };
}

export interface AmfiScheme {
  schemeCode: string;
  name: string;
  category: string | null;
  nav: number | null;
  date: string | null;
}

/**
 * AMFI NAVAll.txt → ISIN → scheme, for the ISINs asked for only. Category comes from the
 * section header above each block, e.g. "Open Ended Schemes(Equity Scheme - Flexi Cap Fund)".
 * Finds every wanted ISIN in one regex pass over the ~1.5 MB file instead of splitting all ~15k
 * lines (6 ms) or one indexOf scan per ISIN (7.6 ms for 30); the pass measured 0.4 ms warm in Node,
 * keeping the step well inside a Worker step's 10 ms CPU.
 */
export function parseAmfiNavAll(text: string, wantedIsins: ReadonlySet<string>): Map<string, AmfiScheme> {
  const header = text.slice(0, text.indexOf("\n")).split(";").map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.findIndex((h) => h.startsWith(name));
  const [codeCol, growthCol, nameCol, navCol, dateCol] = [col("scheme code"), col("isin div payout"), col("scheme name"), col("net asset value"), col("date")];
  if ([codeCol, growthCol, nameCol, navCol].some((i) => i < 0)) throw new Error("AMFI NAVAll: unexpected header");

  const isins = [...wantedIsins].filter((isin) => ISIN_PATTERN.test(isin));
  const firstAt = new Map<string, number>();
  if (isins.length > 0) {
    for (const match of text.matchAll(new RegExp(`;(${isins.join("|")});`, "g"))) {
      const isin = match[1] as string;
      if (!firstAt.has(isin)) firstAt.set(isin, match.index);
    }
  }
  const found = new Map<string, AmfiScheme>();
  for (const [isin, at] of firstAt) {
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const lineEnd = text.indexOf("\n", at);
    const cells = text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).replace(/\r$/, "").split(";");
    const sectionLine = sectionHeaderAbove(text, lineStart);
    const nav = Number(cells[navCol]);
    const dateText = dateCol >= 0 ? cells[dateCol] : undefined;
    found.set(isin, {
      schemeCode: (cells[codeCol] ?? "").trim(),
      name: (cells[nameCol] ?? "").trim(),
      category: /\((.+)\)\s*$/.exec(sectionLine)?.[1]?.trim() ?? null,
      nav: Number.isFinite(nav) && nav > 0 ? nav : null,
      date: dateText?.trim() ? parseNavDate(dateText) : null,
    });
  }
  return found;
}

// ISO 6166: 12 upper-case letters and digits. Anything else never reaches the regex.
const ISIN_PATTERN = /^[A-Z0-9]{12}$/;
const SECTION_PREFIXES = ["Open Ended Schemes(", "Close Ended Schemes(", "Interval Fund Schemes("];
const SECTION_MARKER = "Schemes(";

/**
 * Nearest section header above a line. Walks back from the line to the closest "Schemes(" and checks
 * it starts a header line, so the cost is the distance to that header, not to the file start
 * (lastIndexOf per prefix scanned back to the start for prefixes absent above).
 */
function sectionHeaderAbove(text: string, lineStart: number): string {
  let at = text.lastIndexOf(SECTION_MARKER, lineStart);
  while (at >= 0) {
    const headerStart = text.lastIndexOf("\n", at) + 1;
    const headerEnd = text.indexOf("\n", at);
    const header = text.slice(headerStart, headerEnd < 0 ? undefined : headerEnd).trim();
    if (SECTION_PREFIXES.some((prefix) => header.startsWith(prefix))) return header;
    at = headerStart === 0 ? -1 : text.lastIndexOf(SECTION_MARKER, headerStart - 1);
  }
  return "";
}

/** Debt in a passive fund's scheme name: index funds, FoFs and ETFs have no debt word in their SEBI category. */
const DEBT_NAME = /\b(gilt|g-?sec|sdl|bonds?|debt|liquid|money market|treasury|t-?bills?|overnight|crisil ibx|target maturity)\b/i;
/** Foreign shares in a passive fund's scheme name: not equity-oriented for tax. */
const FOREIGN_NAME = /\b(nasdaq|s&p 500|nyse|fang|hang seng|global|international|world|overseas|us)\b/i;

/** SEBI category text → our asset class. Gold ETFs and gold FoFs are gold; debt index funds and FoFs are debt; FoF overseas is equity. */
export function assetClassForCategory(category: string, schemeName = ""): "equity" | "debt" | "hybrid" | "gold" | "other" {
  const text = `${category} ${schemeName}`.toLowerCase();
  const c = category.toLowerCase();
  if (/\bgold\b/.test(text)) return "gold";
  if (/debt|income|gilt|liquid|money market|overnight|bond|duration/.test(c)) return "debt";
  if (/index|fof|etf/.test(c) && DEBT_NAME.test(schemeName)) return "debt";
  if (/hybrid|balanced|arbitrage|asset allocation/.test(c)) return "hybrid";
  if (/equity|index|elss|etf|growth|fof|overseas/.test(c)) return "equity";
  return "other";
}

/** How a fund's gains are taxed: "equity" only for equity-oriented funds (65%+ in Indian shares); "debt" for funds 65%+ in
 * debt (always slab); "other" for the rest (FoFs, gold, multi-asset): slab until 24 months, then 12.5% with no allowance.
 * ⚠ Balanced advantage funds are taken as equity-oriented and multi-asset funds as not: most are, check the scheme's own. */
export function taxClassForCategory(category: string, schemeName = ""): "equity" | "debt" | "other" {
  const asset = assetClassForCategory(category, schemeName);
  const c = category.toLowerCase();
  if (asset === "debt" || /conservative hybrid/.test(c)) return "debt";
  if (asset === "hybrid") return /arbitrage|aggressive hybrid|balanced advantage|dynamic asset allocation|equity savings/.test(c) ? "equity" : "other";
  if (asset === "equity") return /fof/.test(c) || (/index|etf/.test(c) && FOREIGN_NAME.test(schemeName)) ? "other" : "equity";
  return "other";
}

export function parseYahooChart(json: unknown): Quote {
  const body = json as {
    chart?: { result?: { meta?: { regularMarketPrice?: number; currency?: string; regularMarketTime?: number; gmtoffset?: number } }[]; error?: unknown };
  };
  const meta = body.chart?.result?.[0]?.meta;
  if (!meta?.regularMarketTime || !meta.currency) throw new Error("Yahoo: no quote in response");
  const localMs = (meta.regularMarketTime + (meta.gmtoffset ?? 0)) * 1000;
  return {
    price: positiveNumber(meta.regularMarketPrice, "Yahoo price"),
    date: new Date(localMs).toISOString().slice(0, 10),
    currency: meta.currency,
  };
}

export function parseFrankfurter(json: unknown, quote: string): { rate: number; date: string } {
  const body = json as { date?: string; rates?: Record<string, number> };
  if (!body.date || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) throw new Error("Frankfurter: no date");
  return { rate: positiveNumber(body.rates?.[quote], "Frankfurter rate"), date: body.date };
}

export function parseCoinGecko(json: unknown, id: string, vsCurrency: string): Quote {
  const entry = (json as Record<string, Record<string, number> | undefined>)[id];
  if (!entry) throw new Error(`CoinGecko: ${id} missing`);
  const updated = entry.last_updated_at;
  return {
    price: positiveNumber(entry[vsCurrency], "CoinGecko price"),
    date: istDate(updated ? new Date(updated * 1000) : new Date()),
    currency: vsCurrency.toUpperCase(),
  };
}

export const TROY_OUNCE_GRAMS = 31.1034768;

/**
 * INR per gram of pure gold from COMEX futures (USD/oz) and USD/INR. ⚠ Leaves out Indian import duty
 * and GST, so it reads below the local jeweller rate; no free source for that rate was found.
 */
export function goldInrPerGram(usdPerOunce: number, inrPerUsd: number): number {
  return (usdPerOunce * inrPerUsd) / TROY_OUNCE_GRAMS;
}

// ── Daily history ───────────────────────────────────────────────

export interface PricePoint {
  date: string;
  value: number;
}

const ascending = (points: PricePoint[]) => points.filter((p) => Number.isFinite(p.value) && p.value > 0).sort((a, b) => a.date.localeCompare(b.date));

/** mfapi's full scheme history: `data` newest first, dates as dd-mm-yyyy. */
export function parseMfapiHistory(json: unknown): PricePoint[] {
  const data = (json as { data?: { date?: string; nav?: string }[] }).data;
  if (!Array.isArray(data)) throw new Error("mfapi: no history");
  return ascending(
    data.flatMap((d) => {
      const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(d.date ?? "");
      return m ? [{ date: `${m[3]}-${m[2]}-${m[1]}`, value: Number(d.nav) }] : [];
    }),
  );
}

/** Yahoo's daily closes, dated in the exchange's own time zone; days with no close are skipped. */
export function parseYahooHistory(json: unknown): PricePoint[] {
  const result = (json as { chart?: { result?: { meta?: { gmtoffset?: number }; timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } }).chart?.result?.[0];
  const times = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!times || !closes) throw new Error("Yahoo: no history");
  const offset = result.meta?.gmtoffset ?? 0;
  return ascending(times.flatMap((t, i) => (closes[i] == null ? [] : [{ date: new Date((t + offset) * 1000).toISOString().slice(0, 10), value: closes[i]! }])));
}

export interface PriceEvents {
  /** Money per unit, as paid on the day. */
  dividends: PricePoint[];
  /** New units per old unit. */
  splits: PricePoint[];
}

/** New units per old unit over every split after `date`: what Yahoo has since divided that day's price and dividend by. */
const splitsAfter = (splits: readonly PricePoint[], date: string) => splits.reduce((r, s) => (s.date > date ? r * s.value : r), 1);

/** Dividends and splits in a Yahoo chart asked for with `events=div,split`; dividends put back to what was paid on the day. */
export function parseYahooEvents(json: unknown): PriceEvents {
  type Event = { date?: number; amount?: number; numerator?: number; denominator?: number };
  const result = (json as { chart?: { result?: { meta?: { gmtoffset?: number }; events?: { dividends?: Record<string, Event>; splits?: Record<string, Event> } }[] } }).chart?.result?.[0];
  const offset = result?.meta?.gmtoffset ?? 0;
  const points = (events: Record<string, Event> | undefined, value: (e: Event) => number) =>
    ascending(Object.values(events ?? {}).flatMap((e) => (e.date === undefined ? [] : [{ date: new Date((e.date + offset) * 1000).toISOString().slice(0, 10), value: value(e) }])));
  const splits = points(result?.events?.splits, (e) => (e.numerator ?? Number.NaN) / (e.denominator ?? Number.NaN)).filter((s) => s.value !== 1);
  return { splits, dividends: points(result?.events?.dividends, (e) => e.amount ?? Number.NaN).map((d) => ({ ...d, value: d.value * splitsAfter(splits, d.date) })) };
}

/** Yahoo rewrites old closes after a split; this gives back the prices the units traded at on the day. */
export const asTraded = (points: readonly PricePoint[], splits: readonly PricePoint[]): PricePoint[] =>
  splits.length === 0 ? [...points] : points.map((p) => ({ ...p, value: p.value * splitsAfter(splits, p.date) }));

/** Frankfurter's time series: `rates` keyed by date. */
export function parseFrankfurterSeries(json: unknown, quote: string): PricePoint[] {
  const rates = (json as { rates?: Record<string, Record<string, number>> }).rates;
  if (!rates) throw new Error("Frankfurter: no series");
  return ascending(Object.entries(rates).map(([date, r]) => ({ date, value: r[quote] ?? Number.NaN })));
}
