import { currentMix, sleeveOf, type HoldingFact, type Mix } from "../analysis/advice";
import type { CheckFacts } from "../analysis/check";
import { fundStats, maxDrawdown } from "../analysis/fundstats";
import type { Point } from "../analysis/indicators";
import { pairOverlaps, type HeldFund, type Pair } from "../analysis/overlap";
import { adjustUnitChanges } from "../lab/series";
import { addMonths, DAYS_PER_YEAR, daysBetween } from "../lib/dates";
import { BENCHMARK_FUNDS, benchmarkFor, INDEX_FUNDS, planOf, seriesKey } from "../markets/collect";
import { fetchMarketText, FUND_DATA, lookupInJsonMap, parseFundPortfolio } from "../markets/sources";
import { BROWSER_USER_AGENT, fetchJson, parseMfapiHistory, parseYahooHistory, SOURCE_URLS, type Fetcher } from "../prices/sources";
import { indexFor, rateFor, type parseSubject } from "./decisions";
import type { OverlapData } from "./markets";
import type { HoldingRow } from "./queries";

// "Before you buy": one fund's or share's record, fetched when asked, set beside what the family already holds.
// Only the fund code or the exchange symbol goes out; never an amount, a name or a holding.

const HISTORY_YEARS = 8;
const MAX_FUNDS_LISTED = 15;
const MFAPI_SEARCH = (q: string) => `https://api.mfapi.in/mf/search?q=${encodeURIComponent(q)}`;

export interface FundHit {
  code: string;
  name: string;
}

/** Funds whose name has every word asked for: growth options only, direct plans first. */
export async function searchFunds(fetcher: Fetcher, q: string): Promise<FundHit[]> {
  const rows = (await fetchJson(fetcher, MFAPI_SEARCH(q))) as { schemeCode?: number; schemeName?: string }[];
  if (!Array.isArray(rows)) return [];
  return rows
    .flatMap((r) => (r.schemeCode && r.schemeName ? [{ code: String(r.schemeCode), name: r.schemeName }] : []))
    .filter((r) => !/\b(idcw|dividend|payout|reinvest\w*|bonus)\b/i.test(r.name))
    .sort((a, b) => Number(planOf(a.name) !== "direct") - Number(planOf(b.name) !== "direct"))
    .slice(0, MAX_FUNDS_LISTED);
}

export interface CheckResult {
  facts: CheckFacts;
  category: string | null;
  price: { value: number; currency: string; inr: number | null; date: string };
  /** The month of the portfolio the likeness figures read, for a fund. */
  holdingsMonth: string | null;
}

export interface CheckInput {
  subject: NonNullable<ReturnType<typeof parseSubject>>;
  amount: number;
  asOf: string;
  facts: readonly HoldingFact[];
  holdings: readonly HoldingRow[];
  overlap: OverlapData;
  target: Mix | null;
}

const toPoints = (points: readonly { date: string; value: number }[]): Point[] => points.map((p) => ({ date: p.date, close: p.value }));

