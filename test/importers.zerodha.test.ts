import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guessInstrument, parseZerodhaTradebook } from "../src/importers/zerodha";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

describe("parseZerodhaTradebook", () => {
  it("parses equity trades with IST times converted to UTC", () => {
    const trades = parseZerodhaTradebook(fixture("zerodha-eq-fy24.csv"));
    expect(trades).toHaveLength(3);
    expect(trades[0]).toMatchObject({
      symbol: "TESTCO",
      segment: "EQ",
      side: "buy",
      tradeDate: "2024-04-02",
      executedAt: "2024-04-02T04:00:00.000Z",
      quantity: 10,
      price: 100,
      amountMinor: 100_000,
      dedupeKey: "zerodha:EQ:NSE:1001:1300000000000001",
    });
    expect(trades[1]?.amountMinor).toBe(60_250);
  });

  it("gives a trade repeated in an overlapping export the same dedupe key", () => {
    const first = parseZerodhaTradebook(fixture("zerodha-eq-fy24.csv"));
    const second = parseZerodhaTradebook(fixture("zerodha-eq-fy25.csv"));
    const keys = new Set(first.map((t) => t.dedupeKey));
    expect(second.filter((t) => keys.has(t.dedupeKey))).toHaveLength(1);
  });

  it("parses MF trades with a BOM and quoted scheme names", () => {
    const trades = parseZerodhaTradebook(fixture("zerodha-mf.csv"));
    expect(trades.map((t) => t.segment)).toEqual(["MF", "MF", "MF"]);
    expect(trades[1]?.symbol).toBe('SAMPLE "INCOME", DEBT FUND - DIRECT');
    expect(trades[0]?.amountMinor).toBe(Math.round(12.345 * 40.5 * 100));
  });

  it("rejects a file that is not a tradebook", () => {
    expect(() => parseZerodhaTradebook("date,amount\n2025-01-01,5")).toThrow(/missing symbol/);
  });

  it("rejects an unknown trade type", () => {
    const bad = fixture("zerodha-eq-fy24.csv").replace(",buy,", ",bonus,");
    expect(() => parseZerodhaTradebook(bad)).toThrow(/trade_type/);
  });
});

describe("guessInstrument", () => {
  it("prefers the NSE ticker and spots gold ETFs", () => {
    expect(guessInstrument("GOLDBEES", "EQ", true)).toEqual({ kind: "etf", assetClass: "gold", ticker: "GOLDBEES.NS" });
    expect(guessInstrument("NIFTYBEES", "EQ", true)).toEqual({ kind: "etf", assetClass: "equity", ticker: "NIFTYBEES.NS" });
    expect(guessInstrument("BSEONLY", "EQ", false)).toEqual({ kind: "stock", assetClass: "equity", ticker: "BSEONLY.BO" });
    expect(guessInstrument("ANY FUND", "MF", false).kind).toBe("mf");
  });
});
