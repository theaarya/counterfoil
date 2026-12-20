import { describe, expect, it } from "vitest";
import { ema, emaSeries } from "../src/analysis/indicators";
import { emaTopupWindows } from "../src/lab/emaTopup";
import { reviewRows } from "../src/lab/fundReview";
import { riskStats } from "../src/lab/metrics";
import { adjustUnitChanges, alignMonthly, assertNoJumps, monthEnds, parseFamaFrenchMarket, parseFredCsv, shiftMonth, type MonthPoint } from "../src/lab/series";
import { flowsToward, simulate, weights, type Costs, type Market, type SimOptions } from "../src/lab/simulate";
import { fixedFlows, usTilt } from "../src/lab/strategies";
import { emptyGains, fyOf, gainClass, taxRules, yearTax } from "../src/lab/tax";
import { addDays } from "../src/lib/dates";

const rules = taxRules(0.312);
const noCosts: Costs = { buy: weights({}), sell: weights({}) };

/** Monthly levels from `start` for `n` months, `f(i)` for month i. */
const months = (start: string, n: number, f: (i: number) => number): MonthPoint[] => Array.from({ length: n }, (_, i) => ({ month: shiftMonth(start, i), value: f(i) }));

function market(n: number, f: Partial<Record<"india" | "us" | "gold" | "debt", (i: number) => number>>, start = "2020-04"): Market {
  const flat = () => 100;
  return {
    months: Array.from({ length: n }, (_, i) => shiftMonth(start, i)),
    prices: {
      india: Array.from({ length: n }, (_, i) => (f.india ?? flat)(i)),
      us: Array.from({ length: n }, (_, i) => (f.us ?? flat)(i)),
      gold: Array.from({ length: n }, (_, i) => (f.gold ?? flat)(i)),
      debt: Array.from({ length: n }, (_, i) => (f.debt ?? flat)(i)),
    },
  };
}

describe("series", () => {
  it("shifts months across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-03", -27)).toBe("2023-12");
  });

  it("undoes splits and face-value changes, and keeps real moves", () => {
    const points = [
      { date: "2015-04-14", value: 2600 },
      { date: "2015-04-15", value: 261 }, // 1:10 split
      { date: "2015-08-28", value: 270 },
      { date: "2015-08-30", value: 27_050 }, // ₹10 units become ₹1,000 units
      { date: "2015-09-01", value: 27_100 },
    ];
    const { points: adjusted, changes } = adjustUnitChanges(points);
    expect(changes).toEqual([
      { date: "2015-04-15", factor: 10 },
      { date: "2015-08-30", factor: 0.01 },
    ]);
    expect(adjusted.map((p) => Math.round(p.value))).toEqual([26_000, 26_100, 27_000, 27_050, 27_100]);
  });

  it("rejects a month-on-month jump that can only be a data error", () => {
    expect(() => assertNoJumps("x", months("2020-01", 3, (i) => [100, 110, 300][i] as number))).toThrow("x: 173% in 2020-03");
    expect(() => assertNoJumps("x", months("2020-01", 3, (i) => [100, 70, 80][i] as number))).not.toThrow();
  });

  it("keeps each month's last value and aligns series on common months", () => {
    expect(monthEnds([{ date: "2020-01-30", value: 1 }, { date: "2020-01-31", value: 2 }, { date: "2020-02-03", value: 3 }])).toEqual([
      { month: "2020-01", value: 2 },
      { month: "2020-02", value: 3 },
    ]);
    const a = months("2020-01", 4, (i) => i);
    const b = months("2020-02", 4, (i) => 10 + i);
    expect(alignMonthly({ a, b })).toEqual({ months: ["2020-02", "2020-03", "2020-04"], levels: { a: [1, 2, 3], b: [10, 11, 12] } });
  });

  it("reads Ken French's monthly rows (market = Mkt-RF + RF) and skips the annual ones", () => {
    const csv = [",Mkt-RF,SMB,HML,RF", "202609,  -0.95,  -2.92,  -1.76,   0.31", "202610,  -1.37,   0.62,   3.78,   0.36", "", " Annual Factors: January-December ", ",Mkt-RF,SMB,HML,RF", "  1927,  29.44,  -3.05,  -3.36,   3.12"].join("\r\n");
    const rows = parseFamaFrenchMarket(csv);
    expect(rows.map((r) => r.month)).toEqual(["2026-09", "2026-10"]);
    expect(rows[0]?.ret).toBeCloseTo(-0.0064, 6);
  });

  it("reads FRED's CSV and skips missing days", () => {
    expect(parseFredCsv("observation_date,DEXINUS\n1973-01-02,8.0200\n1973-01-03,\n1973-01-04,.\n")).toEqual([{ date: "1973-01-02", value: 8.02 }]);
  });
});