export async function checkBuy(db: D1Database, fetcher: Fetcher, input: CheckInput): Promise<CheckResult> {
  const { subject, asOf } = input;
  const from = addMonths(asOf, -12 * HISTORY_YEARS);
  const mf = subject.kind === "mf";
  const json = mf
    ? await fetchJson(fetcher, SOURCE_URLS.mfapiHistory(subject.key, from, asOf))
    : await fetchJson(fetcher, SOURCE_URLS.yahooChartBetween(subject.key, Date.parse(from) / 1000, Math.floor(Date.now() / 1000)), { headers: { "User-Agent": BROWSER_USER_AGENT } });
  const raw = mf ? parseMfapiHistory(json) : parseYahooHistory(json);
  if (raw.length === 0) throw new Error("no prices");
  // A fund's change of unit (₹10 to ₹1,000) is not a gain.
  const points = toPoints(mf ? adjustUnitChanges(raw).points : raw);
  const last = toPoints(raw).at(-1) as Point;
  const fundMeta = (json as { meta?: { scheme_name?: string; scheme_category?: string } }).meta;
  const listing = (json as { chart?: { result?: { meta?: { currency?: string; longName?: string; shortName?: string } }[] } }).chart?.result?.[0]?.meta;
  const name = (mf ? fundMeta?.scheme_name : (listing?.longName ?? listing?.shortName)) ?? subject.key;
  const category = fundMeta?.scheme_category ?? null;
  const currency = mf ? "INR" : (listing?.currency ?? "INR");

  // Against its own kind's index where that is stored, else the main one.
  const own = mf ? benchmarkFor(category, name) : null;
  const main = mf ? "Nifty 50" : indexFor(subject.subject);
  const candidates: [string, string][] = [...(own ? (BENCHMARK_FUNDS[own] ?? []).filter((c) => c !== subject.key).map((c): [string, string] => [own, c]) : []), [main, INDEX_FUNDS[main] as string]];
  const stored = await db.batch<{ date: string; close: number }>(candidates.map(([, code]) => db.prepare("SELECT as_of AS date, close FROM series_daily WHERE series = ? AND as_of >= ? ORDER BY as_of").bind(seriesKey.mfapi(code), from)));
  const at = Math.max(0, stored.findIndex((r) => r.results.length > 0));
  const indexName = (candidates[at] as [string, string])[0];
  const rate = await rateFor(db, currency);
  const stats = fundStats(points, stored[at]?.results ?? null, null, last.date);
  const years = daysBetween((points[0] as Point).date, last.date) / DAYS_PER_YEAR;
  const fall = maxDrawdown(points, (points[0] as Point).date);

  const heldIds = new Set(input.facts.map((f) => f.instrumentId));
  const { results: same } = await db
    .prepare("SELECT id, isin FROM instruments WHERE (?1 = 1 AND amfi_code = ?2) OR (?1 = 0 AND (ticker = ?2 OR (ticker IS NULL AND symbol = ?2)))")
    .bind(mf ? 1 : 0, subject.key)
    .all<{ id: number; isin: string | null }>();
  const mine = same.filter((s) => heldIds.has(s.id));
  const held = input.facts.filter((f) => mine.some((m) => m.id === f.instrumentId)).reduce((s, f) => s + f.value, 0);

  const funds: HeldFund[] = input.facts
    .filter((f) => (f.kind === "mf" || f.kind === "etf") && !mine.some((m) => m.id === f.instrumentId))
    .map((f) => ({ id: f.instrumentId, name: f.name, value: f.value, holdings: input.overlap.holdings.filter((h) => h.id === f.instrumentId) }));
  let pairs: Pair[] = [];
  let holdingsMonth: string | null = null;
  if (mf) {
    const portfolio = await fundPortfolio(fetcher, subject.key).catch(() => null);
    if (portfolio) {
      holdingsMonth = portfolio.month;
      // Only the pairs with the fund asked about, named first.
      pairs = funds.flatMap((f) => pairOverlaps([{ id: 0, name, value: 0, holdings: portfolio.holdings }, f])).sort((a, b) => b.overlap - a.overlap);
    }
  }
  const isins = new Set(same.flatMap((s) => (s.isin ? [s.isin] : [])));
  const listedName = name.toLowerCase().replace(/\s+(limited|ltd\.?)$/, "");
  const throughFunds = mf ? 0 : funds.reduce((s, f) => s + f.holdings.filter((h) => isins.has(h.isin) || h.name.toLowerCase().replace(/\s+(limited|ltd\.?)$/, "") === listedName).reduce((n, h) => n + (f.value * h.weight) / 100, 0), 0);

  const assetClass = /gold/i.test(`${name} ${category ?? ""}`) ? "gold" : mf && /debt|liquid|gilt|bond|overnight|money market/i.test(`${category ?? ""}`) ? "debt" : "equity";
  const candidate = { kind: mf ? "mf" : "stock", assetClass, currency: mf && /\b(us|s&p 500|nasdaq)\b/i.test(name) ? "USD" : currency };
  const sleeve = sleeveOf(candidate);
  const mixAfter = input.amount > 0 && sleeve ? currentMix([...input.facts, { instrumentId: 0, name, ...candidate, value: input.amount, fund: null }]).mix : null;
  return {
    facts: {
      name,
      kind: mf ? "mf" : "stock",
      plan: mf ? planOf(name) : null,
      indexName,
      stats,
      years,
      worstFall: fall === null || fall === 0 ? null : { share: fall, years: Math.max(1, Math.round(years)) },
      held,
      amount: input.amount,
      investments: input.facts.reduce((s, f) => s + Math.max(0, f.value), 0),
      pairs,
      throughFunds,
      sleeve,
      mixAfter,
      target: input.target,
    },
    category,
    price: { value: last.close, currency, inr: rate === null ? null : last.close * rate, date: last.date },
    holdingsMonth,
  };
}

async function fundPortfolio(fetcher: Fetcher, code: string) {
  const scheme = lookupInJsonMap(await fetchMarketText(fetcher, FUND_DATA.amfiCodes), code);
  return scheme ? parseFundPortfolio(await fetchJson(fetcher, FUND_DATA.scheme(scheme))) : null;
}
