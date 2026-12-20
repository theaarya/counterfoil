import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deriveGoldPrice,
  fetchFxRates,
  fetchPrice,
  listPriceTargets,
  recordSourceRuns,
  resolveMfSchemes,
} from "../src/collector/steps";
import { addDeposit, addGoldItem, addIou, ensureFixedHolding } from "../src/db/assets";
import { ensureAccount, ensurePeople, importBankStatement, importTradebook } from "../src/db/ingest";
import { parseSbiStatementGrid } from "../src/importers/sbi";
import { parseZerodhaTradebook } from "../src/importers/zerodha";
import type { Fetcher } from "../src/prices/sources";
import { fetchPriceHistory, fillHistoryDays, listHistoryPriceTargets, historyDays } from "../src/valuation/backfill";
import { rebuildLots, valuePortfolio } from "../src/valuation/run";
import { SBI_ROWS, SBI_SUMMARY, sbiGrid } from "./fixtures/sbi";
import { createTestDb } from "./helpers/d1";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const AS_OF = "2026-12-05";

// Fake network: synthetic responses in each source's real shape; Yahoo answers 429 as it can in practice.
const fakeFetch: Fetcher = async (url) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  if (url.includes("amfiindia")) {
    return new Response(
      [
        "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date",
        "Open Ended Schemes(Equity Scheme - Flexi Cap Fund)",
        "100001;INF000M01015;-;Sample Flexi Cap Fund - Direct Plan - Growth;Direct Plan;Growth Option;45.5;04-Dec-2026",
        "Open Ended Schemes(Debt Scheme - Liquid Fund)",
        "100002;INF000M01023;-;Sample Income Fund - Direct;Direct Plan;Growth Option;10.5;04-Dec-2026",
      ].join("\n"),
    );
  }
  if (url.includes("mfapi.in/mf/100001")) return json({ meta: { scheme_category: "Equity Scheme - Flexi Cap Fund" }, data: [{ date: "04-12-2026", nav: "45.50000" }], status: "SUCCESS" });
  if (url.includes("mfapi.in/mf/100002")) return json({ meta: {}, data: [{ date: "04-12-2026", nav: "10.50000" }], status: "SUCCESS" });
  if (url.includes("frankfurter")) return json({ amount: 1, base: "USD", date: "2026-12-04", rates: { INR: 90 } });
  if (url.includes("coingecko")) return json({ bitcoin: { inr: 5_000_000, last_updated_at: 1796400000 } });
  if (url.includes("yahoo")) return new Response("Too Many Requests", { status: 429 });
  return new Response("not found", { status: 404 });
};

async function seed(db: D1Database) {
  await ensurePeople(db, [{ id: "me", displayName: "Me" }, { id: "parent1", displayName: "Parent 1" }, { id: "parent2", displayName: "Parent 2" }]);
  await ensureAccount(db, { id: "zerodha", kind: "demat", platform: "Zerodha", label: "Zerodha", source: "tradebook", owners: [{ personId: "me", share: 1 }] });
  await ensureAccount(db, { id: "joint-bank", kind: "bank", platform: "Bank A", label: "Joint savings", source: "statement", owners: [{ personId: "parent1", share: 0.5 }, { personId: "parent2", share: 0.5 }] });
  await ensureAccount(db, { id: "crypto-1", kind: "crypto", platform: "Coin Exchange", label: "Coin Exchange", source: "manual", owners: [{ personId: "me", share: 1 }] });
  for (const file of ["zerodha-eq-fy24.csv", "zerodha-eq-fy25.csv", "zerodha-mf.csv"]) {
    await importTradebook(db, { accountId: "zerodha", trades: parseZerodhaTradebook(fixture(file)), fileSha256: null });
  }
  await importBankStatement(db, { accountId: "joint-bank", kind: "sbi_xlsx", statement: parseSbiStatementGrid(sbiGrid(SBI_ROWS, SBI_SUMMARY)), fileSha256: null });
  await ensureFixedHolding(db, {
    personId: "me", accountId: "crypto-1", label: "BTC", currency: "INR", quantity: 0.002, costMinor: 1_000_000, acquiredOn: "2026-01-01",
    instrument: { symbol: "BTC", name: "Bitcoin", kind: "crypto", assetClass: "crypto", currency: "INR", coingeckoId: "bitcoin" },
  });
}

