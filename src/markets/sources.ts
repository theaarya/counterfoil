import { FRSB_RESET_MONTHS } from "../analysis/fixedincome";
import { fetchText, BROWSER_USER_AGENT, CLIENT_USER_AGENT, type Fetcher } from "../prices/sources";

// Keyless market sources for the Markets page, signals and news. Each was fetched from a
// Cloudflare Worker before building on it: NSE's public MCP server ✓, NSDL's daily FPI report ✓,
// NSE's participant open-interest file ✓, Tickertape's Market Mood Index ✓ (unofficial), Bing News RSS ✓
// (its feed terms allow personal, non-commercial feed-reader use), Economic Times markets RSS ✓, NSE announcements RSS ✓,
// Seeking Alpha's ticker feed ✓ (personal, non-commercial use; robots.txt allows /api/sa/), SEBI ✓, RBI ✓.
// Not used: Google News RSS (robots.txt disallows /rss/ for every crawler), and NSE's corporate action, board meeting
// and results feeds (they hold only the last 3 or 4 items, so a nightly read misses most).
// Refused from Cloudflare: BSE's API (403) and NSE's website FII/DII API (403 after one success; its terms also
// forbid automated collection), so daily domestic-institution flows are not collected.
// Parsers are pure and tested on captured shapes (test/markets.test.ts).

export type NewsEdition = "IN" | "US";

