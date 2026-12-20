import { beforeEach, describe, expect, it } from "vitest";
import { periodResult, type Line } from "../src/analysis/period";
import { addOwnBalance, addTrades, closeOwnBalance, updateOwnBalance } from "../src/db/portfolio";
import { answerPeriod, loadPortfolio, seenMoves } from "../src/db/periods";
import { fetchPriceHistory, fillHistoryDays, historyDays, listHistoryPriceTargets } from "../src/valuation/backfill";
import { eventStatements, recordDividends } from "../src/valuation/events";
import { rebuildLots, valuePortfolio } from "../src/valuation/run";
import { createTestDb } from "./helpers/d1";

// Each case here was wrong once (checks of 19 December 2026): small made-up portfolios whose answers can be done by hand.

let db: D1Database;
const run = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).run();
const trade = (account: string, date: string, kind: string, quantity: number, price: number, instrument = 1, source = "zerodha_tradebook") =>
  run("INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, price, amount_minor, source, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", account, instrument, date, kind, quantity, price, Math.round(quantity * price * 100), source, `${account}${date}${kind}${quantity}`, `${date}T00:00:00Z`);
const price = (date: string, value: number, instrument = 1, currency = "INR", source = "yahoo") =>
  run("INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, ?, ?, 'x')", instrument, date, value, currency, source);
const worth = (date: string, dimension = "total", key = "family") => db.prepare("SELECT value_inr_paise AS v FROM net_worth_daily WHERE as_of = ? AND dimension = ? AND dim_key = ?").bind(date, dimension, key).first<number>("v");
const split = (date: string, ratio: number) => db.batch(eventStatements(db, 1, { splits: [{ date, value: ratio }], dividends: [] }, "INR", "yahoo"));
const between = async (from: string, to: string, personId: string | null = null) =>
  (await answerPeriod(db, await loadPortfolio(db), { from, to, personId, assetClass: null, platform: null, instrumentId: null }))!.result;

beforeEach(async () => {
  db = createTestDb();
  await db.batch([
    ...["me", "parent1"].map((id) => db.prepare("INSERT INTO people (id, display_name) VALUES (?, ?)").bind(id, id)),
    ...[["z-me", "demat", "INR", "me"], ["z-parent1", "demat", "INR", "parent1"], ["us", "broker_us", "USD", "me"], ["us-cash", "wallet", "USD", "me"], ["bank", "bank", "INR", "me"]].flatMap(([id, kind, currency, owner]) => [
      db.prepare("INSERT INTO accounts (id, kind, platform, label, currency, source) VALUES (?, ?, ?, ?, ?, 'linked')").bind(id, kind, id, id, currency),
      db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES (?, ?, 1)").bind(id, owner),
    ]),
    db.prepare("INSERT INTO instruments (id, symbol, kind, asset_class, currency, ticker) VALUES (1, 'AAA', 'stock', 'equity', 'INR', 'AAA.NS'), (2, 'USX', 'stock', 'equity', 'USD', NULL)"),
  ]);
});

describe("a balance kept by hand", () => {
  beforeEach(async () => {
    await run("INSERT INTO bank_txns (account_id, txn_date, amount_minor, balance_minor, narration, source, dedupe_key, created_at) VALUES ('bank', '2026-11-01', 10000000, 10000000, 'x', 'sbi_xlsx', 'a', '2026-11-01T00:00:00Z')");
    await valuePortfolio(db, "2026-12-19");
  });

  it("typed again keeps the days before at what they stood on, and taken off leaves them alone", async () => {
    const id = await addOwnBalance(db, { personId: "me", kind: "property", label: "Flat", balance: 4_500_000, asOf: "2026-11-20" });
    await updateOwnBalance(db, { id, balance: 6_000_000, monthly: 0, ratePct: 0, asOf: "2026-12-10" });
    const days = ["2026-11-05", "2026-11-25", "2026-12-09", "2026-12-12"];
    await fillHistoryDays(db, days);
    expect(await Promise.all(days.map((d) => worth(d)))).toEqual([460_000_000, 460_000_000, 460_000_000, 610_000_000]);

    await run("UPDATE own_balances SET created_at = '2026-11-20T00:00:00Z'");
    await closeOwnBalance(db, id, "2026-12-12");
    await fillHistoryDays(db, days);
    expect(await Promise.all(days.map((d) => worth(d)))).toEqual([460_000_000, 460_000_000, 460_000_000, 10_000_000]);
  });

  it("counts each day's own instalments, and one typed by mistake and taken off the same day leaves nothing", async () => {
    await addOwnBalance(db, { personId: "me", kind: "loan", label: "Loan", balance: 500_000, monthly: 50_000, asOf: "2026-11-05" });
    const slip = await addOwnBalance(db, { personId: "me", kind: "epf", label: "Slip", balance: 900_000, asOf: "2026-12-01" });
    await closeOwnBalance(db, slip, (await db.prepare("SELECT date(created_at) AS d FROM own_balances WHERE id = ?").bind(slip).first<string>("d"))!);
    await fillHistoryDays(db, ["2026-12-04", "2026-12-05"]);
    expect([await worth("2026-12-04"), await worth("2026-12-05")]).toEqual([-40_000_000, -35_000_000]);
  });
});

