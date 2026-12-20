import { beforeAll, describe, expect, it } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { investedByMonth, periodResult, type Line } from "../src/analysis/period";
import { answerPeriod, chartDates, loadPortfolio, periodTable, seenMoves, storePeriodReturns } from "../src/db/periods";
import { addDays, istDate } from "../src/lib/dates";
import { asTraded, parseYahooEvents } from "../src/prices/sources";
import { eventStatements, recordDividends } from "../src/valuation/events";
import { ownBalanceMinor } from "../src/valuation/own";
import { rebuildLots, valuePortfolio } from "../src/valuation/run";
import { createTestDb } from "./helpers/d1";

const line = (moves: Line["moves"], extra: Partial<Line> = {}): Line => ({ personId: "me", instrumentId: 1, assetClass: "equity", platform: "Zerodha", moves, ...extra });

describe("return between two dates", () => {
  const price = (_: number, date: string) => (date < "2025-01-01" ? 10_000 : date < "2026-01-01" ? 11_000 : 12_100);
  const index = { "Nifty 50": (date: string) => (date < "2026-01-01" ? 100 : 105) };

  it("counts what was there at the start, not what it cost, and the same money in the index", () => {
    const r = periodResult([line([{ date: "2023-06-01", units: 10, paise: 50_000 }])], "2025-01-01", "2026-01-01", price, index);
    expect(r).toMatchObject({ startPaise: 110_000, inPaise: 0, outPaise: 0, endPaise: 121_000, gainPaise: 11_000, leftOut: [] });
    expect(r.yearly).toBeCloseTo(0.1, 6);
    expect(r.index["Nifty 50"]!.endPaise).toBe(115_500);
    expect(r.index["Nifty 50"]!.yearly).toBeCloseTo(0.05, 6);
  });

  it("takes money in, sales and dividends on their own days", () => {
    const r = periodResult([line([{ date: "2025-02-01", units: 10, paise: 110_000 }, { date: "2025-06-01", units: 0, paise: -500 }, { date: "2025-07-01", units: -4, paise: -44_000 }])], "2024-12-31", "2026-01-01", price, index);
    expect(r).toMatchObject({ startPaise: 0, inPaise: 110_000, outPaise: 44_500, endPaise: 72_600, gainPaise: 7_100 });
  });

  it("gives no yearly rate under two months, and leaves out a holding whose start is not known", () => {
    const seen = line([{ date: "2025-12-20", units: 1, paise: 11_000 }], { instrumentId: 2, seen: [{ date: "2025-12-10", paise: 90_000 }, { date: "2025-12-20", paise: 101_000 }] });
    const short = periodResult([line([{ date: "2023-06-01", units: 10, paise: 50_000 }]), seen], "2025-12-15", "2026-01-01", price, index);
    expect(short.yearly).toBeNull();
    expect(short.overPeriod).not.toBeNull();
    expect(short).toMatchObject({ startPaise: 200_000, endPaise: 222_000, inPaise: 11_000, leftOut: [] });
    expect(periodResult([seen], "2025-01-01", "2026-01-01", price, index).leftOut).toEqual([2]);
  });

  it("splits a month's buys by group and keeps what was taken out apart", () => {
    const [jan, feb] = investedByMonth([line([{ date: "2026-01-05", units: 1, paise: 500 }, { date: "2026-02-03", units: -1, paise: -700 }, { date: "2026-02-04", units: 0, paise: -9 }])], ["2026-01", "2026-02"], () => "India");
    expect(jan).toEqual({ month: "2026-01", bought: { India: 500 }, boughtPaise: 500, takenOutPaise: 0 });
    expect(feb).toEqual({ month: "2026-02", bought: {}, boughtPaise: 0, takenOutPaise: 700 });
  });
});

describe("holdings with no buy dates", () => {
  const row = (date: string, quantity: number, valuePaise: number, costPaise: number) => ({ accountId: "a", instrumentId: 1, date, quantity, valuePaise, costPaise });
  const nights = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];

  it("reads a buy from the units that arrived, and no money from a split", () => {
    const { seen, moves } = seenMoves([row(nights[0]!, 10, 1_000, 900), row(nights[1]!, 12, 1_200, 1_100), row(nights[2]!, 120, 1_200, 1_100)], nights.slice(0, 3));
    expect(seen.map((s) => s.paise)).toEqual([1_000, 1_200, 1_200]);
    expect(moves).toEqual([{ date: nights[1], units: 2, paise: 200 }]);
  });

  it("counts a holding bought later as bought, and one sold whole as taken out once", () => {
    const { moves } = seenMoves([row(nights[1]!, 5, 500, 500)], nights);
    expect(moves).toEqual([{ date: nights[1], units: 5, paise: 500 }, { date: nights[2], units: -5, paise: -500 }]);
  });
});