export const MARKET_URLS = {
  nseMcp: (server: NseServer) => `https://mcp.nseindia.in/${server}/mcp`,
  nsdlFpiDaily: "https://www.fpi.nsdl.co.in/web/Reports/Latest.aspx",
  /** ddmmyyyy of a trading day. */
  nseParticipantOi: (ddmmyyyy: string) => `https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_${ddmmyyyy}.csv`,
  tickertapeMmi: "https://api.tickertape.in/mmi/now",
  nseAnnouncementsRss: "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml",
  etMarketsRss: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
  /** Bing News, past week (interval "8"), in the Indian or US edition. */
  bingNews: (query: string, edition: NewsEdition) =>
    `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&qft=interval%3d%228%22&setlang=${edition === "US" ? "en-US&cc=US" : "en-IN&cc=IN"}`,
  /** Seeking Alpha's feed for one US ticker: its news (guid "MarketCurrent") and analysis articles (guid "Article"). */
  seekingAlpha: (ticker: string) => `https://seekingalpha.com/api/sa/combined/${encodeURIComponent(ticker)}.xml`,
  /** SEBI: mutual funds' trades on the exchanges for the latest reported day (custodian reports, about 3 days behind). */
  sebiMfDaily: "https://www.sebi.gov.in/sebiweb/other/OtherAction.do?doMfd=yes&type=1",
  /** RBI's home page: policy rates, bank deposit rates, T-bill cut-offs and G-sec yields in its "Current Rates" box. */
  rbiHome: "https://www.rbi.org.in/home.aspx",
  /** National Savings Institute: small savings rates by quarter (post office deposits, NSC, KVP, PPF, SSY, SCSS, MIS). */
  nsiSmallSavings: "https://www.nsiindia.gov.in/InternalPage.aspx?Id_Pk=132",
  yahooChartRange: (ticker: string, range: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1d&events=div%2Csplit`,
} as const;

export type NseServer = "bhavcopy/cm" | "cmmkt";

// NSE's server also lists an admin tool (force_gc); only these read tools are ever called.
const NSE_READ_TOOLS = new Set(["get_index_snapshot", "get_index_history", "get_market_mood", "get_index_valuation", "get_market_breadth"]);

/** One NSE MCP tool call (plain JSON-RPC over HTTP, no session); returns the tool's JSON payload. */
export async function callNse(fetcher: Fetcher, tool: string, args: Record<string, unknown>, server: NseServer = "bhavcopy/cm"): Promise<unknown> {
  if (!NSE_READ_TOOLS.has(tool)) throw new Error(`NSE tool not allowed: ${tool}`);
  const body = await fetchText(fetcher, MARKET_URLS.nseMcp(server), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
  });
  // The server answers plain JSON; a streamable-HTTP reply would carry it on a `data:` line.
  const json = JSON.parse(body.trimStart().startsWith("{") ? body : (/^data: (.*)$/m.exec(body)?.[1] ?? "null")) as {
    result?: { isError?: boolean; content?: { type: string; text?: string }[] };
    error?: { message?: string };
  };
  if (json.error) throw new Error(`NSE ${tool}: ${json.error.message ?? "error"}`);
  const text = json.result?.content?.find((c) => c.type === "text")?.text;
  if (json.result?.isError || text === undefined) throw new Error(`NSE ${tool}: ${text?.slice(0, 120) ?? "no result"}`);
  const payload = JSON.parse(text) as { error?: string };
  if (payload && typeof payload === "object" && typeof payload.error === "string") throw new Error(`NSE ${tool}: ${payload.error.slice(0, 120)}`);
  return payload;
}

export interface IndexDay {
  name: string;
  date: string;
  close: number;
  pe: number | null;
  pb: number | null;
  divYield: number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

function indexRow(r: Record<string, unknown>, fallbackDate?: string): IndexDay | null {
  const close = num(r.close);
  const date = typeof r.date === "string" ? r.date : fallbackDate;
  const name = typeof r.indexName === "string" ? r.indexName : null;
  if (close === null || close <= 0 || !date || !name) return null;
  return { name, date, close, pe: num(r.pe), pb: num(r.pb), divYield: num(r.divYield) };
}

/** get_index_snapshot → one day's row per index. */
export function parseIndexSnapshot(json: unknown): IndexDay[] {
  const body = json as { date?: string; indices?: Record<string, unknown>[] };
  if (!Array.isArray(body.indices)) throw new Error("NSE snapshot: no indices");
  return body.indices.flatMap((r) => indexRow(r, body.date) ?? []);
}

/** get_index_history → the chunk's daily rows and the end date for the next (older) chunk. */
export function parseIndexHistory(json: unknown): { days: IndexDay[]; nextEndDate: string | null } {
  const body = json as { index?: string; data?: Record<string, unknown>[]; next_end_date?: string };
  if (!Array.isArray(body.data)) throw new Error("NSE history: no data");
  return { days: body.data.flatMap((r) => indexRow({ indexName: body.index, ...r }) ?? []), nextEndDate: body.next_end_date ?? null };
}

export interface MarketMood {
  date: string;
  vix: number | null;
  vixPercentile1y: number | null;
  stocksUp: number | null;
  stocksDown: number | null;
  indicesUpShare: number | null;
}

/** get_market_mood → India VIX and breadth. */
export function parseMarketMood(json: unknown): MarketMood {
  const b = json as {
    date?: string;
    india_vix?: { level?: number; range?: { percentile?: number } };
    stock_breadth?: { up?: number; down?: number };
    index_breadth?: { up_pct?: number };
  };
  if (!b.date) throw new Error("NSE mood: no date");
  return {
    date: b.date,
    vix: num(b.india_vix?.level),
    vixPercentile1y: num(b.india_vix?.range?.percentile),
    stocksUp: num(b.stock_breadth?.up),
    stocksDown: num(b.stock_breadth?.down),
    indicesUpShare: b.index_breadth?.up_pct === undefined ? null : (num(b.index_breadth.up_pct) ?? 0) / 100,
  };
}

export interface Valuation {
  date: string;
  pe: number | null;
  pePercentile: number | null;
  peMedian: number | null;
  pb: number | null;
  pbPercentile: number | null;
  divYield: number | null;
  windowFrom: string | null;
}

/** get_index_valuation → P/E and P/B now and where they sit in the look-back window. */
export function parseValuation(json: unknown): Valuation {
  const b = json as {
    date?: string;
    window_from?: string;
    pe?: { current?: number; percentile?: number; median?: number };
    pb?: { current?: number; percentile?: number };
    div_yield_pct?: { current?: number };
  };
  if (!b.date) throw new Error("NSE valuation: no date");
  return {
    date: b.date,
    pe: num(b.pe?.current),
    pePercentile: num(b.pe?.percentile),
    peMedian: num(b.pe?.median),
    pb: num(b.pb?.current),
    pbPercentile: num(b.pb?.percentile),
    divYield: num(b.div_yield_pct?.current),
    windowFrom: b.window_from ?? null,
  };
}

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
/** "11-Dec-2026" → "2026-12-11". */
function dmyDate(text: string): string | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(text.trim());
  const mm = m ? MONTHS[(m[2] as string).toLowerCase()] : undefined;
  return m && mm ? `${m[3]}-${mm}-${(m[1] as string).padStart(2, "0")}` : null;
}

const cellText = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
/** "(2.97)" → -2.97; "5,890.70" → 5890.7. */
const crore = (text: string): number | null => {
  const negative = /^\(.*\)$/.test(text);
  const n = Number(text.replace(/[(),]/g, ""));
  return Number.isFinite(n) && text !== "" ? (negative ? -n : n) : null;
};

export interface FpiDay {
  date: string;
  /** Net investment, ₹ crore: equity (exchange + primary) and debt (all routes). */
  equityCr: number;
  debtCr: number | null;
}

/** NSDL's "Daily Trends in FPI Investments": the reporting date and the Equity and Debt sub-totals. */
export function parseNsdlFpi(html: string): FpiDay {
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...(m[1] as string).matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cellText(c[1] as string)).filter((c) => c !== ""));
  let date: string | null = null;
  let section = "";
  let equityCr: number | null = null;
  let debtCr: number | null = null;
  for (const cells of rows) {
    const d = cells[0] ? dmyDate(cells[0]) : null;
    if (d && cells[1] && !date) date = d;
    if (d && cells[1]) section = cells[1];
    else if (cells[0] && /^(Equity|Debt|Hybrid|Mutual Funds|AIFs)/i.test(cells[0]) && cells.length >= 5) section = cells[0];
    if (cells[0] === "Sub-total" || cells.at(-5) === "Sub-total") {
      // Sub-total rows: gross purchases, gross sales, net (₹ crore), net (US$ million).
      const net = crore(cells.at(-2) ?? "");
      if (/^Equity/i.test(section) && equityCr === null) equityCr = net;
      if (/^Debt/i.test(section)) debtCr = (debtCr ?? 0) + (net ?? 0);
    }
  }
  if (!date || equityCr === null) throw new Error("NSDL FPI: report not found");
  return { date, equityCr, debtCr };
}

export interface MfDay {
  date: string;
  /** Mutual funds' net investment through the exchanges, ₹ crore. */
  equityCr: number;
  debtCr: number | null;
}

/** SEBI's daily MF trading table: date ("07 Dec, 2026"), then an Equity and a Debt row of gross buys, gross sales, net. */
export function parseSebiMfDaily(html: string): MfDay {
  const table = /<table[\s\S]*?<\/table>/i.exec(html)?.[0] ?? "";
  const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...(m[1] as string).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => cellText(c[1] as string)));
  let date: string | null = null;
  let equityCr: number | null = null;
  let debtCr: number | null = null;
  for (const cells of rows) {
    if (cells.length === 5) date ??= dmyDate((cells[0] as string).replace(/,/g, "").replace(/\s+/g, "-"));
    const kind = cells.at(-4);
    if (kind === "Equity") equityCr = crore(cells.at(-1) ?? "");
    if (kind === "Debt") debtCr = crore(cells.at(-1) ?? "");
  }
  if (!date || equityCr === null) throw new Error("SEBI MF daily: table not found");
  return { date, equityCr, debtCr };
}

export interface RbiRates {
  /** The date RBI gives for its G-sec yields ("as on December 10, 2026"). */
  date: string;
  repo: number | null;
  /** Banks' savings deposit rate, % (the low end when RBI gives a range). */
  savings: number | null;
  /** Banks' term deposit rates for over a year, lowest and highest, %. */
  bankDepositLow: number | null;
  bankDepositHigh: number | null;
  tbill91: number | null;
  tbill182: number | null;
  tbill364: number | null;
  /** Yield on each G-sec RBI lists, by maturity year, %. */
  gsecs: { year: number; yield: number }[];
}

const LONG_MONTHS: Record<string, string> = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };

/** RBI's "Current Rates" box, read from the page's text (labels then ": 6.00%"). */
export function parseRbiRates(html: string): RbiRates {
  const text = cellText(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "));
  const rate = (label: string) => {
    const m = new RegExp(`${label}\\s*:\\s*([\\d.]+)\\s*%`, "i").exec(text);
    return m ? Number(m[1]) : null;
  };
  const deposit = /Term Deposit Rate\s*>\s*1 Year\s*:\s*([\d.]+)%\s*-\s*([\d.]+)%/i.exec(text);
  const gsecs = [...text.matchAll(/[\d.]+% GS (\d{4})\s*:\s*([\d.]+)%/g)].map((m) => ({ year: Number(m[1]), yield: Number(m[2]) }));
  const asOn = /Government Securities Market[\s\S]*?as on\s+([A-Za-z]+) (\d{1,2}), (\d{4})/i.exec(text);
  const mm = asOn ? LONG_MONTHS[(asOn[1] as string).toLowerCase()] : undefined;
  if (!asOn || !mm || gsecs.length === 0) throw new Error("RBI: current rates not found");
  return {
    date: `${asOn[3]}-${mm}-${(asOn[2] as string).padStart(2, "0")}`,
    repo: rate("Policy Repo Rate"),
    savings: rate("Savings Deposit Rate"),
    bankDepositLow: deposit ? Number(deposit[1]) : null,
    bankDepositHigh: deposit ? Number(deposit[2]) : null,
    tbill91: rate("91 day T-bills"),
    tbill182: rate("182 day T-bills"),
    tbill364: rate("364 day T-bills"),
    gsecs,
  };
}

/** NSI's row names → the metric each rate is stored as. */
export const SMALL_SAVINGS: { label: RegExp; metric: string }[] = [
  { label: /^1 Year Time Deposit/i, metric: "ss_td_1y" },
  { label: /^2 Year Time Deposit/i, metric: "ss_td_2y" },
  { label: /^3 Year Time Deposit/i, metric: "ss_td_3y" },
  { label: /^5 Year Time Deposit/i, metric: "ss_td_5y" },
  { label: /Recurring Deposit/i, metric: "ss_rd_5y" },
  { label: /Senior Citizens/i, metric: "ss_scss" },
  { label: /Monthly Income/i, metric: "ss_mis" },
  { label: /National Savings Certificate/i, metric: "ss_nsc" },
  { label: /Public Provident Fund/i, metric: "ss_ppf" },
  { label: /Sukanya Samriddhi/i, metric: "ss_ssy" },
  { label: /Kisan Vikas Patra/i, metric: "ss_kvp" },
];

export interface SmallSavingsRates {
  /** First day of the quarter the rates are for. */
  quarterStart: string;
  rates: { metric: string; rate: number }[];
  /** The NSC rate RBI's floating rate bond goes by: the one of the last quarter it resets in. */
  bondNsc: { quarterStart: string; rate: number } | null;
}

const FY_QUARTER_MONTHS = ["04", "07", "10", "01"];

/** NSI's "Scheme Wise Interest Rate" table: two financial years by quarter; the newest filled column is the current quarter. */
export function parseNsiRates(html: string): SmallSavingsRates {
  const at = html.indexOf("Scheme Wise Interest Rate");
  const table = at < 0 ? "" : (/<table[\s\S]*?<\/table>/i.exec(html.slice(at))?.[0] ?? "");
  const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...(m[1] as string).matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cellText(c[1] as string)));
  const years = (rows[0] ?? []).map((c) => /^(\d{4})\s*-\s*\d{4}$/.exec(c)?.[1]).filter((y): y is string => y !== undefined);
  const found: { metric: string; values: number[]; last: number }[] = [];
  let bondNsc: SmallSavingsRates["bondNsc"] = null;
  const startOf = (at: number) => `${Number(years[Math.floor(at / 4)]) + (at % 4 === 3 ? 1 : 0)}-${FY_QUARTER_MONTHS[at % 4]}-01`;
  for (const cells of rows.slice(2)) {
    const metric = SMALL_SAVINGS.find((s) => s.label.test(cells[0] ?? ""))?.metric;
    const values = cells.slice(1).map((c) => Number.parseFloat(c));
    const last = values.findLastIndex((v) => Number.isFinite(v));
    if (!metric || last < 0) continue;
    found.push({ metric, values, last });
    const reset = metric === "ss_nsc" ? values.findLastIndex((v, i) => Number.isFinite(v) && FRSB_RESET_MONTHS.includes(FY_QUARTER_MONTHS[i % 4] as string)) : -1;
    if (reset >= 0) bondNsc = { quarterStart: startOf(reset), rate: values[reset] as number };
  }
  // A scheme whose cell for the newest quarter is still empty is left out: its older rate isn't this quarter's.
  const column = found.length > 0 ? Math.max(...found.map((f) => f.last)) : null;
  const rates = found.filter((f) => f.last === column).map((f) => ({ metric: f.metric, rate: f.values[f.last] as number }));
  if (column === null || !years[Math.floor(column / 4)] || rates.length < SMALL_SAVINGS.length - 2) throw new Error("NSI: small savings table not found");
  return { quarterStart: startOf(column), rates, bondNsc };
}

/** Capital Friends' open mutual fund data (CC BY 4.0): every scheme's holdings from the fund houses' monthly disclosures. */
const CAPITAL_FRIENDS = "https://jagadeeshkmanne.github.io/capital-friends-india-mf-data/v1";
export const FUND_DATA = {
  index: `${CAPITAL_FRIENDS}/index.json`,
  /** AMFI scheme code → scheme id, about 500 KB: searched as text for the few codes needed, never parsed whole. */
  amfiCodes: `${CAPITAL_FRIENDS}/latest/amfi-codes.json`,
  /** Fund or ETF ISIN → AMFI scheme code, about 420 KB, searched the same way (ETFs have no AMFI code of ours). */
  fundIsins: `${CAPITAL_FRIENDS}/latest/fund-isins.json`,
  scheme: (id: string) => `${CAPITAL_FRIENDS}/latest/${id.split("/").map(encodeURIComponent).join("/")}.json`,
  credit: "Capital Friends (capitalfriends.in), CC BY 4.0",
};

/** The newest month the dataset covers ("2026-11"). */
export function parseFundDataMonth(json: unknown): string {
  const months = (json as { months?: { month?: string }[] }).months ?? [];
  const latest = months.map((m) => m.month ?? "").filter((m) => /^\d{4}-\d{2}$/.test(m)).sort().at(-1);
  if (!latest) throw new Error("Capital Friends: no month in index");
  return latest;
}

/** One value out of a large flat JSON map, by key, without parsing the whole file. */
export function lookupInJsonMap(text: string, key: string): string | null {
  const m = new RegExp(`"${key.replace(/[^A-Za-z0-9]/g, "")}"\\s*:\\s*"?([^",}]+)"?`).exec(text);
  return m ? (m[1] as string).trim() : null;
}