describe("US shares INDmoney reports without dates", () => {
  const night = (date: string, units: number, value: number, cost: number) =>
    run("INSERT INTO holdings_daily (as_of, account_id, instrument_id, quantity, price, price_date, currency, fx_to_inr, value_inr_paise, cost_inr_paise) VALUES (?, 'us', 2, ?, 1, ?, 'INR', 1, ?, ?)", date, units, date, value, cost);
  beforeEach(async () => {
    await run("INSERT INTO manual_assets (person_id, kind, label, currency, account_id, instrument_id, quantity, cost_minor) VALUES ('me', 'fixed_holding', 'USX', 'INR', 'us', 2, 3, 8000000)");
    await price("2026-12-06", 30_000, 2);
    await night("2026-12-06", 2, 8_200_000, 8_000_000);
    await night("2026-12-07", 2, 8_400_000, 8_000_000);
    await run("INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source) VALUES ('2026-12-08', 'us-cash', 1900000, 'INR', 1, 1900000, '2026-12-08', 'indmoney')");
    await run("INSERT INTO bank_txns (account_id, txn_date, amount_minor, narration, source, dedupe_key) VALUES ('bank', '2026-11-30', -10000000, 'FT/M2WREMIT123', 'linked', 'm')");
  });

  it("count from the day their money left the bank, at what they cost", async () => {
    const r = await between("2026-11-01", "2026-12-07");
    expect(r).toMatchObject({ startPaise: 0, inPaise: 8_000_000, endPaise: 8_400_000, gainPaise: 400_000, leftOut: [] });
    expect(r.overPeriod).toBeCloseTo(0.05, 6);
    expect((await loadPortfolio(db)).fundedOn).toBe("2026-11-30");
  });

  it("are not in net worth before that day; nights before their cash was read too miss nothing; later ones keep the units they saw", async () => {
    await night("2026-12-09", 2, 8_300_000, 8_000_000);
    await fillHistoryDays(db, ["2026-11-29", "2026-11-30", "2026-12-06", "2026-12-07", "2026-12-09"]);
    expect(await worth("2026-11-29", "platform", "us")).toBeNull();
    expect(await worth("2026-11-30", "platform", "us-cash")).toBe(1_900_000);
    expect(await Promise.all(["2026-12-06", "2026-12-07", "2026-12-09"].map((d) => worth(d, "platform", "us")))).toEqual([9_000_000, 9_000_000, 8_300_000]);
  });

  it("stay undated when no transfer explains them", async () => {
    await run("UPDATE bank_txns SET amount_minor = -1000000");
    expect((await between("2026-11-01", "2026-12-07")).leftOut).toEqual([2]);
  });

  it("missing from one night's answer are still held; a reverse split sells nothing; a dear average still sees a buy", () => {
    const at = (date: string, quantity: number, valuePaise: number, costPaise: number) => ({ accountId: "us", instrumentId: 2, date, quantity, valuePaise, costPaise });
    const nights = ["2026-12-08", "2026-12-09", "2026-12-10"];
    const gap = seenMoves([at(nights[0]!, 5, 500, 400), at(nights[2]!, 5, 520, 400)], nights);
    expect(gap.moves).toEqual([]);
    expect(gap.seen.map((s) => s.paise)).toEqual([500, 500, 520]);
    expect(seenMoves([at(nights[0]!, 10, 1_000, 900), at(nights[1]!, 1, 1_000, 900)], nights.slice(0, 2)).moves).toEqual([]);
    expect(seenMoves([at(nights[0]!, 10, 150, 1_000), at(nights[1]!, 20, 300, 1_150)], nights.slice(0, 2)).moves).toEqual([{ date: nights[1], units: 10, paise: 150 }]);
  });
});

