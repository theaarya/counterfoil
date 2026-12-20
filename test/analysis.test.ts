import { describe, expect, it } from "vitest";
import { cagr, fundStats, maxDrawdown, monthlyReturns, rolling3y } from "../src/analysis/fundstats";
import { computeSignal, ema, rsi, sma, zoneChanges, type Point } from "../src/analysis/indicators";
import { addDays } from "../src/lib/dates";

/** One close a day from `start`, `f(i)` for day i. */
function series(start: string, days: number, f: (i: number) => number): Point[] {
  return Array.from({ length: days }, (_, i) => ({ date: addDays(start, i), close: f(i) }));
}

describe("indicators", () => {
  it("averages the last closes and seeds the EMA with an SMA", () => {
    expect(sma([1, 2, 3, 4], 2)).toBe(3.5);
    expect(sma([1, 2], 3)).toBeNull();
    // Seed SMA(1,2,3) = 2, then 4×0.5 + 2×0.5 = 3.
    expect(ema([1, 2, 3, 4], 3)).toBe(3);
    expect(ema(Array(250).fill(7), 200)).toBeCloseTo(7, 9);
  });

  it("gives Wilder's RSI: 100 on only gains, about 50 on equal moves, null when too short", () => {
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 + i))).toBe(100);
    const even = rsi(Array.from({ length: 31 }, (_, i) => (i % 2 ? 101 : 100))) ?? 0;
    expect(Math.abs(even - 50)).toBeLessThan(3);
    expect(rsi([1, 2, 3])).toBeNull();
  });

  it("reads a steady climb as above its 200-day EMA, near its 52-week high", () => {
    const s = computeSignal(series("2025-01-01", 400, (i) => 100 + i * 0.1));
    expect(s.trend).toBe("above");
    expect(s.cross).toBe("golden");
    expect(s.drawdown).toBe("near_high");
    expect(s.fromHigh).toBe(0);
    expect(s.ret1y).toBeCloseTo((100 + 399 * 0.1) / (100 + 34 * 0.1) - 1, 6);
    expect(s.ret1m).not.toBeNull();
  });

  it("leaves nulls where the series is too short for an indicator", () => {
    const s = computeSignal(series("2026-01-01", 60, () => 10));
    expect(s.ema200).toBeNull();
    expect(s.trend).toBeNull();
    expect(s.sma50).toBe(10);
    expect(s.ret1y).toBeNull();
  });

  it("keeps a zone until the value is clearly past its edge", () => {
    // 1.8% above the EMA: still "above" if it was above yesterday, "near" if it was near.
    const flatThenStep = (last: number) => series("2025-01-01", 260, (i) => (i < 259 ? 100 : last));
    const atEdge = flatThenStep(101.8);
    expect(computeSignal(atEdge, { trend: "above" }).trend).toBe("above");
    expect(computeSignal(atEdge, { trend: "near" }).trend).toBe("near");
    expect(computeSignal(flatThenStep(101.2), { trend: "above" }).trend).toBe("near");
    expect(computeSignal(flatThenStep(97), { trend: "near" }).trend).toBe("below");
  });

  it("reports only zones that changed since yesterday", () => {
    const now = { trend: "near", rsi: "neutral", drawdown: "dip", cross: "golden" } as const;
    expect(zoneChanges(null, now)).toEqual([]);
    expect(zoneChanges({ trend: "above", rsi: "neutral", drawdown: "dip", cross: "golden" }, now)).toEqual([{ kind: "trend", from: "above", to: "near" }]);
  });
});

