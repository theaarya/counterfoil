import { describe, expect, it } from "vitest";
import { aggregateNetWorth } from "../src/valuation/aggregate";
import { addMonths, wholeMonthsBetween } from "../src/lib/dates";
import { depositValueMinor } from "../src/valuation/deposits";
import { createFxLookup } from "../src/valuation/fx";
import { runFifo, type FifoTxn } from "../src/valuation/fifo";
import { xirr } from "../src/valuation/xirr";

describe("xirr", () => {
  it("matches Excel's documented XIRR example", () => {
    const rate = xirr([
      { date: "2008-01-01", amount: -10000 },
      { date: "2008-03-01", amount: 2750 },
      { date: "2008-10-30", amount: 4250 },
      { date: "2009-02-15", amount: 3250 },
      { date: "2009-04-01", amount: 2750 },
    ]);
    expect(rate).toBeCloseTo(0.373362535, 6);
  });

  it("gives 10% for +10% over exactly one year, and -50% for a halving", () => {
    expect(xirr([{ date: "2025-01-01", amount: -1000 }, { date: "2026-01-01", amount: 1100 }])).toBeCloseTo(0.1, 9);
    expect(xirr([{ date: "2025-01-01", amount: -1000 }, { date: "2026-01-01", amount: 500 }])).toBeCloseTo(-0.5, 9);
  });

  it("falls back to bisection when Newton cannot reach a very large rate", () => {
    const rate = xirr([{ date: "2026-01-01", amount: -100 }, { date: "2026-01-31", amount: 300 }]);
    const expected = 3 ** (365 / 30) - 1;
    expect(rate).not.toBeNull();
    expect(Math.abs((rate as number) - expected) / expected).toBeLessThan(1e-6);
  });

  it("handles SIP-style flows with a loss", () => {
    const flows = [
      { date: "2025-01-05", amount: -5000 },
      { date: "2025-02-05", amount: -5000 },
      { date: "2025-03-05", amount: -5000 },
      { date: "2025-12-31", amount: 14000 },
    ];
    const rate = xirr(flows) as number;
    expect(rate).toBeLessThan(0);
    // Present value at the solved rate is ~0.
    const npv = flows.reduce((s, f) => s + f.amount / (1 + rate) ** ((Date.parse(f.date) - Date.parse("2025-01-05")) / 864e5 / 365), 0);
    expect(Math.abs(npv)).toBeLessThan(1e-4);
  });

  it("returns null when no rate exists", () => {
    expect(xirr([{ date: "2025-01-01", amount: -1 }, { date: "2025-06-01", amount: -1 }])).toBeNull();
    expect(xirr([{ date: "2025-01-01", amount: -1 }, { date: "2025-01-01", amount: 2 }])).toBeNull();
    expect(xirr([])).toBeNull();
  });
});

describe("runFifo", () => {
  const buy = (id: number, date: string, quantity: number, amountMinor: number, feesMinor = 0): FifoTxn => ({ id, date, kind: "buy", quantity, amountMinor, feesMinor });

  it("sells the oldest lots first and keeps the rest open", () => {
    const result = runFifo([
      buy(1, "2024-01-01", 10, 100_000),
      buy(2, "2024-06-01", 5, 60_000, 500),
      { id: 3, date: "2025-01-01", kind: "sell", quantity: 12, amountMinor: 180_000, feesMinor: 1_200 },
    ]);
    expect(result.realised).toEqual([
      { buyTxnId: 1, sellTxnId: 3, quantity: 10, acquiredOn: "2024-01-01", soldOn: "2025-01-01", costMinor: 100_000, proceedsMinor: 149_000 },
      { buyTxnId: 2, sellTxnId: 3, quantity: 2, acquiredOn: "2024-06-01", soldOn: "2025-01-01", costMinor: 24_200, proceedsMinor: 29_800 },
    ]);
    expect(result.open).toEqual([{ buyTxnId: 2, acquiredOn: "2024-06-01", quantity: 3, costPerUnitMinor: 12_100 }]);
    expect(result.oversold).toEqual([]);
  });

  it("orders same-day trades by execution time", () => {
    const result = runFifo([
      { id: 2, date: "2024-01-01", executedAt: "2024-01-01T06:00:00Z", kind: "sell", quantity: 1, amountMinor: 1_100, feesMinor: 0 },
      { ...buy(1, "2024-01-01", 1, 1_000), executedAt: "2024-01-01T04:00:00Z" },
    ]);
    expect(result.oversold).toEqual([]);
    expect(result.open).toEqual([]);
  });

  it("reports a sell larger than the known lots", () => {
    const result = runFifo([buy(1, "2024-01-01", 1, 1_000), { id: 2, date: "2024-02-01", kind: "sell", quantity: 3, amountMinor: 3_000, feesMinor: 0 }]);
    expect(result.oversold).toEqual([{ sellTxnId: 2, quantity: 2 }]);
  });

  it("adds bonus units at zero cost and spreads a split over open lots", () => {
    const result = runFifo([
      buy(1, "2024-01-01", 10, 10_000),
      { id: 2, date: "2024-03-01", kind: "bonus", quantity: 10, amountMinor: 0, feesMinor: 0 },
      { id: 3, date: "2024-06-01", kind: "split", quantity: 20, amountMinor: 0, feesMinor: 0 },
    ]);
    expect(result.open.map((l) => [l.quantity, l.costPerUnitMinor])).toEqual([[20, 500], [20, 0]]);
  });
});

