import { describe, expect, it } from "vitest";
import { checksFor, type CheckInput } from "../src/analysis/checks";
import { oddPayments, regularBuys, type SeenPayment } from "../src/analysis/sips";
import { signalWords } from "../src/dashboard/markets";
import { closesOf, closesStatement, type SignalRow } from "../src/db/markets";
import { addDays } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

const TODAY = "2026-12-20";

describe("regular buys", () => {
  const buys = (every: number, count: number, last: string, minor = 500_000) => Array.from({ length: count }, (_, i) => ({ instrumentId: 1, name: "Gold", date: addDays(last, -every * i), minor }));
  it("reads a rhythm off the buys, with when the next would show", () => {
    expect(regularBuys(buys(7, 6, "2026-12-16"), TODAY)).toMatchObject([{ every: "week", usualMinor: 500_000, next: "2026-12-23", late: 0, monthMinor: 4 * 500_000 }]);
    expect(regularBuys(buys(30, 4, "2026-12-07"), TODAY)).toMatchObject([{ every: "month", next: "2027-01-06" }]);
  });
  it("calls one late after the days units take, stopped after a whole rhythm more, and sees none in scattered buys", () => {
    expect(regularBuys(buys(30, 4, "2026-11-13"), TODAY)).toMatchObject([{ next: "2026-12-13", late: 2 }]);
    expect(regularBuys(buys(7, 6, "2026-11-20"), TODAY)).toEqual([]);
    expect(regularBuys(buys(7, 2, "2026-12-16"), TODAY)).toEqual([]);
    expect(regularBuys(["2026-12-10", "2026-12-01", "2026-09-01", "2026-03-01"].map((date) => ({ instrumentId: 1, name: "X", date, minor: 1 })), TODAY)).toEqual([]);
  });
});

describe("payments that look odd", () => {
  const paid = (over: Partial<SeenPayment>): SeenPayment => ({ id: 1, date: "2026-12-10", payee: "Shop", minor: 120_000, before: 0, charge: false, ...over });
  it("names one paid twice, a bank charge and a large one to someone new, and leaves habits alone", () => {
    expect(oddPayments([paid({}), paid({ id: 2 })]).map((o) => [o.id, o.why])).toEqual([[2, "twice"]]);
    expect(oddPayments([paid({ before: 9 }), paid({ id: 2, before: 9 })])).toEqual([]);
    expect(oddPayments([paid({ date: "2026-12-07" }), paid({ id: 2 })])).toEqual([]);
    expect(oddPayments([paid({ charge: true, minor: 17_700 }), paid({ id: 2, charge: true, minor: 1_770 })]).map((o) => o.why)).toEqual(["charge"]);
    expect(oddPayments([paid({ minor: 2_000_000 }), paid({ id: 2, payee: "B", minor: 2_000_000, before: 3 }), paid({ id: 3, payee: "C", minor: 2_000_000, before: null })]).map((o) => [o.id, o.why])).toEqual([[1, "new"]]);
  });
});