describe("fund statistics", () => {
  const daily = (annual: number) => (1 + annual) ** (1 / 365.25);

  it("annualises growth over 1, 3 and 5 years and leaves longer periods null", () => {
    const fund = series("2021-01-01", 4 * 365 + 5, (i) => 10 * daily(0.12) ** i);
    expect(cagr(fund, 1)).toBeCloseTo(0.12, 2);
    expect(cagr(fund, 3)).toBeCloseTo(0.12, 2);
    expect(cagr(fund, 5)).toBeNull();
  });

  it("measures beta, capture and how often the fund beat its benchmark over rolling 3 years", () => {
    // The benchmark wiggles monthly around 10% a year; the fund makes 1.5× each day's benchmark move.
    const bench = series("2019-01-01", 7 * 365, (i) => 100 * daily(0.1) ** i * (1 + 0.05 * Math.sin(i / 15)));
    const fund: Point[] = [{ date: (bench[0] as Point).date, close: 50 }];
    for (let i = 1; i < bench.length; i++) {
      const move = (bench[i] as Point).close / (bench[i - 1] as Point).close - 1;
      fund.push({ date: (bench[i] as Point).date, close: (fund[i - 1] as Point).close * (1 + 1.5 * move) });
    }
    const riskFree = series("2019-01-01", 7 * 365, (i) => 10 * daily(0.06) ** i);
    const asOf = (bench.at(-1) as Point).date;
    const s = fundStats(fund, bench, riskFree, asOf);
    expect(s.beta3y).toBeGreaterThan(1.35);
    expect(s.beta3y).toBeLessThan(1.65);
    expect(s.downCapture3y).toBeGreaterThan(1);
    expect(s.riskFree3y).toBeCloseTo(0.06, 2);
    expect(s.volatility3y).toBeGreaterThan(0);
    expect(s.sharpe3y).not.toBeNull();
    expect(s.sortino3y).not.toBeNull();
    expect(s.maxDrawdown3y).toBeLessThan(0);
    expect(s.rollingWindows).toBeGreaterThan(100);
    expect(s.rolling3yBeatShare).not.toBeNull();
  });

  it("counts a steadier, faster fund as beating its benchmark in every window", () => {
    const bench = series("2019-01-01", 5 * 365, (i) => 100 * daily(0.1) ** i);
    const fund = series("2019-01-01", 5 * 365, (i) => 100 * daily(0.13) ** i);
    const roll = rolling3y(fund, bench);
    expect(roll.beatShare).toBe(1);
    expect(roll.median).toBeCloseTo(0.13, 2);
  });

  it("needs 36 whole months for monthly returns and finds the worst fall", () => {
    const short = series("2025-01-01", 400, () => 10);
    expect(monthlyReturns(short, "2026-02-01")).toBeNull();
    const dip = series("2024-01-01", 100, (i) => (i < 50 ? 100 : i < 60 ? 70 : 110));
    expect(maxDrawdown(dip, "2024-01-01")).toBeCloseTo(-0.3, 6);
  });
});