describe("depositValueMinor", () => {
  it("compounds an FD quarterly and stops at maturity", () => {
    const fd = { kind: "FD" as const, principalMinor: 10_000_000, installmentMinor: null, ratePct: 7, compounding: "quarterly" as const, startDate: "2025-01-01", maturityDate: "2026-01-01" };
    expect(depositValueMinor(fd, "2026-01-01")).toBe(Math.round(10_000_000 * 1.0175 ** 4));
    expect(depositValueMinor(fd, "2027-06-01")).toBe(depositValueMinor(fd, "2026-01-01"));
    expect(depositValueMinor(fd, "2025-01-01")).toBe(10_000_000);
  });

  it("counts RD installments paid so far", () => {
    const rd = { kind: "RD" as const, principalMinor: null, installmentMinor: 100_000, ratePct: 6.7, compounding: "quarterly" as const, startDate: "2026-01-01", maturityDate: "2031-01-01" };
    expect(depositValueMinor(rd, "2026-01-01")).toBe(100_000);
    // Six installments (Jan–Jun) the day before the seventh falls due; seven on 1 July.
    const beforeSeventh = depositValueMinor(rd, "2026-06-30");
    expect(beforeSeventh).toBeGreaterThan(600_000);
    expect(beforeSeventh).toBeLessThan(620_000);
    expect(depositValueMinor(rd, "2026-07-01")).toBeGreaterThan(700_000);
  });

  it("counts an RD installment in a short month", () => {
    const rd = { kind: "RD" as const, principalMinor: null, installmentMinor: 100_000, ratePct: 0, compounding: "simple" as const, startDate: "2026-01-31", maturityDate: "2027-01-31" };
    expect(depositValueMinor(rd, "2026-02-27")).toBe(100_000);
    expect(depositValueMinor(rd, "2026-02-28")).toBe(200_000);
  });
});

describe("calendar months", () => {
  it("clamps to the month's last day", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(addMonths("2026-03-01", -3)).toBe("2025-12-01");
  });

  it("counts whole months only", () => {
    expect(wholeMonthsBetween("2026-01-31", "2026-02-28")).toBe(1);
    expect(wholeMonthsBetween("2026-01-15", "2026-02-14")).toBe(0);
    expect(wholeMonthsBetween("2026-01-15", "2027-01-15")).toBe(12);
  });
});

describe("createFxLookup", () => {
  it("returns the latest rate on or before a date", () => {
    const fxOn = createFxLookup([
      { base: "USD", rateDate: "2026-12-04", rate: 88.2 },
      { base: "USD", rateDate: "2026-12-01", rate: 87.9 },
      { base: "EUR", rateDate: "2026-12-04", rate: 101.5 },
    ]);
    expect(fxOn("USD", "2026-12-06")).toBe(88.2);
    expect(fxOn("USD", "2026-12-03")).toBe(87.9);
    expect(fxOn("USD", "2026-11-30")).toBeUndefined();
    expect(fxOn("INR", "2000-01-01")).toBe(1);
    expect(fxOn("GBP", "2026-12-06")).toBeUndefined();
  });
});

describe("aggregateNetWorth", () => {
  it("splits a joint account by share and sums each dimension", () => {
    const rows = aggregateNetWorth([
      { valueInrPaise: 1_000, assetClass: "cash", platform: "Bank A", owners: [{ personId: "parent1", share: 0.5 }, { personId: "parent2", share: 0.5 }] },
      { valueInrPaise: 3_000, assetClass: "equity", platform: "Zerodha", owners: [{ personId: "me", share: 1 }] },
      { valueInrPaise: -500, assetClass: "loans", platform: "Manual", owners: [{ personId: "me", share: 1 }] },
    ]);
    const get = (dimension: string, key: string) => rows.find((r) => r.dimension === dimension && r.key === key)?.valueInrPaise;
    expect(get("total", "family")).toBe(3_500);
    expect(get("person", "parent1")).toBe(500);
    expect(get("person", "me")).toBe(2_500);
    expect(get("asset_class", "loans")).toBe(-500);
    expect(get("platform", "Bank A")).toBe(1_000);
  });
});