describe("collector and valuation", () => {
  let db: D1Database;
  beforeEach(async () => {
    db = createTestDb();
    await seed(db);
  });

  it("matches a sale in one account against a buy another account of the same owner reports (an IPO allotment)", async () => {
    await ensureAccount(db, { id: "linked-demat", kind: "demat", platform: "Zerodha", label: "Linked demat", source: "linked", owners: [{ personId: "me", share: 1 }] });
    await ensureAccount(db, { id: "parent1-demat", kind: "demat", platform: "Zerodha", label: "Parent 1's demat", source: "manual", owners: [{ personId: "parent1", share: 1 }] });
    await db.prepare("INSERT INTO instruments (symbol, isin, kind, asset_class, currency) VALUES ('NEWCO', 'INE000N01014', 'stock', 'equity', 'INR')").run();
    const id = await db.prepare("SELECT id FROM instruments WHERE symbol = 'NEWCO'").first<number>("id");
    const trade = (account: string, kind: string, date: string, key: string) =>
      db
        .prepare("INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, price, amount_minor, currency, source, dedupe_key) VALUES (?, ?, ?, ?, 25, 400, 1000000, 'INR', 'manual', ?)")
        .bind(account, id, date, kind, key)
        .run();
    await trade("linked-demat", "buy", "2026-05-11", "allotment");
    await trade("zerodha", "sell", "2026-05-15", "listing-sale");
    // Parent 1's own units of the same stock are a separate holding: that buy can't cover my sale, and stays open.
    await trade("parent1-demat", "buy", "2026-05-11", "parent1-allotment");

    expect((await rebuildLots(db)).oversold).toBe(0);
    const lots = await db.prepare("SELECT account_id AS a, quantity_open AS q FROM lots WHERE instrument_id = ?").bind(id).all();
    expect(lots.results).toEqual([{ a: "parent1-demat", q: 25 }]);
    const gain = await db.prepare("SELECT account_id AS a, quantity AS q FROM realised_gains WHERE instrument_id = ?").bind(id).all();
    expect(gain.results).toEqual([{ a: "zerodha", q: 25 }]);
  });

  it("resolves a sell-exceeds-lots item once the missing buy is added, and reopens it if the buy no longer covers it", async () => {
    await db.prepare("INSERT INTO instruments (symbol, isin, kind, asset_class, currency) VALUES ('IPOCO', 'INE000I01019', 'stock', 'equity', 'INR')").run();
    const id = await db.prepare("SELECT id FROM instruments WHERE symbol = 'IPOCO'").first<number>("id");
    const trade = (kind: string, date: string, key: string) =>
      db
        .prepare("INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, price, amount_minor, currency, source, dedupe_key) VALUES ('zerodha', ?, ?, ?, 40, 50, 200000, 'INR', 'manual', ?)")
        .bind(id, date, kind, key)
        .run();
    await trade("sell", "2024-02-12", "ipo-sell");
    const status = () => db.prepare("SELECT resolved_at IS NOT NULL AS resolved FROM review_queue WHERE kind = 'sell_exceeds_lots'").all().then((r) => r.results);

    expect((await rebuildLots(db)).oversold).toBe(1);
    expect(await status()).toEqual([{ resolved: 0 }]);
    // The IPO allotment, which a tradebook never lists, is added: the sell is covered.
    await trade("buy", "2024-02-05", "ipo-allotment");
    expect((await rebuildLots(db)).oversold).toBe(0);
    expect(await status()).toEqual([{ resolved: 1 }]);
    await db.prepare("UPDATE inv_txns SET trade_date = '2024-02-20' WHERE dedupe_key = 'ipo-allotment'").run();
    await rebuildLots(db);
    expect(await status()).toEqual([{ resolved: 0 }]);
  });

  it("resolves MF schemes, fetches prices, survives a failing source and values the family", async () => {
    expect(await rebuildLots(db)).toEqual({ positions: 5, openLots: 6, oversold: 0 });
    expect(await resolveMfSchemes(db, fakeFetch)).toMatchObject({ ok: true, rows: 2 });
    const debt = await db.prepare("SELECT asset_class, tax_class FROM instruments WHERE isin = 'INF000M01023'").first();
    expect(debt).toEqual({ asset_class: "debt", tax_class: "debt" });

    expect(await fetchFxRates(db, fakeFetch)).toMatchObject({ ok: true, rows: 1 });
    const { targets } = await listPriceTargets(db);
    expect(targets.map((t) => t.source).sort()).toEqual(["coingecko", "mfapi", "mfapi", "yahoo", "yahoo", "yahoo"]);
    const outcomes = [];
    for (const target of targets) outcomes.push(await fetchPrice(db, fakeFetch, target));
    expect(outcomes.filter((o) => o.source === "yahoo").every((o) => !o.ok && /429/.test(o.detail ?? ""))).toBe(true);
    expect(outcomes.filter((o) => o.source !== "yahoo").every((o) => o.ok)).toBe(true);

    const summary = await valuePortfolio(db, AS_OF);
    // Yahoo failed, so the stocks and the gold ETF fall back to their last trade price.
    expect(summary).toMatchObject({ asOf: AS_OF, unvalued: 0 });
    expect(summary.lastTradePriced).toBeGreaterThan(0);

    const nw = await db.prepare("SELECT dimension, dim_key, value_inr_paise AS v FROM net_worth_daily WHERE as_of = ?").bind(AS_OF).all<{ dimension: string; dim_key: string; v: number }>();
    const get = (d: string, k: string) => nw.results.find((r) => r.dimension === d && r.dim_key === k)?.v;
    // Joint savings closing balance 749.50 split between Parent 1 and Parent 2.
    expect(get("person", "parent1")).toBe(37_475);
    expect(get("person", "parent2")).toBe(37_475);
    expect(get("asset_class", "cash")).toBe(74_950);
    // BTC 0.002 × ₹50,00,000 = ₹10,000.
    expect(get("asset_class", "crypto")).toBe(1_000_000);
    // MF: 22.345 units × 45.5 + 100 × 10.5.
    expect(get("asset_class", "debt")).toBe(105_000);
    expect(get("total", "family")).toBe(summary.netWorthInrPaise);

    const btc = await db.prepare("SELECT xirr, invested_inr_paise AS invested FROM returns WHERE as_of = ? AND scope = 'platform' AND scope_key = 'Coin Exchange'").bind(AS_OF).first<{ xirr: number; invested: number }>();
    expect(btc?.invested).toBe(1_000_000);
    expect(btc?.xirr).toBeCloseTo(0, 6);
    const familyRow = () => db.prepare("SELECT xirr, invested_inr_paise AS invested FROM returns WHERE as_of = ? AND scope = 'family'").bind(AS_OF).first<{ xirr: number; invested: number }>();
    const family = await familyRow();
    expect(family?.xirr).not.toBeNull();
    // Invested is the cost of what is held now: the sum of open lots' cost plus fixed holdings.
    const held = await db.prepare("SELECT SUM(cost_inr_paise) AS c FROM holdings_daily WHERE as_of = ?").bind(AS_OF).first<number>("c");
    expect(family?.invested).toBe(held);

    // A sale with no known buy (an IPO allotment missing from the history) leaves returns as they were.
    await db.prepare("INSERT INTO instruments (symbol, isin, kind, asset_class, currency) VALUES ('IPOCO', 'INE000I01019', 'stock', 'equity', 'INR')").run();
    const ipo = await db.prepare("SELECT id FROM instruments WHERE symbol = 'IPOCO'").first<number>("id");
    await db
      .prepare("INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, price, amount_minor, currency, source, dedupe_key) VALUES ('zerodha', ?, '2024-03-18', 'sell', 40, 120, 480000, 'INR', 'manual', 'ipo-sale')")
      .bind(ipo)
      .run();
    expect((await rebuildLots(db)).oversold).toBe(1);
    await valuePortfolio(db, AS_OF);
    expect(await familyRow()).toEqual(family);

    // A holding with no buy date (INDmoney reports only today's units and cost) adds to invested but not to
    // XIRR: its value is not free money.
    await ensureFixedHolding(db, {
      personId: "me", accountId: "crypto-1", label: "ETH", currency: "INR", quantity: 1, costMinor: 1_000_000, acquiredOn: "2026-01-01",
      instrument: { symbol: "ETH", name: "Ether", kind: "crypto", assetClass: "crypto", currency: "INR", coingeckoId: "ethereum" },
    });
    await db.prepare("UPDATE manual_assets SET acquired_on = NULL WHERE label = 'ETH'").run();
    const eth = await db.prepare("SELECT id FROM instruments WHERE symbol = 'ETH'").first<number>("id");
    await db.prepare("INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, 500000, 'INR', 'manual', '2026-12-05T00:00:00Z')").bind(eth, AS_OF).run();
    await valuePortfolio(db, AS_OF);
    const withEth = await familyRow();
    expect(withEth?.invested).toBe(family!.invested + 1_000_000);
    expect(withEth?.xirr).toBeCloseTo(family!.xirr, 9);

    // A price that was missing on an earlier run closes its review item once it is valued.
    await db.prepare("INSERT INTO review_queue (kind, subject, detail) VALUES ('price_missing', 'instrument:6', 'earlier run')").run();
    await valuePortfolio(db, AS_OF);
    const open = await db.prepare("SELECT COUNT(*) AS n FROM review_queue WHERE kind = 'price_missing' AND resolved_at IS NULL").first<number>("n");
    expect(open).toBe(0);
  });

  it("values deposits, IOUs and gold items, and records source health", async () => {
    await addDeposit(db, { personId: "parent1", kind: "FD", institution: "Sample Bank", principal: 100_000, ratePct: 7, compounding: "quarterly", startDate: "2025-12-05", maturityDate: "2027-12-05", accountNumber: "1234567890" });
    await addIou(db, { personId: "me", counterparty: "Friend", direction: "lent", principal: 5_000, startDate: "2026-11-01" });
    await addGoldItem(db, { personId: "parent1", label: "Chain", weightG: 10, purity: 22, goldValue: 70_000, making: 5_000, gst: 2_250 });
    await rebuildLots(db);
    await fetchFxRates(db, fakeFetch);
    expect(await deriveGoldPrice(db, fakeFetch)).toMatchObject({ ok: false, detail: expect.stringMatching(/429/) });
    await valuePortfolio(db, AS_OF);
    const nw = await db.prepare("SELECT dim_key, value_inr_paise AS v FROM net_worth_daily WHERE as_of = ? AND dimension = 'asset_class'").bind(AS_OF).all<{ dim_key: string; v: number }>();
    const byClass = Object.fromEntries(nw.results.map((r) => [r.dim_key, r.v]));
    expect(byClass.deposits).toBe(Math.round(10_000_000 * 1.0175 ** 4));
    expect(byClass.loans).toBe(500_000);
    // No gold rate (Yahoo down): the bill's metal value stands in. The gold ETF's last trade (₹1,525) adds to it.
    expect(byClass.gold).toBe(7_000_000 + 152_500);
    const masked = await db.prepare("SELECT masked_number FROM deposits").first<string>("masked_number");
    expect(masked).toBe("XXXX7890");

    await recordSourceRuns(db, AS_OF, "2026-12-05T02:30:00.000Z", [
      { source: "mfapi", ok: true, rows: 1 },
      { source: "mfapi", ok: false, rows: 0, detail: "HTTP 500" },
      { source: "yahoo", ok: false, rows: 0, detail: "HTTP 429" },
      { source: "linked", ok: true, rows: 0, skipped: true },
    ]);
    const runs = await db.prepare("SELECT source, status FROM source_runs ORDER BY source").all();
    expect(runs.results).toEqual([
      { source: "linked", status: "skipped" },
      { source: "mfapi", status: "partial" },
      { source: "yahoo", status: "failing" },
    ]);
  });
});

