import type { StepOutcome } from "../collector/steps";
import { heldInstruments, newsName, planOf, type HeldInstrument } from "../markets/collect";
import { INDMONEY_BATCH, type IndAnalystForecast, type IndFundDetails, type IndmoneyClient } from "./client";

// INDmoney market data for held funds and stocks → fund_facts and analyst_views. Holdings are matched to
// INDmoney's ids by name, exactly after plan words, "Fund" and "Limited" are dropped; anything unmatched is
// left without a row rather than guessed. ETFs and London listings have no analyst views and are skipped.

/** A name reduced for matching: lower case, letters and digits only, no plan words. */
export const matchKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(fund|direct|regular|plan|growth|option|limited|ltd)\b/g, " ")
    .replace(/[^a-z0-9]/g, "");

const percent = (value: number | null | undefined) => (value == null ? null : value / 100);

/** "1/18" → [1, 18]; "--" or anything else → nulls. */
export function parseRank(text: string | null | undefined): [number | null, number | null] {
  const m = /^(\d+)\/(\d+)$/.exec(text?.trim() ?? "");
  return m ? [Number(m[1]), Number(m[2])] : [null, null];
}

const chunks = <T>(items: T[]) => Array.from({ length: Math.ceil(items.length / INDMONEY_BATCH) }, (_, i) => items.slice(i * INDMONEY_BATCH, (i + 1) * INDMONEY_BATCH));

/** Our instrument → INDmoney id, for names INDmoney finds exactly. */
async function matchIds(client: IndmoneyClient, held: HeldInstrument[], filterType: "MF" | "IN_STOCKS"): Promise<Map<number, string>> {
  const matched = new Map<number, string>();
  for (const group of chunks(held)) {
    const candidates = await client.lookup(group.map((i) => newsName(i.name ?? i.symbol)), filterType);
    for (const i of group) {
      const key = matchKey(i.name ?? i.symbol);
      const hit = candidates.find((c) => matchKey(c.name) === key);
      if (hit) matched.set(i.id, hit.indKey);
    }
  }
  return matched;
}

export function fundFactsRow(instrumentId: number, details: IndFundDetails, asOf: string) {
  const d = details.data.fund_detail;
  const p = details.data.fund_performance;
  const [rank, count] = parseRank(p?.category_rank?.["3Y"]);
  // An unranked fund (index funds) reports its category average as 0.
  const categoryReturn = rank === null ? null : percent(p?.category_returns?.["3Y"]);
  return [
    instrumentId, String(details.fund_id), d.expense_ratio ?? null, d.category ?? null, rank, count, categoryReturn, d.benchmark_name ?? null,
    percent(p?.benchmark_returns?.["1Y"]), percent(p?.benchmark_returns?.["3Y"]), percent(p?.benchmark_returns?.["5Y"]), asOf,
  ];
}

export function analystRow(instrumentId: number, view: IndAnalystForecast, asOf: string) {
  const c = view?.consensus;
  if (!c?.num_analysts) return null;
  return [
    instrumentId, c.consensus ?? c.sentiment ?? null, c.num_analysts, percent(c.buy_per), percent(c.hold_per), percent(c.sell_per),
    percent(view?.target_price?.upside_per), asOf,
  ];
}

export async function syncIndmoneyMarket(db: D1Database, client: IndmoneyClient, asOf: string): Promise<StepOutcome> {
  const held = await heldInstruments(db);
  // INDmoney lists direct plans only, so a regular-plan holding would get the wrong expense ratio.
  const funds = held.filter((i) => i.kind === "mf" && planOf(`${i.name ?? ""} ${i.symbol}`) === "direct");
  const indianStocks = held.filter((i) => i.kind === "stock" && i.currency === "INR");
  const usStocks = held.filter((i) => i.kind === "stock" && i.currency === "USD" && !i.symbol.includes("~"));

  const fundIds = await matchIds(client, funds, "MF");
  const fundRows = [];
  for (const group of chunks([...fundIds])) {
    const byFundId = new Map((await client.fundDetails(group.map(([, key]) => key))).map((d) => [String(d.fund_id), d]));
    for (const [instrumentId, key] of group) {
      const details = byFundId.get(key);
      if (details) fundRows.push(fundFactsRow(instrumentId, details, asOf));
    }
  }

  const analystRows = [];
  const stockIds = await matchIds(client, indianStocks, "IN_STOCKS");
  for (const group of chunks([...stockIds])) {
    const views = await client.analystViews("IN", group.map(([, key]) => key));
    for (const [instrumentId, key] of group) analystRows.push(analystRow(instrumentId, views.get(key), asOf));
  }
  for (const group of chunks(usStocks)) {
    const views = await client.analystViews("US", group.map((i) => i.symbol));
    for (const i of group) analystRows.push(analystRow(i.id, views.get(i.symbol), asOf));
  }
  const analysts = analystRows.filter((r) => r !== null);

  await db.batch([
    db.prepare("DELETE FROM fund_facts"),
    ...fundRows.map((r) =>
      db
        .prepare(
          `INSERT INTO fund_facts (instrument_id, ind_key, expense_ratio, category, category_rank_3y, category_count_3y, category_return_3y,
             benchmark_name, benchmark_tri_1y, benchmark_tri_3y, benchmark_tri_5y, as_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(...r),
    ),
    db.prepare("DELETE FROM analyst_views"),
    ...analysts.map((r) =>
      db
        .prepare("INSERT INTO analyst_views (instrument_id, consensus, analysts, buy_share, hold_share, sell_share, target_upside, as_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(...r),
    ),
  ]);
  const unmatched = funds.length - fundRows.length + (indianStocks.length - stockIds.size);
  return {
    source: "indmoney_market",
    ok: true,
    rows: fundRows.length + analysts.length,
    ...(unmatched > 0 && { detail: `${unmatched} holding(s) not found on INDmoney` }),
  };
}