describe("a return over the period", () => {
  const line = (moves: Line["moves"]): Line => ({ personId: "me", instrumentId: 1, assetClass: "equity", platform: "x", moves });
  const flat = () => 100;
  const index = { "Nifty 50": () => 100 };

  it("is the gain over the money that was in, however soon it was sold", () => {
    const soon = periodResult([line([{ date: "2026-01-01", units: 10, paise: 1_000 }, { date: "2026-01-10", units: -10, paise: -1_100 }])], "2025-12-31", "2026-12-20", flat, index);
    expect(soon.overPeriod).toBeCloseTo(0.1, 6);
    expect(soon.yearly).toBeNull();
    const mostly = periodResult([line([{ date: "2026-01-01", units: 10, paise: 1_000 }, { date: "2026-01-10", units: -9, paise: -1_000 }])], "2025-12-31", "2026-12-20", flat, index);
    expect(mostly.overPeriod).toBeCloseTo(0.1, 6);
    const fell = periodResult([line([{ date: "2026-01-01", units: 10, paise: 1_500 }])], "2025-12-31", "2026-01-06", flat, index);
    expect(fell.overPeriod).toBeCloseTo(-1 / 3, 6);
    expect(soon.index["Nifty 50"]!.overPeriod).toBeCloseTo(0, 6);
  });

  it("does not count money sold and put back as new money", () => {
    const r = periodResult([line([{ date: "2026-01-01", units: 10, paise: 1_000 }, { date: "2026-02-01", units: -10, paise: -1_000 }, { date: "2026-02-01", units: 11, paise: 1_000 }])], "2025-12-31", "2026-06-01", flat, index);
    expect(r.overPeriod).toBeCloseTo(0.1, 6);
  });
});