describe("tax 2026-27", async () => {
  const { NO_INCOME, roomFor, taxFor, presumptiveIncome } = await import("../src/analysis/tax");
  const newRegime = { regime: "new" as const, age: 50 };

  it("charges nothing up to ₹12 lakh of slab income under the new regime, then at most the excess", () => {
    expect(taxFor({ ...NO_INCOME, normal: 1_200_000 }, newRegime).total).toBe(0);
    // ₹12.1 lakh: slab tax 61,500 is capped at the ₹10,000 above 12 lakh, plus 4% cess.
    expect(taxFor({ ...NO_INCOME, normal: 1_210_000 }, newRegime).total).toBeCloseTo(10_400, 0);
    // ₹20 lakh: 0 + 20k + 40k + 60k + 80k = 2,00,000, plus cess.
    expect(taxFor({ ...NO_INCOME, normal: 2_000_000 }, newRegime).total).toBeCloseTo(208_000, 0);
  });

  it("lets unused basic exemption and the ₹1.25 lakh allowance cover equity gains", () => {
    // No other income: ₹4 lakh exemption + ₹1.25 lakh allowance = ₹5.25 lakh of long-term equity gains tax-free.
    expect(taxFor({ ...NO_INCOME, ltcgEquity: 525_000 }, newRegime).total).toBe(0);
    expect(taxFor({ ...NO_INCOME, ltcgEquity: 625_000 }, newRegime).total).toBeCloseTo(100_000 * 0.125 * 1.04, 0);
    // The rebate never covers special-rate gains: ₹10 lakh slab income uses the exemption, so all STCG is taxed.
    expect(taxFor({ ...NO_INCOME, normal: 1_000_000, stcgEquity: 100_000 }, newRegime).total).toBeCloseTo(20_000 * 1.04, 0);
  });

  it("finds the tax-free room left and the rate after it", () => {
    const parent = roomFor("normal", NO_INCOME, newRegime);
    expect(parent.taxFree).toBeGreaterThan(1_195_000);
    expect(parent.taxFree).toBeLessThanOrEqual(1_200_000);
    const earner = roomFor("normal", { ...NO_INCOME, normal: 2_500_000 }, newRegime);
    expect(earner.taxFree).toBe(0);
    expect(earner.rateAfter).toBeCloseTo(0.312, 3);
    expect(roomFor("ltcgEquity", { ...NO_INCOME, normal: 2_500_000 }, newRegime).taxFree).toBeGreaterThan(124_000);
    // A small short-term gain becomes taxable once slab income uses up the ₹4L exemption: a one-off, not the end of the room.
    const withGain = roomFor("normal", { ...NO_INCOME, stcgEquity: 1_900 }, newRegime);
    expect(withGain.taxFree).toBeGreaterThan(1_190_000);
    expect(withGain.taxFree).toBeLessThanOrEqual(1_200_000);
  });

  it("counts half the receipts as presumptive income, up to the receipts limit", () => {
    expect(presumptiveIncome(2_000_000)).toBe(1_000_000);
    expect(presumptiveIncome(8_000_000)).toBeNull();
  });
});

describe("fund overlap", () => {
  const h = (isin: string, weight: number, asset = "Equity") => ({ isin, name: isin, asset, weight });
  const a = { id: 1, name: "A", value: 60_000, holdings: [h("X", 10), h("Y", 5), h("Z", 3), h("CASH", 20, "Money Market")] };
  const b = { id: 2, name: "B", value: 40_000, holdings: [h("X", 4), h("Y", 8), h("W", 50)] };
  const gold = { id: 3, name: "Gold", value: 10_000, holdings: [h("G", 99, "Gold")] };

  it("adds the smaller weight of each shared stock, and leaves funds without equity out", async () => {
    const { pairOverlaps, overlapWord } = await import("../src/analysis/overlap");
    expect(pairOverlaps([a, b, gold])).toEqual([{ a: "A", b: "B", overlap: 9, common: 2 }]);
    expect([overlapWord(9), overlapWord(30), overlapWord(60)]).toEqual(["different", "partly alike", "largely the same"]);
  });

  it("weights each stock by what is held in each fund, plus shares held directly", async () => {
    const { lookThrough } = await import("../src/analysis/overlap");
    const look = lookThrough([a, b], [{ isin: "X", name: "X", value: 10_000 }], 2);
    // X: 6,000 + 1,600 + 10,000 = 17,600 of 110,000; W: 20,000.
    expect(look.top.map((e) => [e.isin, Number(e.share.toFixed(4)), e.via, e.direct])).toEqual([
      ["W", 0.1818, ["B"], false],
      ["X", 0.16, ["A", "B"], true],
    ]);
  });
});

