import { describe, expect, it } from "vitest";
import type { FundFact, HoldingFact, Mix } from "../src/analysis/advice";
import { checkHoldings, type HoldingNews } from "../src/analysis/checks";
import { meanings, questions, todoOf } from "../src/analysis/decide";
import type { MarketOverview } from "../src/db/markets";

const TODAY = "2026-12-21";
const LIMIT = 10;
const fund = (o: Partial<FundFact> = {}): FundFact => ({ plan: "direct", category: "Equity Scheme - Flexi Cap Fund", expenseRatio: 0.6, return1y: 0.1, index1y: 0.1, indexName: "Nifty 500", beatShare: 0.8, windows: 100, ...o });
const holding = (instrumentId: number, name: string, value: number, o: Partial<HoldingFact> = {}): HoldingFact => ({ instrumentId, name, kind: "mf", assetClass: "equity", currency: "INR", value, fund: fund(), ...o });
const story = (instrumentId: number, tone: number | null): HoldingNews => ({ subject: `ins:${instrumentId}`, title: `Story about ${instrumentId}`, url: "https://news.test/1", publisher: "Test", publishedAt: "2026-12-19T05:00:00Z", matters: 0.95, tone });

const GOOD = holding(1, "Steady Fund Direct", 500_000);
const GOLD = holding(2, "Gold ETF", 300_000, { kind: "etf", assetClass: "gold", fund: null });
const SMALL_US = holding(3, "Small US Share", 50_000, { kind: "stock", currency: "USD", fund: null });
const check = (list: HoldingFact[], news: HoldingNews[] = []) => checkHoldings(list, new Map(), news, { india: 0.1, us: 0.2 }, TODAY, LIMIT / 100);
const ask = (list: HoldingFact[], o: { news?: HoldingNews[]; target?: Mix | null; family?: HoldingFact[] } = {}) =>
  Object.fromEntries(questions({ held: check(list, o.news), family: o.family ?? list, target: o.target ?? null, limitPercent: LIMIT, name: (h) => h.name, day: (d) => d }).map((q) => [q.key, q]));

describe("what a holding asks for", () => {
  const todo = (h: HoldingFact, news: HoldingNews[] = []) => todoOf(check([h, GOOD, GOLD], news).find((c) => c.fact.instrumentId === h.instrumentId)!).says;

  it("names cost, size, a trailing fund and news against it, and is otherwise nothing", () => {
    expect(todo(holding(9, "Dear Fund", 10_000, { fund: fund({ plan: "regular" }) }))).toBe("Costs too much");
    expect(todo(holding(9, "Big Share", 400_000, { kind: "stock", fund: null }))).toBe("Over your limit");
    expect(todo(holding(9, "Slow Fund", 10_000, { fund: fund({ beatShare: 0.1 }) }))).toBe("Trails its index");
    expect(todo(SMALL_US, [story(3, -0.8)])).toBe("News to read");
    expect(todo(SMALL_US, [story(3, 0.9)])).toBe("Nothing");
    expect(todo(SMALL_US)).toBe("Nothing");
  });

  it("asks for nothing because a price fell", () => {
    const falling = { series: "ins:3", label: "Small US Share", distEma200: -0.4, ret1y: -0.5, ret1m: -0.2, ret3m: -0.3, fromHigh: -0.6, rsiZone: "oversold", trend: "below", drawdownZone: "bear", cross: "death" } as never;
    const [first] = checkHoldings([SMALL_US], new Map([[3, falling]]), [], { india: 0.1, us: 0.2 }, TODAY, 1);
    expect(first!.checks.list.some((c) => c.mark === false)).toBe(true);
    expect(todoOf(first!)).toEqual({ asks: "none", says: "Nothing" });
  });
});