describe("splits and bonuses", () => {
  it("keep a holding's value and its return on both sides of the day", async () => {
    await trade("z-me", "2026-01-05", "buy", 10, 1_000);
    for (const [d, p] of [["2026-01-05", 1_000], ["2026-05-29", 1_000], ["2026-06-01", 500], ["2026-06-30", 500]] as const) await price(d, p);
    await split("2026-06-01", 2);
    await rebuildLots(db);
    expect(await between("2026-04-01", "2026-06-30")).toMatchObject({ startPaise: 1_000_000, endPaise: 1_000_000, gainPaise: 0 });
    await valuePortfolio(db, "2026-06-30");
    expect(await worth("2026-06-30")).toBe(1_000_000);
  });

  it("value the new units at a price from before the split by its share of it", async () => {
    await trade("z-me", "2026-01-05", "buy", 10, 1_000);
    await price("2026-05-29", 1_000);
    await split("2026-06-01", 2);
    await rebuildLots(db);
    await valuePortfolio(db, "2026-06-01");
    expect(await worth("2026-06-01")).toBe(1_000_000);
  });

  it("recorded by one owner's source still reach the other's units, and a late bonus counts from the ex-date", async () => {
    await trade("z-me", "2026-01-05", "buy", 10, 1_000);
    await trade("z-parent1", "2026-01-05", "buy", 10, 1_000);
    await trade("z-parent1", "2026-06-11", "bonus", 10, 0);
    for (const [d, p] of [["2026-05-29", 1_000], ["2026-06-01", 500], ["2026-06-30", 500]] as const) await price(d, p);
    await split("2026-06-01", 2);
    await rebuildLots(db);
    await valuePortfolio(db, "2026-06-30");
    expect([await worth("2026-06-30", "person", "me"), await worth("2026-06-30", "person", "parent1")]).toEqual([1_000_000, 1_000_000]);
    expect(await between("2026-06-05", "2026-06-30", "parent1")).toMatchObject({ startPaise: 1_000_000, endPaise: 1_000_000 });
    expect(await between("2026-05-30", "2026-06-30", "parent1")).toMatchObject({ startPaise: 1_000_000, gainPaise: 0 });
  });

  it("sent by the source alone count as a split, not as money", async () => {
    await trade("z-me", "2026-01-05", "buy", 10, 1_000);
    await trade("z-me", "2026-06-01", "split", 10, 0);
    for (const [d, p] of [["2026-05-29", 1_000], ["2026-06-01", 500], ["2026-06-30", 500]] as const) await price(d, p);
    await rebuildLots(db);
    expect(await between("2026-04-01", "2026-06-30")).toMatchObject({ startPaise: 1_000_000, endPaise: 1_000_000, inPaise: 0 });
  });

  it("announced a day late have that day worked out again, and moved by the exchange are not counted twice", async () => {
    await run("INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES ('2026-06-05', 'total', 'family', 1)");
    await run("INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source) VALUES ('2026-06-01', 'bank', 1, 'INR', 1, 1, '2026-06-01', 'linked'), ('2026-06-02', 'bank', 1, 'INR', 1, 1, '2026-06-02', 'linked')");
    await split("2026-06-01", 2);
    await run("UPDATE instrument_events SET fetched_at = '2026-06-01T20:00:00Z'");
    expect(await historyDays(db, "2026-06-01")).toEqual(["2026-06-01", "2026-06-03", "2026-06-04"]);
    await split("2026-06-02", 2);
    expect((await db.prepare("SELECT ex_date AS d FROM instrument_events").all()).results).toEqual([{ d: "2026-06-02" }]);
  });

  it("read for prices stored before splits were: the history is asked for once more and put right", async () => {
    await trade("z-me", "2026-04-10", "buy", 10, 1_000);
    await price("2026-04-10", 500, 1, "INR", "history:yahoo");
    await price("2026-06-30", 500);
    const [target] = await listHistoryPriceTargets(db, "2026-04-01", "2026-06-30");
    expect(target).toMatchObject({ source: "yahoo", key: "AAA.NS" });
    const day = (d: string) => Date.parse(`${d}T04:00:00Z`) / 1000;
    const answer = { chart: { result: [{ meta: { currency: "INR", gmtoffset: 19_800 }, timestamp: [day("2026-04-10"), day("2026-06-02")], indicators: { quote: [{ close: [500, 500] }] }, events: { splits: { a: { date: day("2026-06-01"), numerator: 2, denominator: 1 } } } }] } };
    await fetchPriceHistory(db, async () => Response.json(answer), target!, "2026-06-30");
    expect(await db.prepare("SELECT price FROM prices_daily WHERE price_date = '2026-04-10'").first<number>("price")).toBe(1_000);
    expect(await listHistoryPriceTargets(db, "2026-04-01", "2026-06-30")).toEqual([]);
  });
});

describe("two people with the same holding", () => {
  beforeEach(async () => {
    await trade("z-me", "2025-01-05", "buy", 10, 100);
    await trade("z-parent1", "2025-01-05", "buy", 20, 100);
  });

  it("keep their own dividends when one is typed in", async () => {
    await db.batch(eventStatements(db, 1, { splits: [], dividends: [{ date: "2025-03-01", value: 10 }, { date: "2025-09-01", value: 10 }, { date: "2026-03-01", value: 10 }] }, "INR", "yahoo"));
    await trade("z-me", "2025-09-20", "dividend", 10, 10, 1, "typed");
    await rebuildLots(db);
    await recordDividends(db);
    expect(await db.prepare("SELECT SUM(amount_minor) AS v FROM inv_txns WHERE kind = 'dividend'").first<number>("v")).toBe(90_000);
  });

  it("can both make the same trade", async () => {
    expect(await addTrades(db, "z-me", [{ date: "2025-01-05", symbol: "AAA", kind: "buy", units: 20, price: 100, fees: 0 }], false)).toMatchObject({ added: 1, already: 0 });
    expect(await addTrades(db, "z-parent1", [{ date: "2025-01-05", symbol: "AAA", kind: "buy", units: 20, price: 100, fees: 0 }], false)).toMatchObject({ added: 0, already: 1 });
  });
});