describe("net worth history and returns per person", () => {
  let db: D1Database;
  beforeEach(async () => {
    db = createTestDb();
    await seed(db);
    await rebuildLots(db);
    await resolveMfSchemes(db, fakeFetch);
    await fetchFxRates(db, fakeFetch);
    for (const target of (await listPriceTargets(db)).targets) await fetchPrice(db, fakeFetch, target);
    // SBI auto-sweep rows: money moving into and out of the linked deposit, which no source reports.
    for (const [date, amount, narration] of [
      ["2026-12-01", -80_000, "SWEEP TFR DR TO MOD"],
      ["2026-12-04", 30_000, "SWEEP CREDT TRF OF MOD"],
      ["2026-12-07", -20_000, "SWEEP TFR DR TO MOD"],
    ] as const) {
      await db
        .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, narration, source, dedupe_key) VALUES ('joint-bank', ?, ?, ?, 'sbi_xlsx', ?)")
        .bind(date, amount, narration, `sweep-${date}`)
        .run();
    }
    await valuePortfolio(db, AS_OF);
  });
  const rowsOn = (date: string) =>
    db.prepare("SELECT dimension, dim_key AS key, value_inr_paise AS v FROM net_worth_daily WHERE as_of = ? ORDER BY dimension, dim_key").bind(date).all().then((r) => r.results);

  it("works out a day the same way a valuation run does, and rewrites only days whose figures changed", async () => {
    const valued = await rowsOn(AS_OF);
    expect(valued.some((r) => r.dimension === "person_asset_class" && r.key === "me:crypto")).toBe(true);
    // Sweep rows make up no deposit: an FD counts only once a source reports it.
    expect(valued.some((r) => String(r.key).endsWith("deposits"))).toBe(false);
    // Every past day is worked out again each night; one the collector valued itself too when, as here, trades it
    // reaches were added after it was valued.
    await db.prepare("INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES ('2026-12-06', 'total', 'family', 1)").run();
    expect(await historyDays(db, "2026-12-03")).toEqual(["2026-12-03", "2026-12-04", AS_OF]);
    await db.batch(["inv_txns", "manual_assets", "deposits", "bank_txns"].map((t) => db.prepare(`UPDATE ${t} SET created_at = '2026-12-01T00:00:00Z'`)));
    expect(await historyDays(db, "2026-12-03")).toEqual(["2026-12-03", "2026-12-04"]);
    await db.prepare("DELETE FROM net_worth_daily WHERE as_of = ?").bind(AS_OF).run();
    expect(await fillHistoryDays(db, [AS_OF])).toMatchObject({ days: 1 });
    expect(await rowsOn(AS_OF)).toEqual(valued);
    expect(await fillHistoryDays(db, ["2026-12-03", "2026-12-04"])).toMatchObject({ days: 2 });
    expect(await fillHistoryDays(db, ["2026-12-03", "2026-12-04"])).toMatchObject({ days: 0 });
    // An FD added later reaches the past days since it started, and only those.
    await db
      .prepare("INSERT INTO deposits (person_id, kind, institution, principal_minor, rate_pct, compounding, start_date, maturity_date) VALUES ('me', 'FD', 'Bank A', 1000000, 7, 'quarterly', '2026-12-04', '2027-12-04')")
      .run();
    expect(await fillHistoryDays(db, ["2026-12-03", "2026-12-04"])).toMatchObject({ days: 1 });
    expect(await rowsOn("2026-12-04")).toContainEqual({ dimension: "person_asset_class", key: "me:deposits", v: 1_000_000 });
    expect((await rowsOn("2026-12-03")).some((r) => r.key === "me:deposits")).toBe(false);
    // Only figures that differ are written, and one no longer worked out is removed.
    const computed = await rowsOn("2026-12-03");
    await db.batch([
      db.prepare("UPDATE net_worth_daily SET value_inr_paise = value_inr_paise + 1 WHERE as_of = '2026-12-03' AND dimension = 'total'"),
      db.prepare("INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES ('2026-12-03', 'platform', 'Gone', 5)"),
    ]);
    expect(await fillHistoryDays(db, ["2026-12-03", "2026-12-04"])).toMatchObject({ days: 1 });
    expect(await rowsOn("2026-12-03")).toEqual(computed);
    // BTC was bought on 1 Jan 2026: before that it is not counted.
    await fillHistoryDays(db, ["2025-12-31"]);
    const before = await rowsOn("2025-12-31");
    expect(before.some((r) => r.dimension === "asset_class" && r.key === "crypto")).toBe(false);
  });

  it("fetches past prices once for holdings whose stored prices start too late", async () => {
    const targets = await listHistoryPriceTargets(db, "2026-11-01", AS_OF);
    const funds = targets.filter((t) => t.source === "mfapi");
    expect(funds.length).toBeGreaterThan(0);
    expect(targets.every((t) => !t.check)).toBe(true);
    const history: Fetcher = async (url) =>
      url.includes("startDate=")
        ? new Response(JSON.stringify({ data: [{ date: "02-11-2026", nav: "40.0" }, { date: "26-10-2026", nav: "39.0" }] }))
        : fakeFetch(url);
    expect(await fetchPriceHistory(db, history, funds[0]!, AS_OF)).toMatchObject({ ok: true, rows: 2 });
    const stored = await db.prepare("SELECT COUNT(*) AS n FROM prices_daily WHERE instrument_id = ? AND source = 'history:mfapi'").bind(funds[0]!.instrumentId).first<number>("n");
    expect(stored).toBe(2);
    expect((await listHistoryPriceTargets(db, "2026-11-01", AS_OF)).some((t) => t.instrumentId === funds[0]!.instrumentId)).toBe(false);
  });

  it("tries a US holding's symbol on Yahoo in dollars, since INDmoney stores its price in rupees", async () => {
    const account = await db.prepare("SELECT id FROM accounts LIMIT 1").first<string>("id");
    const { meta } = await db.prepare("INSERT INTO instruments (symbol, kind, asset_class, currency) VALUES ('ACME', 'stock', 'equity', 'USD')").run();
    const id = meta.last_row_id;
    await db.prepare("INSERT INTO manual_assets (person_id, kind, label, account_id, instrument_id, quantity) VALUES ('me', 'fixed_holding', 'Acme', ?, ?, 2)").bind(account, id).run();
    // ₹9,000 a share at ₹90 to the dollar.
    await db.prepare("INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, 9000, 'INR', 'indmoney', '')").bind(id, AS_OF).run();
    const target = (await listHistoryPriceTargets(db, "2026-11-01", AS_OF)).find((t) => t.instrumentId === id)!;
    expect(target.check).toEqual({ price: 100, currency: "USD" });
    const yahoo = (close: number): Fetcher => async () =>
      new Response(JSON.stringify({ chart: { result: [{ meta: { currency: "USD", gmtoffset: 0 }, timestamp: [Date.UTC(2026, 10, 15, 12) / 1000], indicators: { quote: [{ close: [close] }] } }] } }));
    expect(await fetchPriceHistory(db, yahoo(150), target, AS_OF)).toMatchObject({ rows: 0, detail: expect.stringContaining("not its Yahoo ticker") });
    expect(await fetchPriceHistory(db, yahoo(102), target, AS_OF)).toMatchObject({ ok: true, rows: 1 });
  });

  it("holds an account with no rows at the first balance seen, so the past does not move with today's", async () => {
    await db.prepare("INSERT INTO accounts (id, kind, platform, label, currency, source) VALUES ('wallet-x', 'wallet', 'WalletX', 'Wallet', 'INR', 'manual')").run();
    await db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES ('wallet-x', 'me', 1)").run();
    for (const [asOf, balance] of [["2026-12-04", 5_000], [AS_OF, 7_000]] as const) {
      await db
        .prepare("INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source) VALUES (?, 'wallet-x', ?, 'INR', 1, ?, ?, 'manual')")
        .bind(asOf, balance, balance, asOf)
        .run();
    }
    await fillHistoryDays(db, ["2026-11-20"]);
    expect(await rowsOn("2026-11-20")).toContainEqual({ dimension: "platform", key: "WalletX", v: 5_000 });
  });

  it("keeps returns per person within each class, platform and holding, with the gain booked on sales", async () => {
    const r = await db.prepare("SELECT scope, scope_key AS key, invested_inr_paise AS invested, value_inr_paise AS value, realised_inr_paise AS realised, xirr FROM returns WHERE as_of = ?").bind(AS_OF).all<{ scope: string; key: string; invested: number; value: number; realised: number; xirr: number | null }>();
    const get = (scope: string, key: string) => r.results.find((x) => x.scope === scope && x.key === key);
    const booked = await db.prepare("SELECT SUM(proceeds_minor - cost_minor) AS g FROM realised_gains").first<number>("g");
    expect(booked).not.toBe(0);
    expect(get("family", "family")!.realised).toBe(booked);
    // Every holding in the sample is mine, so my figures are the family's.
    expect(get("person", "me")).toMatchObject({ invested: get("family", "family")!.invested, value: get("family", "family")!.value, realised: booked });
    expect(get("person", "me")!.xirr).toBeCloseTo(get("family", "family")!.xirr!, 9);
    expect(get("person_asset_class", "me:crypto")).toMatchObject({ value: 1_000_000, invested: 1_000_000 });
    expect(get("person_platform", "me:Coin Exchange")!.value).toBe(1_000_000);
    expect(r.results.filter((x) => x.scope === "person_instrument").length).toBe(r.results.filter((x) => x.scope === "instrument").length);
  });
});