describe("five checks on a holding", () => {
  const signal = (over: Partial<SignalRow> = {}): SignalRow => ({
    series: "ins:1", label: "X", asOf: TODAY, close: 100, sma50: 95, sma200: 90, ema200: 95, distEma200: 0.05, rsi14: 60, high52w: 102, low52w: 70, fromHigh: -0.02, ret1m: 0.01, ret3m: 0.05, ret6m: 0.08, ret1y: 0.2, trend: "above", rsiZone: "neutral", drawdownZone: "near_high", cross: null, ...over,
  });
  const fund = { plan: "direct" as const, category: "flexi cap", expenseRatio: 0.6, return1y: 0.2, index1y: 0.1, indexName: "Nifty 500", beatShare: 0.8, windows: 24 };
  const input = (over: Partial<CheckInput> = {}): CheckInput => ({ holding: { kind: "mf", name: "Sample Fund", assetClass: "equity", fund }, signal: signal(), verdict: { word: "continue", reason: "usually beats its index" }, news: [], index1y: 0.1, indexName: "Nifty 50", today: TODAY, ...over });
  it("calls only a holding with nothing against it strong", () => {
    const all = checksFor(input());
    expect(all.list.map((c) => c.mark)).toEqual([true, true, true, true, true]);
    expect([all.strong, all.good, all.of]).toEqual([true, 5, 5]);
    expect(checksFor(input({ signal: signal({ distEma200: 0.3 }) })).strong).toBe(false);
    const bad = checksFor(input({ news: [{ title: "Fraud found", publishedAt: "2026-12-15T00:00:00Z", matters: 0.9, tone: null }] }));
    expect([bad.strong, bad.list.at(-1)!.mark]).toEqual([false, false]);
    // News read as good is shown and counts for it; anything else telling beside it is the one to look at.
    const good = { title: "Profit doubles", publishedAt: "2026-12-16T00:00:00Z", matters: 0.9, tone: 0.9 };
    expect(checksFor(input({ news: [good] })).list.at(-1)).toEqual({ label: "News", mark: true, says: "Profit doubles" });
    expect(checksFor(input({ news: [good, { ...good, title: "Fraud found", tone: -0.9 }] })).list.at(-1)).toMatchObject({ mark: false, says: "Fraud found" });
    // Bad news counts from where the week's count has it; an unread repeat of good news doesn't, a new unread story does.
    expect(checksFor(input({ news: [{ ...good, title: "Recall widens", matters: 0.6, tone: -0.9 }] })).list.at(-1)).toMatchObject({ mark: false, says: "Recall widens" });
    const unread = { ...good, publishedAt: "2026-12-17T00:00:00Z", tone: null };
    expect(checksFor(input({ news: [{ ...unread, title: "Quarter's profit doubles" }, good] })).list.at(-1)).toMatchObject({ mark: true, says: "Profit doubles" });
    expect(checksFor(input({ news: [{ ...unread, title: "Auditor resigns" }, good] })).list.at(-1)).toMatchObject({ mark: false, says: "Auditor resigns" });
    // Old news, and chatter, count for nothing.
    expect(checksFor(input({ news: [{ title: "Old", publishedAt: "2026-11-01T00:00:00Z", matters: 0.9, tone: null }, { title: "Opinion", publishedAt: "2026-12-19T00:00:00Z", matters: 0.1, tone: null }] })).strong).toBe(true);
  });
  it("reads a fund's plan off its name until its record is in", () => {
    const cost = (name: string) => checksFor(input({ holding: { kind: "mf", name, assetClass: "equity", fund: null } })).list[3]!;
    expect(cost("SAMPLE FLEXI CAP FUND - DIRECT PLAN")).toMatchObject({ mark: true, says: "Direct plan" });
    expect(cost("Sample Flexi Cap Fund Regular Growth")).toMatchObject({ mark: false });
    expect(cost("Sample Flexi Cap Fund")).toMatchObject({ mark: null });
  });

  it("never calls a thing strong on checks that don't apply", () => {
    const coin = checksFor(input({ holding: { kind: "crypto", name: "Sample Coin", assetClass: "crypto", fund: null }, signal: null, verdict: { word: "none", reason: "" }, index1y: null }));
    expect(coin.strong).toBe(false);
    expect(coin.list.filter((c) => c.mark === null).length).toBeGreaterThanOrEqual(3);
  });
});

describe("market changes in plain words", () => {
  it("say which way it moved, and what changes like it meant when tested", () => {
    expect(signalWords({ kind: "trend", fromZone: "near", toZone: "below" })).toMatchObject({ way: "down", before: expect.stringContaining("earned less than staying in") });
    // One zone, two opposite ways in.
    expect(signalWords({ kind: "rsi", fromZone: "oversold", toZone: "neutral" }).text).toBe("stopped falling fast");
    expect(signalWords({ kind: "rsi", fromZone: "overbought", toZone: "neutral" }).text).toBe("stopped rising fast");
    expect(signalWords({ kind: "drawdown", fromZone: "correction", toZone: "dip" }).way).toBe("up");
    expect(signalWords({ kind: "drawdown", fromZone: "near_high", toZone: "dip" }).way).toBe("down");
    expect(signalWords({ kind: "drawdown", fromZone: "bear", toZone: "correction" }).way).toBe("up");
  });
});

describe("a price line", () => {
  it("takes the last close on or before each day, and none before the first", async () => {
    const db = createTestDb();
    await db.batch([["2026-12-01", 100], ["2026-12-04", 110], ["2026-12-10", 120]].map(([d, close]) => db.prepare("INSERT INTO series_daily (series, as_of, close, source) VALUES ('ins:1', ?, ?, 'test')").bind(d, close)));
    const { results } = await closesStatement(db, ["ins:1", "ins:2"], "2026-11-30", "2026-12-10", 11).all();
    const lines = closesOf(results);
    expect([...lines.keys()]).toEqual(["ins:1"]);
    expect(lines.get("ins:1")!.map((p) => p.value)).toEqual([100, 100, 100, 110, 110, 110, 110, 110, 110, 120]);
    expect(lines.get("ins:1")!.at(-1)!.date).toBe("2026-12-10");
  });
});