describe("dividends and splits", () => {
  const chart = { chart: { result: [{ meta: { gmtoffset: 19_800 }, events: { dividends: { a: { date: 1_700_000_000, amount: 5 }, b: { date: 1_760_000_000, amount: 3 } }, splits: { c: { date: 1_750_000_000, numerator: 2, denominator: 1 } } } }] } };

  it("reads them as paid on the day, before later splits rewrote them", () => {
    const events = parseYahooEvents(chart);
    expect(events.splits).toEqual([{ date: "2025-06-15", value: 2 }]);
    expect(events.dividends).toEqual([{ date: "2023-11-15", value: 10 }, { date: "2025-10-09", value: 3 }]);
    expect(asTraded([{ date: "2024-01-01", value: 50 }, { date: "2025-06-15", value: 60 }], events.splits).map((p) => p.value)).toEqual([100, 60]);
  });

  it("a split adds units at the same cost, and each dividend counts the units held that day", async () => {
    const db = createTestDb();
    const today = istDate(new Date());
    await seedSampleData(db, today);
    const id = (await db.prepare("SELECT id FROM instruments WHERE symbol = 'NIFTYBEES'").first<number>("id"))!;
    // 120 bought 420 days ago, 80 bought 210 days ago, 150 by Parent 2 390 days ago, 40 sold 70 days ago.
    await db.batch(eventStatements(db, id, { splits: [{ date: addDays(today, -100), value: 2 }], dividends: [{ date: addDays(today, -300), value: 4 }, { date: addDays(today, -90), value: 1 }, { date: addDays(today, -10), value: 1 }] }, "INR", "test"));
    const cost = () => db.prepare("SELECT SUM(quantity_open * cost_per_unit) AS c, SUM(quantity_open) AS q FROM lots WHERE instrument_id = ?").bind(id).first<{ c: number; q: number }>();
    await rebuildLots(db);
    expect((await cost())!.q).toBeCloseTo(660, 6); // 350 → 700 at the split, less the 40 sold after it
    await recordDividends(db);
    await recordDividends(db);
    const { results } = await db.prepare("SELECT quantity, amount_minor AS paise FROM inv_txns WHERE kind = 'dividend' ORDER BY trade_date, quantity").all<{ quantity: number; paise: number }>();
    expect(results.map((r) => [Math.round(r.quantity * 1e6) / 1e6, r.paise])).toEqual([[120, 48_000], [150, 60_000], [300, 30_000], [400, 40_000], [300, 30_000], [360, 36_000]]);
  });
});

describe("with the sample holdings", () => {
  const db = createTestDb();
  const today = istDate(new Date());
  beforeAll(async () => {
    await seedSampleData(db, today);
    await db.batch(
      Array.from({ length: 600 }, (_, d) => db.prepare("INSERT OR IGNORE INTO series_daily (series, as_of, close, source) VALUES ('mf:120716', ?, ?, 'test')").bind(addDays(today, -d), 150 - d * 0.05)),
    );
    await valuePortfolio(db, today);
  });

  it("agrees with the yearly rate the nightly valuation works out", async () => {
    await storePeriodReturns(db, today);
    const table = await periodTable(db);
    const stored = await db.prepare("SELECT scope, scope_key AS key, xirr, value_inr_paise AS value FROM returns WHERE as_of = ? AND scope IN ('family', 'person')").bind(today).all<{ scope: string; key: string; xirr: number; value: number }>();
    expect(stored.results.length).toBeGreaterThan(1);
    for (const r of stored.results) {
      const all = table.find((t) => t.scopeKey === r.key && t.period === "all")!.result;
      expect(all.yearly).toBeCloseTo(r.xirr, 4);
      expect(Math.abs(all.endPaise - r.value)).toBeLessThan(5);
    }
    expect(table.find((t) => t.scopeKey === "family" && t.period === "1y")!.result.index["Nifty 50"]!.yearly).toBeGreaterThan(0);
    // The sample's first buy is under three years ago.
    expect(table.some((t) => t.period === "3y")).toBe(false);
  });

  it("answers for one class, and its chart ends on the same figures", async () => {
    const answer = (await answerPeriod(db, await loadPortfolio(db), { from: addDays(today, -365), to: today, personId: "me", assetClass: "gold", platform: null, instrumentId: null }))!;
    const last = answer.path.at(-1)!;
    expect(last.paise).toBe(answer.result.endPaise);
    expect(Math.abs(last.indexPaise! - answer.result.index["Nifty 50"]!.endPaise)).toBeLessThan(2);
    expect(answer.options.classes).toContain("gold");
  });

  it("draws month ends between the two dates", () => {
    expect(chartDates("2026-01-15", "2026-04-10")).toEqual(["2026-01-15", "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-10"]);
  });
});

describe("balances typed by hand", () => {
  it("grow by their rate and monthly amount; a loan falls to nothing and no further", () => {
    const base = { balanceMinor: 10_000_000, monthlyMinor: 0, ratePct: 8, asOf: "2025-12-19" };
    expect(ownBalanceMinor({ ...base, kind: "ppf" }, "2025-12-19")).toBe(10_000_000);
    expect(ownBalanceMinor({ ...base, kind: "ppf" }, "2026-12-19")).toBe(10_800_000);
    expect(ownBalanceMinor({ ...base, kind: "epf", ratePct: 0, monthlyMinor: 100_000 }, "2026-03-18")).toBe(10_200_000);
    expect(ownBalanceMinor({ ...base, kind: "vehicle", ratePct: -15 }, "2026-12-19")).toBe(8_500_000);
    expect(ownBalanceMinor({ ...base, kind: "loan", ratePct: 0, monthlyMinor: 1_000_000 }, "2026-03-19")).toBe(-7_000_000);
    expect(ownBalanceMinor({ ...base, kind: "loan", ratePct: 0, monthlyMinor: 1_000_000 }, "2027-12-19")).toBe(-0);
  });
});