describe("past days the collector valued before it knew everything", () => {
  const setup = async () => {
    const db = createTestDb();
    const bal = (asOf: string, account: string) =>
      db.prepare("INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source) VALUES (?, ?, 100, 'INR', 1, 100, ?, 'linked')").bind(asOf, account, asOf);
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name) VALUES ('me', 'Me')"),
      db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('bank-a', 'bank', 'Bank A', 'Bank A', 'statement'), ('bank-c', 'bank', 'Bank C', 'Bank C', 'linked')"),
      // The collector valued 3 and 4 Dec itself; Bank C was linked on 4 Dec, with transactions back to 1 Dec.
      bal("2026-12-03", "bank-a"),
      bal("2026-12-04", "bank-a"),
      bal("2026-12-04", "bank-c"),
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, source, dedupe_key, created_at) VALUES ('bank-c', '2026-12-01', 500, 'linked', 'k1', '2026-12-04T02:30:00Z')"),
      db.prepare("INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES ('2026-12-05', 'total', 'family', 1)"),
    ]);
    return db;
  };

  it("works out again a day valued before an account was linked, and one a later deposit reaches back to", async () => {
    const db = await setup();
    expect(await historyDays(db, "2026-12-01")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    await db
      .prepare("INSERT INTO deposits (person_id, kind, institution, principal_minor, rate_pct, compounding, start_date, maturity_date, created_at) VALUES ('me', 'FD', 'Bank A', 100000, 7, 'quarterly', '2026-11-01', '2027-11-01', '2026-12-04T10:00:00Z')")
      .run();
    expect(await historyDays(db, "2026-12-01")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  });

  it("works out again days a late statement reaches, but not for the night's own rows", async () => {
    const db = await setup();
    await db.batch([
      db.prepare("DELETE FROM bank_txns"),
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, source, dedupe_key, created_at) VALUES ('bank-c', '2026-12-03', 500, 'linked', 'k2', '2026-12-04T02:30:00Z')"),
    ]);
    expect(await historyDays(db, "2026-12-01")).toEqual(["2026-12-01", "2026-12-02"]);
    await db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, balance_minor, source, dedupe_key, created_at) VALUES ('bank-a', '2026-11-20', 900, 900, 'sbi_xlsx', 'k3', '2026-12-04T09:00:00Z')").run();
    expect(await historyDays(db, "2026-12-01")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  });

  it("counts EPF, custom entries and cash in hand on past days too, so adding one isn't a gain", async () => {
    const db = await setup();
    await db.batch([
      db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES ('bank-a', 'me', 1), ('bank-c', 'me', 1)"),
      db.prepare("INSERT INTO reported_values (source, external_id, person_id, kind, label, asset_class, platform, value_minor, value_date) VALUES ('linked', 'epf', 'me', 'epf', 'EPF', 'retirement', 'EPF', 50000000, '2026-12-04')"),
      db.prepare("INSERT INTO manual_assets (person_id, kind, label, amount_minor) VALUES ('me', 'cash', 'Wallet', 5000)"),
      db.prepare("INSERT INTO deposits (person_id, kind, institution, principal_minor, rate_pct, compounding, start_date, maturity_date, status) VALUES ('me', 'FD', 'Bank A', 100000, 7, 'simple', '2026-06-01', '2026-12-02', 'matured')"),
    ]);
    await fillHistoryDays(db, ["2026-12-01", "2026-12-03"]);
    const on = (d: string) =>
      db.prepare("SELECT dim_key AS k, value_inr_paise AS v FROM net_worth_daily WHERE as_of = ? AND dimension = 'asset_class'").bind(d).all().then((r) => Object.fromEntries(r.results.map((x) => [x.k, x.v])));
    expect(await on("2026-12-01")).toMatchObject({ retirement: 50_000_000, cash: expect.any(Number), deposits: expect.any(Number) });
    // A matured FD counted until it matured, and not after.
    expect(await on("2026-12-03")).toMatchObject({ retirement: 50_000_000 });
    expect((await on("2026-12-03")).deposits).toBeUndefined();
  });
});
