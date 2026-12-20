import { describe, expect, it } from "vitest";
import { parseFrankfurterSeries, parseMfapiHistory, parseYahooHistory } from "../src/prices/sources";
import { backRolledBalances, daysFrom, lastOnOrBefore, netWorthOn, statementBalances } from "../src/valuation/history";

describe("net worth history", () => {
  it("rolls a known balance back through later movements", () => {
    const series = backRolledBalances("a", { date: "2026-03-10", balanceMinor: 1_000 }, [
      { date: "2026-03-01", amountMinor: 500 },
      { date: "2026-03-05", amountMinor: -200 },
      { date: "2026-03-05", amountMinor: 50 },
      { date: "2026-03-12", amountMinor: 999 }, // after the known balance: already outside it
    ]);
    expect(series.opening).toBe(650);
    expect(lastOnOrBefore(series.points, "2026-03-01")).toBe(1_150);
    expect(lastOnOrBefore(series.points, "2026-03-04")).toBe(1_150);
    expect(lastOnOrBefore(series.points, "2026-03-05")).toBe(1_000);
    expect(lastOnOrBefore(series.points, "2026-03-10")).toBe(1_000);
    expect(lastOnOrBefore(series.points, "2026-02-28")).toBeUndefined();
  });

  it("takes a statement's running balance at the end of each day, and its opening before the first row", () => {
    const series = statementBalances("s", [
      { date: "2026-01-02", amountMinor: -100, balanceMinor: 900 },
      { date: "2026-01-02", amountMinor: 300, balanceMinor: 1_200 },
      { date: "2026-01-09", amountMinor: -200, balanceMinor: 1_000 },
    ])!;
    expect(series.opening).toBe(1_000);
    expect(series.points).toEqual([
      { date: "2026-01-02", value: 1_200 },
      { date: "2026-01-09", value: 1_000 },
    ]);
  });

  it("values units held each day at that day's price, splits by person, and holds an IPO at its allotment price until it lists", () => {
    const days = netWorthOn({
      dates: daysFrom("2026-05-01", "2026-05-04"),
      accounts: new Map([
        ["demat", { platform: "Zerodha", currency: "INR", owners: [{ personId: "me", share: 1 }] }],
        ["us", { platform: "INDmoney", currency: "USD", owners: [{ personId: "me", share: 1 }] }],
        ["bank", { platform: "Bank A", currency: "INR", owners: [{ personId: "parent1", share: 0.5 }, { personId: "parent2", share: 0.5 }] }],
        ["linked-demat", { platform: "Zerodha", currency: "INR", owners: [{ personId: "me", share: 1 }] }],
        ["wallet", { platform: "INDmoney", currency: "USD", owners: [{ personId: "me", share: 1 }] }],
      ]),
      balances: [
        { accountId: "bank", points: [{ date: "2026-05-03", value: 10_000 }], opening: 20_000 },
        // The source reports this USD account's balance in rupees.
        { accountId: "wallet", points: [], opening: 5_000, currency: "INR" },
      ],
      trades: [
        { pool: "me/1", accountId: "demat", instrumentId: 1, date: "2026-04-01", kind: "buy", quantity: 10, price: 90, currency: "INR" },
        { pool: "me/1", accountId: "demat", instrumentId: 1, date: "2026-05-02", kind: "sell", quantity: 4, price: 100, currency: "INR" },
        { pool: "me/2", accountId: "demat", instrumentId: 2, date: "2026-05-02", kind: "buy", quantity: 5, price: 50, currency: "INR" },
        // An allotment another source reports, sold from the demat: the pool nets out, nothing left in either.
        { pool: "me/4", accountId: "linked-demat", instrumentId: 4, date: "2026-04-10", kind: "buy", quantity: 25, price: 400, currency: "INR" },
        { pool: "me/4", accountId: "demat", instrumentId: 4, date: "2026-04-14", kind: "sell", quantity: 25, price: 450, currency: "INR" },
      ],
      fixed: [{ accountId: "us", instrumentId: 3, personId: "me", quantity: 2, acquiredOn: "2026-05-04" }],
      instruments: new Map([
        [1, { assetClass: "equity" }],
        [2, { assetClass: "equity" }],
        [3, { assetClass: "equity" }],
        [4, { assetClass: "equity" }],
      ]),
      prices: new Map([
        [1, { currency: "INR", points: [{ date: "2026-04-30", value: 100 }, { date: "2026-05-03", value: 110 }] }],
        // Instrument 2 lists on 4 May.
        [2, { currency: "INR", points: [{ date: "2026-05-04", value: 70 }] }],
        [3, { currency: "USD", points: [{ date: "2026-05-04", value: 10 }] }],
      ]),
      fx: new Map([["USD", [{ date: "2026-05-01", value: 80 }, { date: "2026-05-04", value: 90 }]]]),
    });
    const value = (date: string, dimension: string, key: string) => days.find((d) => d.date === date)!.rows.find((r) => r.dimension === dimension && r.key === key)?.valueInrPaise;

    // 1 May: 10 units × ₹100, bank ₹200.00 before its first known day, wallet ₹50.00.
    expect(value("2026-05-01", "total", "family")).toBe(100_000 + 20_000 + 5_000);
    // 2 May: 6 units × ₹100 + 5 unlisted units at the ₹50 allotment price.
    expect(value("2026-05-02", "person_asset_class", "me:equity")).toBe(60_000 + 25_000);
    // 3 May: price ₹110; the bank's own balance, split between its owners.
    expect(value("2026-05-03", "person_platform", "parent1:Bank A")).toBe(5_000);
    expect(value("2026-05-03", "asset_class", "equity")).toBe(66_000 + 25_000);
    // 4 May: listed at ₹70; the US holding counts from the day it was bought: 2 × $10 × ₹90.
    expect(value("2026-05-04", "platform", "INDmoney")).toBe(180_000 + 5_000);
    expect(value("2026-05-04", "person", "me")).toBe(66_000 + 35_000 + 180_000 + 5_000);
    expect(days.every((d) => d.unpriced === 0)).toBe(true);
  });

  it("adds bonus units and spreads a split's units over the account's lots, as live valuation does", () => {
    const days = netWorthOn({
      dates: daysFrom("2026-05-01", "2026-05-03"),
      accounts: new Map([["demat", { platform: "Zerodha", currency: "INR", owners: [{ personId: "me", share: 1 }] }]]),
      balances: [],
      trades: [
        { pool: "me/1", accountId: "demat", instrumentId: 1, date: "2026-04-01", kind: "buy", quantity: 10, price: 90, currency: "INR" },
        { pool: "me/1", accountId: "demat", instrumentId: 1, date: "2026-05-02", kind: "bonus", quantity: 10, price: null, currency: "INR" },
        // A 1:2 split adds as many units as were held.
        { pool: "me/1", accountId: "demat", instrumentId: 1, date: "2026-05-03", kind: "split", quantity: 20, price: null, currency: "INR" },
      ],
      fixed: [],
      instruments: new Map([[1, { assetClass: "equity" }]]),
      prices: new Map([[1, { currency: "INR", points: [{ date: "2026-05-01", value: 100 }, { date: "2026-05-03", value: 50 }] }]]),
      fx: new Map(),
    });
    const total = (date: string) => days.find((d) => d.date === date)!.rows.find((r) => r.dimension === "total")?.valueInrPaise;
    expect(total("2026-05-01")).toBe(100_000);
    expect(total("2026-05-02")).toBe(200_000);
    expect(total("2026-05-03")).toBe(200_000);
  });

  it("reads past prices from mfapi, Yahoo and Frankfurter, oldest first", () => {
    expect(parseMfapiHistory({ data: [{ date: "05-12-2026", nav: "12.5" }, { date: "04-12-2026", nav: "12.0" }, { date: "bad", nav: "1" }] })).toEqual([
      { date: "2026-12-04", value: 12 },
      { date: "2026-12-05", value: 12.5 },
    ]);
    // Yahoo dates are the exchange's local day: 03:45 UTC is 09:15 in India.
    expect(
      parseYahooHistory({
        chart: { result: [{ meta: { gmtoffset: 19_800 }, timestamp: [1796355900, 1796442300], indicators: { quote: [{ close: [101.5, null] }] } }] },
      }),
    ).toEqual([{ date: "2026-12-04", value: 101.5 }]);
    expect(parseFrankfurterSeries({ rates: { "2026-12-04": { INR: 90.1 }, "2026-12-03": { INR: 89.9 } } }, "INR")).toEqual([
      { date: "2026-12-03", value: 89.9 },
      { date: "2026-12-04", value: 90.1 },
    ]);
  });
});
