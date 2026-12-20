import { describe, expect, it } from "vitest";
import {
  assetClassForCategory,
  goldInrPerGram,
  parseAmfiNavAll,
  parseCoinGecko,
  parseFrankfurter,
  parseMfapiLatest,
  parseYahooChart,
} from "../src/prices/sources";

// Each source's real shape; values are synthetic.
describe("price parsers", () => {
  it("reads mfapi latest NAV and category", () => {
    const quote = parseMfapiLatest({
      meta: { scheme_name: "Sample Flexi Cap Fund - Direct Plan - Growth", scheme_category: "Equity Scheme - Flexi Cap Fund", scheme_code: 100001 },
      data: [{ date: "04-12-2026", nav: "96.35960" }],
      status: "SUCCESS",
    });
    expect(quote).toEqual({ price: 96.3596, date: "2026-12-04", currency: "INR", schemeName: "Sample Flexi Cap Fund - Direct Plan - Growth", category: "Equity Scheme - Flexi Cap Fund" });
    expect(() => parseMfapiLatest({ status: "FAIL" })).toThrow(/no NAV/);
  });

  it("maps ISINs to AMFI scheme codes with their section category", () => {
    const text = [
      "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date",
      " ",
      "Open Ended Schemes(Equity Scheme - Flexi Cap Fund)",
      " ",
      "Sample Mutual Fund",
      " ",
      "100001;INF000M01015;-;Sample Flexi Cap Fund;Direct Plan;Growth Option;96.3596;04-Dec-2026",
      "Open Ended Schemes(Debt Scheme - Liquid Fund)",
      "100002;INF000M01023;INF000M01031;Sample Liquid Fund;Direct Plan;IDCW Option;1000.1;04-Dec-2026",
      "100003;INF000M01049;-;Unwanted Fund;Direct Plan;Growth Option;10;04-Dec-2026",
    ].join("\n");
    const found = parseAmfiNavAll(text, new Set(["INF000M01015", "INF000M01031"]));
    expect(found.get("INF000M01015")).toEqual({ schemeCode: "100001", name: "Sample Flexi Cap Fund", category: "Equity Scheme - Flexi Cap Fund", nav: 96.3596, date: "2026-12-04" });
    expect(found.get("INF000M01031")?.category).toBe("Debt Scheme - Liquid Fund");
    expect(found.size).toBe(2);
  });

  it("classifies SEBI categories", () => {
    expect(assetClassForCategory("Equity Scheme - Flexi Cap Fund")).toBe("equity");
    expect(assetClassForCategory("Debt Scheme - Liquid Fund")).toBe("debt");
    expect(assetClassForCategory("Hybrid Scheme - Arbitrage Fund")).toBe("hybrid");
    expect(assetClassForCategory("Other Scheme - FoF Domestic", "Sample Gold Fund of Fund")).toBe("gold");
    expect(assetClassForCategory("Other Scheme - Index Funds")).toBe("equity");
  });

  it("reads a Yahoo chart quote on the exchange's own date", () => {
    const quote = parseYahooChart({
      chart: { result: [{ meta: { currency: "INR", symbol: "SAMPLE.NS", regularMarketPrice: 15.42, regularMarketTime: 1796463000, gmtoffset: 19800 } }], error: null },
    });
    expect(quote).toEqual({ price: 15.42, date: new Date((1796463000 + 19800) * 1000).toISOString().slice(0, 10), currency: "INR" });
    expect(() => parseYahooChart({ chart: { result: null, error: { code: "Not Found" } } })).toThrow(/no quote/);
  });

  it("reads Frankfurter and CoinGecko", () => {
    expect(parseFrankfurter({ amount: 1, base: "USD", date: "2026-12-04", rates: { INR: 92.98 } }, "INR")).toEqual({ rate: 92.98, date: "2026-12-04" });
    const btc = parseCoinGecko({ bitcoin: { inr: 4_323_537, usd: 46_499, last_updated_at: 1796563848 } }, "bitcoin", "inr");
    expect(btc).toMatchObject({ price: 4_323_537, currency: "INR" });
    expect(() => parseCoinGecko({}, "bitcoin", "inr")).toThrow(/missing/);
  });

  it("derives INR per gram of gold", () => {
    expect(goldInrPerGram(3110.34768, 90)).toBeCloseTo(9000, 6);
  });
});