describe("readings", () => {
  const row = (over: Partial<import("../src/db/markets").SignalRow>): import("../src/db/markets").SignalRow => ({
    series: "nse:Nifty 50", label: "Nifty 50", asOf: "2026-12-11", close: 100, sma50: null, sma200: null, ema200: null, distEma200: 0.032, rsi14: 50,
    high52w: 110, low52w: 80, fromHigh: -0.03, ret1m: null, ret3m: null, ret6m: null, ret1y: 0.1, trend: "above", rsiZone: "neutral", drawdownZone: "near_high", cross: null, ...over,
  });

  it("reads a direction from five checks, with notes on stretched or tested trends", async () => {
    const { technicalView } = await import("../src/analysis/reading");
    const up = technicalView(row({ sma50: 95, sma200: 90, ret3m: 0.05, rsi14: 60 }));
    expect([up.label, up.score, up.checks.map((c) => c.bull)]).toEqual(["Strong uptrend", 5, [true, true, true, true, true]]);
    const mixed = technicalView(row({ trend: "near", distEma200: 0.01, sma50: 105, sma200: 100, ret3m: -0.02, rsi14: 50 }));
    expect([mixed.label, mixed.score, mixed.checks.map((c) => c.bull)]).toEqual(["Sideways", -1, [null, true, false, false, null]]);
    expect(mixed.notes).toContain("Sitting on its 200-day average, where long-term trends hold or break.");
    const down = technicalView(row({ trend: "below", distEma200: -0.12, sma50: 110, sma200: 120, ret3m: -0.15, rsi14: 25, rsiZone: "oversold", fromHigh: -0.22, drawdownZone: "bear" }));
    expect([down.label, down.dir]).toEqual(["Strong downtrend", "down"]);
    expect(down.notes).toEqual(["RSI under 30: fell fast; short bounces are common.", "22% below its 52-week high: a bear market for it."]);
  });

  it("reads trend, mood, flows, value and the US in a line each, and your holdings' directions apart", async () => {
    const { marketReading, portfolioReading } = await import("../src/analysis/reading");
    const reading = (k: string, value: number) => [k, { asOf: "2026-12-11", value }] as const;
    const lines = marketReading(
      {
        indices: [row({ sma50: 95, sma200: 90, ret3m: 0.05, rsi14: 60 }), row({ series: "nse:Nifty Bank", trend: "below", distEma200: -0.05, sma50: 90, sma200: 100, ret3m: -0.1, rsi14: 40 })],
        readings: Object.fromEntries([reading("mmi", 38), reading("vix", 14.2), reading("pe:Nifty 50", 22.1), reading("pe_pct:Nifty 50", 85), reading("us_vix", 13), reading("spx_vs_125d", 0.04)]),
        fpi5d: null, fpi20d: -12_000, mf5d: null, mf20d: 15_000, paired5d: null, paired20d: { fpi: -12_000, mf: 15_000 }, events: [], news: [],
      },
    );
    expect(lines.map((l) => [l.topic, l.dir, l.text])).toEqual([
      ["Trend", "up", "Nifty 50 strong uptrend, 3.2% above its 200-day average, near its high; 1 of 2 indices rising"],
      ["Mood", "down", "fear (38/100), VIX normal (14.2)"],
      ["Money", "up", "Foreign investors sold ₹12,000 cr in 20 days; Indian funds bought more (₹15,000 cr)"],
      ["Value", "down", "Nifty P/E 22.1: expensive for its history, above 85% of past days"],
      ["US", "up", "S&P 500 4.0% above its 6-month average, VIX calm (13.0)"],
    ]);
    const yours = portfolioReading(
      [
        row({ label: "A", sma50: 95, sma200: 90, ret3m: 0.05, rsi14: 60 }),
        row({ label: "B", trend: "near", sma50: 105, sma200: 100, ret3m: -0.02 }),
        row({ label: "C", trend: "below", distEma200: -0.1, sma50: 90, sma200: 100, ret3m: -0.1, rsi14: 40 }),
      ],
      [],
      null,
      0.6,
    );
    expect(yours.map((l) => [l.topic, l.dir, l.text])).toEqual([["Yours", "flat", "1 of 3 rising, 1 sideways (B), 1 falling (C)"]]);
  });

  it("reads money flows over the longest window collected so far", async () => {
    const { marketReading } = await import("../src/analysis/reading");
    const base = { indices: [], events: [], news: [], fpi20d: null, mf20d: null, paired20d: null };
    const five = marketReading({ ...base, readings: {}, fpi5d: 3_000, mf5d: -500, paired5d: { fpi: 3_000, mf: -500 } });
    expect(five.map((l) => l.text)).toEqual(["Foreign investors bought ₹3,000 cr in 5 days; Indian funds sold ₹500 cr"]);
    const day = marketReading({ ...base, readings: { fpi_equity_cr: { value: -800, asOf: "2026-12-11" } }, fpi5d: null, mf5d: null, paired5d: null });
    expect(day.map((l) => [l.dir, l.text])).toEqual([["down", "Foreign investors sold ₹800 cr on the last day reported"]]);
  });

  it("sets fund flows beside foreign ones only over the same days", async () => {
    const { marketReading } = await import("../src/analysis/reading");
    // SEBI's last 5 days end three days before NSDL's: those sums cover different weeks.
    const o = { indices: [], events: [], news: [], fpi20d: null, mf20d: null, paired20d: null, fpi5d: -3_200, mf5d: 250, paired5d: null };
    const reading = (k: string, value: number, asOf: string) => [k, { value, asOf }] as const;
    expect(marketReading({ ...o, readings: {} }).map((l) => l.text)).toEqual(["Foreign investors sold ₹3,200 cr in 5 days"]);
    const days = marketReading({ ...o, fpi5d: null, readings: Object.fromEntries([reading("fpi_equity_cr", -1_000, "2026-12-11"), reading("mf_equity_cr", 50, "2026-12-08")]) });
    expect(days.map((l) => l.text)).toEqual(["Foreign investors sold ₹1,000 cr on the last day reported"]);
  });

  it("counts only Indian indices in the Nifty's trend line", async () => {
    const { marketReading } = await import("../src/analysis/reading");
    const up = { sma50: 95, sma200: 90, ret3m: 0.05, rsi14: 60 };
    const lines = marketReading({
      indices: [row(up), row({ ...up, series: "yahoo:^GSPC", label: "S&P 500" }), row({ series: "nse:Nifty Bank", trend: "below", distEma200: -0.05, sma50: 90, sma200: 100, ret3m: -0.1, rsi14: 40 })],
      readings: {}, fpi5d: null, fpi20d: null, mf5d: null, mf20d: null, paired5d: null, paired20d: null, events: [], news: [],
    });
    expect(lines[0]?.text).toMatch(/; 1 of 2 indices rising$/);
  });

  it("says what share of 3-year periods a fund beat its index in, never a count it can't back", async () => {
    const { verdictFor } = await import("../src/analysis/advice");
    // 250 windows in the fund's history, but its index fund only covers some of them: the share is of those.
    const fund = { plan: "direct" as const, category: "Equity Scheme - Flexi Cap Fund", expenseRatio: 0.6, return1y: 0.1, index1y: 0.09, indexName: "Nifty 500", beatShare: 0.47, windows: 250 };
    const v = verdictFor({ instrumentId: 1, name: "Flexi Cap Fund A", kind: "mf", assetClass: "equity", currency: "INR", value: 100, fund }, 1_000);
    expect(v).toMatchObject({ word: "watch", reason: expect.stringMatching(/^beat its index in 47% of 3-year periods/) });
  });

  it("says whether a fund earns its place", async () => {
    const { fundVerdict } = await import("../src/analysis/reading");
    const card = (beat: number | null, down: number | null) => ({ rolling3yBeatShare: beat, downCapture3y: down }) as import("../src/db/markets").FundCard;
    expect(fundVerdict(card(0.8, 0.8), 0.6, 0.9)).toMatchObject({ dir: "up", text: "Usually beats its index and falls less than the market" });
    expect(fundVerdict(card(0.25, 1.1), 0.6, 0.9)).toMatchObject({ dir: "down", text: "Usually trails its index (beat it 25% of the time) and falls more than the market; an index fund would likely have done better" });
    expect(fundVerdict(card(null, null), 0.6, 0.9)).toBeNull();
  });
});