export interface FundPortfolio {
  month: string;
  equityIndia: number | null;
  equityAbroad: number | null;
  holdings: { isin: string; name: string; industry: string | null; asset: string; cap: string | null; weight: number }[];
}

/** A scheme file: holdings with ISINs only, a security listed twice summed. */
export function parseFundPortfolio(json: unknown): FundPortfolio {
  const f = json as { month?: string; assets?: { equityIndia?: number; equityAbroad?: number }; holdings?: { isin?: string; name?: string; industry?: string; asset?: string; cap?: string; weight?: number }[] };
  if (!f.month || !Array.isArray(f.holdings)) throw new Error("Capital Friends: scheme file without holdings");
  const byIsin = new Map<string, FundPortfolio["holdings"][number]>();
  for (const h of f.holdings) {
    if (!h.isin || !h.name || typeof h.weight !== "number" || !Number.isFinite(h.weight)) continue;
    const seen = byIsin.get(h.isin);
    if (seen) seen.weight += h.weight;
    else byIsin.set(h.isin, { isin: h.isin, name: h.name, industry: h.industry ?? null, asset: h.asset ?? "Other", cap: h.cap ?? null, weight: h.weight });
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return { month: f.month, equityIndia: num(f.assets?.equityIndia), equityAbroad: num(f.assets?.equityAbroad), holdings: [...byIsin.values()] };
}

export interface ParticipantOi {
  /** Share of each participant's index-futures contracts that are long, 0 to 1. */
  fiiIndexFuturesLong: number;
  clientIndexFuturesLong: number;
  proIndexFuturesLong: number;
}

/** NSE's participant-wise open interest CSV: index-futures long and short per participant. */
export function parseParticipantOi(csv: string): ParticipantOi {
  const lines = csv.split(/\r?\n/).map((l) => l.split(",").map((c) => c.replace(/"/g, "").trim()));
  const header = lines.find((l) => l[0] === "Client Type");
  if (!header) throw new Error("participant OI: no header");
  const longCol = header.findIndex((h) => /^Future Index Long$/i.test(h));
  const shortCol = header.findIndex((h) => /^Future Index Short$/i.test(h));
  const share = (who: string) => {
    const row = lines.find((l) => l[0] === who);
    const long = Number(row?.[longCol]);
    const short = Number(row?.[shortCol]);
    if (!row || !Number.isFinite(long) || !Number.isFinite(short) || long + short === 0) throw new Error(`participant OI: no ${who} row`);
    return long / (long + short);
  };
  return { fiiIndexFuturesLong: share("FII"), clientIndexFuturesLong: share("Client"), proIndexFuturesLong: share("Pro") };
}

/** Tickertape's Market Mood Index (0 extreme fear … 100 extreme greed) and its date. */
export function parseMmi(json: unknown): { date: string; value: number } {
  const d = (json as { data?: { date?: string; currentValue?: number; indicator?: number } }).data;
  const value = num(d?.currentValue ?? d?.indicator);
  if (!d?.date || value === null) throw new Error("MMI: no value");
  return { date: d.date.slice(0, 10), value };
}

/** The earlier readings it names beside today's: the day before, a week, a month and a year ago. */
export function parseMmiPast(json: unknown): { date: string; value: number }[] {
  const d = (json as { data?: Record<string, { date?: string; indicator?: number } | undefined> }).data ?? {};
  return ["lastDay", "lastWeek", "lastMonth", "lastYear"].flatMap((k) => {
    const value = num(d[k]?.indicator);
    const date = d[k]?.date;
    return date && value !== null ? [{ date: date.slice(0, 10), value }] : [];
  });
}

export interface FeedItem {
  title: string;
  url: string;
  publisher: string | null;
  /** UTC ISO */
  publishedAt: string;
  description: string | null;
  guid: string | null;
}

const decodeXml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    // Numeric references, including ones a feed escaped twice ("&amp;#x2019;").
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/<[^>]+>/g, "")
    .trim();
const tag = (item: string, name: string) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(item);
  return m ? decodeXml(m[1] as string) : null;
};

/** RSS pubDate: RFC 822 ("Sat, 12 Dec 2026 13:29:50 GMT") or NSE's IST "12-Dec-2026 18:46:10". */
export function feedDate(text: string): string | null {
  const nse = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(text.trim());
  if (nse) {
    const date = dmyDate(`${nse[1]}-${nse[2]}-${nse[3]}`);
    return date ? new Date(`${date}T${nse[4]}:${nse[5]}:${nse[6]}+05:30`).toISOString() : null;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A Bing News link wraps the publisher's in its `url` parameter; that one is kept. */
function publisherUrl(link: string): string {
  if (!/^https?:\/\/www\.bing\.com\/news\/apiclick\.aspx/i.test(link)) return link;
  return new URL(link).searchParams.get("url") ?? link;
}

/** Items of an RSS 2.0 feed. Bing names the publisher in News:Source; a title ending " - Publisher" loses that part. */
export function parseRss(xml: string): FeedItem[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].flatMap((m) => {
    const item = m[1] as string;
    const rawTitle = tag(item, "title");
    const link = tag(item, "link");
    const publishedAt = feedDate(tag(item, "pubDate") ?? "");
    if (!rawTitle || !link || !publishedAt) return [];
    const url = publisherUrl(link);
    const source = tag(item, "source") ?? tag(item, "News:Source");
    const suffix = source && rawTitle.endsWith(` - ${source}`) ? source : null;
    return [{ title: suffix ? rawTitle.slice(0, -(suffix.length + 3)) : rawTitle, url, publisher: source, publishedAt, description: tag(item, "description"), guid: tag(item, "guid") }];
  });
}

/** A company's name without "Limited"/"Ltd" and punctuation, lower-cased, for matching exchange filings. */
export const companyKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/\b(limited|ltd)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export const fetchMarketText = (fetcher: Fetcher, url: string, browser = false, timeoutMs?: number) =>
  fetchText(fetcher, url, { headers: { "User-Agent": browser ? BROWSER_USER_AGENT : CLIENT_USER_AGENT } }, timeoutMs);