describe("tax", () => {
  it("makes Indian equity long-term after 12 months and US shares after 24", () => {
    expect(gainClass(rules, "india", 12)).toBe("equityShort");
    expect(gainClass(rules, "india", 13)).toBe("longExempt");
    expect(gainClass(rules, "us", 24)).toBe("slab");
    expect(gainClass(rules, "us", 25)).toBe("long");
    expect(gainClass(rules, "debt", 120)).toBe("slab");
    expect(fyOf("2026-03")).toBe(2025);
    expect(fyOf("2026-04")).toBe(2026);
  });

  it("exempts ₹1.25L of listed-equity long-term gains and taxes the rest at 12.5% plus cess", () => {
    const { tax } = yearTax({ ...emptyGains(), longExempt: 225_000 }, { short: [], long: [] }, 2025, rules);
    expect(tax).toBeCloseTo(100_000 * 0.125 * 1.04, 6);
  });

  it("sets long-term losses against long-term gains only, short-term losses against the highest rate first", () => {
    const { tax, carried } = yearTax({ slab: 100_000, equityShort: -40_000, long: -50_000, longExempt: 0 }, { short: [], long: [] }, 2025, rules);
    expect(tax).toBeCloseTo(60_000 * 0.312, 6);
    expect(carried.long).toEqual([{ fy: 2025, amount: 50_000 }]);
  });

  it("carries losses forward 8 years, oldest first", () => {
    const carried = { short: [{ fy: 2016, amount: 1_000 }, { fy: 2017, amount: 30_000 }], long: [] };
    const { tax, carried: left } = yearTax({ ...emptyGains(), slab: 20_000 }, carried, 2025, rules);
    expect(tax).toBe(0);
    expect(left.short).toEqual([{ fy: 2017, amount: 10_000 }]);
  });
});

describe("simulate", () => {
  const opts: SimOptions = { monthly: 1_000, tax: rules, costs: noCosts };

  it("sends new money to sleeves below target, in proportion to the gap", () => {
    const flows = flowsToward(weights({ india: 0.5, debt: 0.5 }), weights({ india: 100, debt: 0 }), 100);
    expect(flows.india).toBeCloseTo(0);
    expect(flows.debt).toBeCloseTo(100);
  });

  it("returns exactly the cash put in when prices never move", () => {
    const r = simulate(market(24, {}), fixedFlows(weights({ india: 0.6, debt: 0.4 })), opts);
    expect(r.afterTax).toBeCloseTo(24_000, 6);
    expect(r.returns.every((x) => Math.abs(x) < 1e-12)).toBe(true);
    expect(r.averageWeights.india).toBeCloseTo(0.6, 6);
  });

  it("taxes the final sale and pays yearly tax out of later SIPs", () => {
    // Debt doubles in the first month, then stays: every SIP after that buys at the new price.
    const m = market(14, { debt: (i) => (i === 0 ? 100 : 200) });
    const r = simulate(m, fixedFlows(weights({ debt: 1 })), opts);
    expect(r.afterTax).toBeCloseTo(15_000 - 1_000 * 0.312, 6);
  });

  it("harvesting the yearly exemption leaves more after tax when gains are large", () => {
    const m = market(60, { india: (i) => 100 * 1.04 ** i });
    const big = { ...opts, monthly: 50_000 };
    const plain = simulate(m, fixedFlows(weights({ india: 1 })), big);
    const harvested = simulate(m, fixedFlows(weights({ india: 1 })), { ...big, harvest: true });
    expect(harvested.afterTax).toBeGreaterThan(plain.afterTax);
    expect(harvested.sellMonths).toBeGreaterThan(0);
  });

  it("tilts new equity money towards the market that rose more", () => {
    const m = market(30, { us: (i) => 100 * 1.02 ** i });
    const decision = usTilt(weights({ india: 0.4, us: 0.4, debt: 0.2 }), 0.2).decide(m, 20, weights({}));
    expect(decision.target.us).toBeCloseTo(0.56, 6);
    expect(decision.target.india).toBeCloseTo(0.24, 6);
  });
});

describe("metrics and other tests", () => {
  it("finds the deepest fall and the longest time under a peak", () => {
    const s = riskStats([0.1, -0.5, 0.2, 0.5, 0.2]);
    expect(s.maxDrawdown).toBeCloseTo(-0.5, 6);
    expect(s.longestUnderwater).toBe(3);
  });

  it("builds the EMA series whose last value is ema()", () => {
    const closes = Array.from({ length: 30 }, (_, i) => 100 + Math.sin(i) * 5);
    const series = emaSeries(closes, 10);
    expect(series.slice(0, 9).every((v) => v === null)).toBe(true);
    expect(series.at(-1)).toBe(ema(closes, 10));
    expect(ema([], 10)).toBeNull();
  });

  it("counts how many of the last 12 rolling 3-year windows a fund trailed", () => {
    const index = months("2008-01", 120, (i) => 100 * 1.01 ** i);
    const laggard = { name: "laggard", levels: months("2008-01", 120, (i) => 100 * 1.008 ** i) };
    const rows = reviewRows(index, [laggard], ["2013-12"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.trailed).toBe(12);
    expect(rows[0]?.nextExcess).toBeLessThan(0);
  });

  it("with no dips below the EMA, the top-up plan keeps half its money in the liquid fund", () => {
    const equity = Array.from({ length: 900 }, (_, i) => ({ date: addDays("2010-01-01", i), value: 100 * 1.001 ** i }));
    const liquid = equity.map((p) => ({ date: p.date, value: 100 }));
    const [first] = emaTopupWindows(equity, liquid, 1, 0, 1_000, rules);
    expect(first).toBeDefined();
    expect(first!.topup).toBeLessThan(first!.plain);
  });
});