describe("the five questions", () => {
  it("answers each with nothing to do when nothing asks", () => {
    const q = ask([GOOD, GOLD, SMALL_US], { target: { india: 0.59, us: 0.06, gold: 0.35, debt: 0 } });
    expect(Object.values(q).map((x) => [x.key, x.answer, x.asks])).toEqual([["new", "By your target", "none"], ["big", "No", "none"], ["cost", "No", "none"], ["index", "No", "none"], ["news", "No", "none"]]);
  });

  it("can't tell with funds too new to judge, and has none to tell of without funds", () => {
    expect(ask([holding(8, "New Fund", 10_000, { fund: null })]).index).toMatchObject({ answer: "Can't tell yet", asks: "none" });
    expect(ask([SMALL_US]).index).toMatchObject({ answer: "No", why: "No funds here." });
  });

  it("shows the split and asks for nothing without a target", () => {
    expect(ask([GOOD, GOLD]).new).toMatchObject({ answer: "No target set", why: "The family holds India equity 63%, gold 38%. Set a target only if you want this to say where new money goes.", asks: "none" });
  });

  it("goes by the family's split, not only by what the person in view holds", () => {
    const target = { india: 0.5, us: 0.2, gold: 0.2, debt: 0.1 };
    const family = [GOOD, GOLD, holding(4, "US Fund", 200_000, { currency: "USD" })];
    expect(ask([GOOD], { target, family }).new).toMatchObject({ answer: "Debt first", why: "The family is 10 points under your target there, and 10 points over it in gold.", asks: "look" });
  });

  it("names what is too big, dear or trailing, and opens it when there is one", () => {
    const q = ask([GOOD, holding(5, "Big Share", 400_000, { kind: "stock", fund: null }), holding(6, "Dear Fund", 50_000, { fund: fund({ plan: "regular" }) }), holding(7, "Slow Fund", 50_000, { fund: fund({ beatShare: 0.1 }) })], { news: [story(5, -0.9)] });
    expect(q.big).toMatchObject({ answer: "1 over your limit", instrumentId: 5 });
    expect(q.big!.why).toBe("Big Share is 40.0% of investments. Your limit for one share is 10%.");
    expect(q.cost).toMatchObject({ answer: "1 regular plan", instrumentId: 6 });
    expect(q.index).toMatchObject({ answer: "1 of 2 does", instrumentId: 7 });
    expect(q.news).toMatchObject({ answer: "1 to read", why: "Big Share, 2026-12-19.", instrumentId: 5 });
  });
});

describe("what a market reading changes", () => {
  const reading = (value: number) => ({ value, asOf: TODAY });
  const overview = {
    indices: [{ series: "nse:Nifty 50", label: "Nifty 50", ret1y: 0.08, fromHigh: -0.02 }, { series: "yahoo:^GSPC", label: "S&P 500", ret1y: -0.12, fromHigh: -0.2 }],
    readings: { "pe:Nifty 50": reading(22.1), "pe_pct:Nifty 50": reading(97), vix: reading(31) },
  } as unknown as MarketOverview;
  const say = (target: Mix | null, news: { subject: string; matters: number }[] = [], held = [GOOD, GOLD, SMALL_US]) =>
    new Map(meanings({ overview, goldYear: 0.34, held, family: [GOOD, GOLD, SMALL_US], target, news }).map((m) => [m.topic, m]));

  it("never says to stop or sell, however dear, fallen or nervous the market", () => {
    const rows = say(null);
    expect([...rows.keys()]).toEqual(["India", "The US", "Gold", "Mood", "News"]);
    expect(rows.get("India")).toMatchObject({ now: "Nifty 50 at 22.1 times earnings", detail: "dearer than 97% of past days", held: "59% of your investments", todo: "Nothing to change." });
    expect(rows.get("The US")).toMatchObject({ now: "S&P 500 down 12% in a year", detail: "20% under its year's high", todo: "Nothing to change." });
    expect([...rows.values()].map((r) => r.todo).join(" ")).not.toMatch(/\b(sell|stop|pause|buy)\b/i);
  });

  it("points new money by the target mix, the furthest under it first", () => {
    const rows = say({ india: 0.7, us: 0.25, gold: 0.05, debt: 0 });
    expect(rows.get("The US")!.todo).toBe("First in line for new money.");
    expect(rows.get("India")!.todo).toBe("In line for new money.");
    expect(rows.get("Gold")).toMatchObject({ held: "35% of your investments; the family is 30 points over your target", todo: "New money goes elsewhere first." });
  });

  it("counts the news that matters, and how much of what is held it is about", () => {
    expect(say(null, [{ subject: "ins:3", matters: 0.9 }, { subject: "ins:1", matters: 0.05 }]).get("News")).toMatchObject({ now: "1 headline that matters", held: "6% of your investments", todo: "Read them." });
    expect(say(null).get("News")).toMatchObject({ now: "Nothing that changes a business", todo: "Nothing.", href: null });
  });

  it("says nothing when nothing is held", () => expect(say(null, [], []).size).toBe(0));
});
