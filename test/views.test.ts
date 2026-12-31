import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { seedSampleData, seedSampleViews } from "../scripts/sample-data";
import { checkPoints, type CheckFacts } from "../src/analysis/check";
import { MATTERS_FROM, ruleMatters } from "../src/analysis/news";
import { type decisionRequest, sortNews } from "../src/ai/decide";
import { app } from "../src/app";
import { addTrades, removeTypedTrade, tradeForm } from "../src/db/portfolio";
import { listDecisions, dueChecks, parseSubject, refreshDecisions } from "../src/db/decisions";
import { newsFor } from "../src/db/markets";
import { parseTrades, readDate } from "../src/importers/trades";
import { addDays, istDate } from "../src/lib/dates";
import { rebuildLots } from "../src/valuation/run";
import { createTestDb } from "./helpers/d1";

const today = istDate(new Date());
const env = (db: D1Database) => ({ DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" });
const get = (db: D1Database, path: string) => app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, env(db));
const post = (db: D1Database, path: string, form: Record<string, string>, origin = "http://localhost") =>
  app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) }, env(db));

describe("the Wealth pages", () => {
  const db = createTestDb();
  beforeAll(async () => {
    await seedSampleData(db, today);
    await seedSampleViews(db, today);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["/wealth/returns?person=all", ["You against the index", "The same money, put in and taken out on the same days", "S&amp;P 500", "1 year", "Worth at the start", "Left out of both sides", "Sample Software"]],
    ["/wealth/sips?person=all", ["Regular buys", "Invested each month"]],
    ["/wealth/returns?person=me&class=gold", ["Worth at the end", "Same money in a Nifty 50 fund"]],
    ["/wealth/returns?from=2026-12-01&to=2026-01-01", ["must come before"]],
    ["/wealth/check", ["Before you buy", "Look it up"]],
    ["/wealth/decisions", ["Buy more: Sample Nifty 50", "After 3 months", "How does it look now?", "Next look back", "Would change my mind"]],
    ["/wealth/assets?person=all", ["Car loan", "Property", 'action="/wealth/own"']],
    ["/wealth/mix", ["Target mix", "How mixes did"]],
    ["/wealth/trades?person=all", ["Many trades (paste a CSV)"]],
    ["/wealth?person=all", ["US funds and shares", "What you hold, by size"]],
    ["/?person=all", ["Home and vehicles", "By person", "Look back: Sample Nifty 50"]],
  ])("%s", async (path, expected) => {
    const res = await get(db, path);
    expect(res.status).toBe(200);
    const html = await res.text();
    for (const text of expected) expect(html).toContain(text);
  });

  it("shows a fund's news with what happened first and opinions folded", async () => {
    const id = await db.prepare("SELECT id FROM instruments WHERE amfi_code IS NULL AND symbol LIKE 'SAMPLE NIFTY%'").first<number>("id");
    const html = await (await get(db, `/wealth/${id}`)).text();
    expect(html).toContain("more: price moves and opinions");
    expect(html.indexOf("Regulator tightens")).toBeLessThan(html.indexOf("Best index funds to buy"));
  });

  it("adds, updates and takes off a balance, and refuses another site's form", async () => {
    const added = await post(db, "/quick-add/own", { personId: "parent1", kind: "ppf", label: "PPF", balance: "100000", monthly: "", ratePct: "7.1", asOf: today });
    expect(added.headers.get("location")).toBe("/wealth/assets?added=own#saved");
    const id = await db.prepare("SELECT id FROM own_balances WHERE label = 'PPF'").first<number>("id");
    await post(db, "/wealth/own", { id: String(id), balance: "120000", monthly: "500", ratePct: "7.1", asOf: today });
    expect((await db.prepare("SELECT balance_minor AS b, monthly_minor AS m FROM own_readings WHERE balance_id = ?").bind(id).all()).results).toEqual([{ b: 12_000_000, m: 50_000 }]);
    expect((await post(db, "/wealth/own", { id: String(id), balance: "1", asOf: today }, "https://evil.example")).status).toBe(403);
    expect((await post(db, "/wealth/own", { id: String(id), balance: "1", asOf: today, close: "1" })).headers.get("location")).toContain("own_closed");
    expect(await db.prepare("SELECT closed_on FROM own_balances WHERE id = ?").bind(id).first<string>("closed_on")).toBe(today);
  });

  it("looks a fund up, and sets it beside what is held", async () => {
    const navs = Array.from({ length: 1600 }, (_, d) => ({ date: addDays(today, -d).split("-").reverse().join("-"), nav: String(100 - d * 0.02) }));
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      seen.push(String(input));
      if (String(input).includes("/mf/search")) return Response.json([{ schemeCode: 1, schemeName: "X Flexi Cap - Regular Plan - Growth" }, { schemeCode: 122639, schemeName: "X Flexi Cap - Direct Plan - Growth" }, { schemeCode: 3, schemeName: "X Flexi Cap - Direct Plan - IDCW" }]);
      if (String(input).includes("api.mfapi.in")) return Response.json({ meta: { scheme_name: "X Flexi Cap - Regular Plan - Growth", scheme_category: "Equity Scheme - Flexi Cap Fund" }, data: navs });
      return new Response("", { status: 404 });
    });
    const list = await (await get(db, "/wealth/check?where=fund&q=x+flexi&amount=25000")).text();
    expect(list.indexOf("Direct Plan - Growth")).toBeLessThan(list.indexOf("Regular Plan - Growth"));
    expect(list).not.toContain("IDCW");
    expect(list).toContain("/wealth/check?fund=122639&amp;amount=25000");
    const html = await (await get(db, "/wealth/check?fund=122639&amount=25000")).text();
    for (const text of ["The case against", "This is the regular plan", "Share of your investments after", "Write the decision down", 'name="subject" value="mf:122639"']) expect(html).toContain(text);
    // Nothing about the family leaves: only the search words and the fund's code.
    expect(seen.join(" ")).not.toMatch(/25000/);
  });

  it("writes a decision down, asks again when due, and keeps the answer", async () => {
    const saved = await post(db, "/wealth/decisions", { subject: "yahoo:INFY.NS", name: "Infosys", action: "buy", amount: "5000", reason: "Cheap", price: "1500", personId: "me" });
    expect(saved.headers.get("location")).toBe("/wealth/decisions?added=saved");
    expect((await post(db, "/wealth/decisions", { subject: "javascript:1", name: "x", action: "buy", reason: "y" })).headers.get("location")).toContain("error=");
    const [due] = await dueChecks(db, today);
    expect(due).toMatchObject({ months: 3, action: "add" });
    await post(db, "/wealth/decisions/check", { id: String(due!.id), months: "3", verdict: "right", note: "Held up" });
    expect(await dueChecks(db, today)).toEqual([]);
    const first = (await listDecisions(db)).find((d) => d.id === due!.id)!;
    expect(first.checks[0]).toMatchObject({ verdict: "right", note: "Held up", answeredOn: today });
  });

  it("keeps each decision's price and its index up to date", async () => {
    const at = Date.parse(`${today}T06:00:00Z`) / 1000;
    const outcome = await refreshDecisions(
      db,
      async (url) => (url.includes("mfapi") ? Response.json({ data: [{ date: today.split("-").reverse().join("-"), nav: "90" }] }) : Response.json({ chart: { result: [{ meta: { currency: url.includes("AAPL") ? "USD" : "INR", gmtoffset: 0 }, timestamp: [at], indicators: { quote: [{ close: [200] }] } }] } })),
      today,
    );
    expect(outcome).toMatchObject({ ok: true, rows: 3 });
    const all = await listDecisions(db);
    expect(all.find((d) => d.subject === "yahoo:AAPL")!.latestPrice).toBeCloseTo(200 * 88.5);
    expect(all.find((d) => d.subject === "mf:120716")!.latestPrice).toBe(90);
  });
});

describe("trades typed in", () => {
  const trade = (date: string, kind: "buy" | "sell", units: number, price: number) => ({ date, symbol: "MSFT", kind, units, price, fees: 0 });

  it("reads a plain sheet and says which line is wrong", () => {
    const rows = parseTrades("Date,Symbol,Type,Units,Price,Fees\n25/04/2026,NVDA,SIP,0.5,\"1,180.20\",\n2026-05-02,NVDA,Sell,0.1,190,1");
    expect(rows).toEqual([{ date: "2026-04-25", symbol: "NVDA", kind: "buy", units: 0.5, price: 1180.2, fees: 0 }, { date: "2026-05-02", symbol: "NVDA", kind: "sell", units: 0.1, price: 190, fees: 1 }]);
    expect(() => parseTrades("Date,Symbol,Units\n")).toThrow(/price, type|type, price/);
    expect(() => parseTrades("Date,Symbol,Type,Units,Price\n31/04/2026,A,Buy,1,1")).toThrow("Line 2");
    expect([readDate("3 Apr 2026"), readDate("13/13/2026")]).toEqual(["2026-04-03", null]);
  });

  it("leaves out what is already there, and refuses a symbol never held unless told it is new", async () => {
    const db = createTestDb();
    await seedSampleData(db, today);
    const again = { date: addDays(today, -420), symbol: "niftybees", kind: "buy" as const, units: 120, price: 245, fees: 0 };
    expect(await addTrades(db, "sample-zerodha", [again], false)).toMatchObject({ added: 0, already: 1 });
    await expect(addTrades(db, "sample-zerodha", [{ ...again, symbol: "INFYY" }], false)).rejects.toThrow("Never held before: INFYY");
    expect(await addTrades(db, "sample-zerodha", [{ ...again, symbol: "INFY" }], true)).toMatchObject({ added: 1, created: ["INFY"] });
    const id = await db.prepare("SELECT id FROM inv_txns WHERE source = 'typed'").first<number>("id");
    await rebuildLots(db);
    expect(await removeTypedTrade(db, id!)).toBe(true);
    const other = await db.prepare("SELECT id FROM inv_txns WHERE source <> 'typed' LIMIT 1").first<number>("id");
    expect(await removeTypedTrade(db, other!)).toBe(false);
  });

  it("go only into accounts built from trades, never beside units INDmoney reports", async () => {
    const db = createTestDb();
    await seedSampleData(db, today);
    await expect(addTrades(db, "sample-us", [trade(addDays(today, -500), "buy", 2, 120)], false)).rejects.toThrow("Choose an investment account");
    expect((await tradeForm(db)).accounts.map((a) => a.id)).not.toContain("sample-us");
  });

  it("never sell more than was held by that day", async () => {
    const db = createTestDb();
    await seedSampleData(db, today);
    const sale = (units: number, date = today) => ({ date, symbol: "NIFTYBEES", kind: "sell" as const, units, price: 270, fees: 0 });
    await expect(addTrades(db, "sample-zerodha", [sale(99_999)], false)).rejects.toThrow("more NIFTYBEES");
    await expect(addTrades(db, "sample-zerodha", [sale(1, "2001-01-01")], false)).rejects.toThrow("held by then");
    expect(await addTrades(db, "sample-zerodha", [sale(1)], false)).toMatchObject({ added: 1 });
  });

  it("read cells copied from a sheet, a bonus without a price, and refuse a free buy or minus units", () => {
    expect(parseTrades("Date\tSymbol\tType\tUnits\tRate\tPrice\n2026-04-25\tNVDA\tBuy\t2\t90.1\t100\n2026-05-25\tNVDA\tBonus\t2\t\t")).toEqual([
      { date: "2026-04-25", symbol: "NVDA", kind: "buy", units: 2, price: 100, fees: 0 }, { date: "2026-05-25", symbol: "NVDA", kind: "bonus", units: 2, price: 0, fees: 0 },
    ]);
    expect(() => parseTrades("Date,Symbol,Type,Units,Price\n2026-04-25,A,Buy,5,0")).toThrow("Line 2");
    expect(() => parseTrades("Date,Symbol,Type,Units,Price\n2026-04-25,A,Buy,-5,10")).toThrow("Line 2");
    expect(parseTrades("Date,Symbol,Type,Units,Price\n2026-04-25,A,Sell,-5,10")[0]).toMatchObject({ kind: "sell", units: 5 });
  });
});

describe("what a form refuses", () => {
  const db = createTestDb();
  beforeAll(async () => {
    await seedSampleData(db, today);
  });
  const said = async (path: string, form: Record<string, string>) => decodeURIComponent((await post(db, path, form)).headers.get("location") ?? "");
  const own = { personId: "me", kind: "epf", label: "EPF", balance: "5" };

  it("a day that isn't on the calendar, or hasn't come yet", async () => {
    expect(await said("/quick-add/own", { ...own, asOf: "2026-99-99" })).toContain("The as-of date is not a date");
    expect(await said("/quick-add/own", { ...own, asOf: "2026-02-31" })).toContain("The as-of date is not a date");
    expect(await said("/quick-add/own", { ...own, asOf: addDays(today, 1) })).toContain("can't be after today");
    expect(await said("/wealth/trades", { accountId: "sample-zerodha", symbol: "NIFTYBEES", kind: "buy", date: "2031-04-25", units: "5", price: "270" })).toContain("The date can't be after today");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM own_balances").first<number>("n")).toBe(0);
  });

  it("in words that say what to do", async () => {
    const fd = { personId: "me", kind: "FD", institution: "Bank", ratePct: "7", compounding: "quarterly", startDate: "2026-01-01", maturityDate: "2027-01-01" };
    expect(await said("/quick-add/deposit", fd)).toContain("An FD needs the amount put in");
    expect(await said("/quick-add/policy", { insurer: "LIC", kind: "life" })).toContain("Who is insured is missing");
    expect(await said("/wealth/decisions", { subject: "mf:122639", name: "X", action: "buy", reason: "a".repeat(1001) })).toContain("The reason is too long (at most 1000 characters)");
    expect(await said("/wealth/decisions/remove", { id: "9999" })).toContain("already removed");
    expect(await said("/wealth/decisions/check", { id: "9999", months: "3", verdict: "right" })).toContain("isn't due yet");
  });
});

describe("the case against", () => {
  const facts: CheckFacts = {
    name: "X", kind: "stock", plan: null, indexName: "Nifty 50", years: 2, worstFall: { share: -0.4, years: 2 }, held: 0, amount: 20_000, investments: 80_000, pairs: [], throughFunds: 4_000, sleeve: "india",
    mixAfter: { india: 0.8, us: 0.1, gold: 0.1, debt: 0 }, target: { india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 },
    stats: { return1y: 0.1, return3y: null, return5y: null, benchmark1y: 0.1, benchmark3y: null, benchmark5y: null, rolling3yMedian: null, rolling3yBeatShare: null, rollingWindows: 0, volatility3y: null, sharpe3y: null, sortino3y: null, beta3y: null, upCapture3y: null, downCapture3y: null, maxDrawdown3y: null, riskFree3y: null },
  };
  it("puts each figure beside its reason, against first", () => {
    const points = checkPoints(facts);
    const text = points.map((p) => p.text).join("\n");
    for (const part of ["fallen 40%", "Only 2 years", "One company would be 20%", "India equity would be 80% against your target of 60%", "Your funds already hold it for you: 5.0%"]) expect(text).toContain(part);
    expect(points.findIndex((p) => p.side === "know")).toBe(points.filter((p) => p.side === "against").length);
  });
});

describe("sorting headlines", () => {
  it("by rules: what happened counts, price moves and opinions do not", () => {
    const score = (title: string) => ruleMatters({ kind: "news", title, url: "" });
    expect(score("Infosys Q3 results: net profit up 8%")).toBeGreaterThan(MATTERS_FROM);
    expect(score("Infosys shares fall 3%")).toBeLessThan(MATTERS_FROM);
    expect(score("Infosys opens a campus in Pune")).toBe(MATTERS_FROM);
  });

  it("by the decision model when a key is set: only headlines go out, and a failure leaves the rules", async () => {
    const db = createTestDb();
    await seedSampleData(db, today);
    await seedSampleViews(db, today);
    const unread = (await db.prepare("SELECT COUNT(*) AS n FROM news_items WHERE matters IS NULL OR tone IS NULL").first<number>("n"))!;
    expect(await sortNews(db, async () => new Response(""), undefined)).toMatchObject({ ok: true, skipped: true });
    expect(await sortNews(db, async () => new Response("", { status: 500 }), "test-key")).toMatchObject({ ok: false, rows: 0 });
    let body = "";
    const outcome = await sortNews(
      db,
      async (_url, init) => {
        body = String(init?.body);
        const { questions } = JSON.parse(body) as ReturnType<typeof decisionRequest>;
        const firsts = { h: Object.keys(questions).find((k) => k.startsWith("h")), t: Object.keys(questions).find((k) => k.startsWith("t")) };
        return Response.json({
          answers: Object.fromEntries(
            Object.entries(questions as Record<string, { type: string }>).map(([k, q]) => [
              k,
              // One headline comes back without a usable tone: it keeps its score and counts as not read.
              q.type === "noul" ? { type: "noul", noul: k === firsts.h ? 0.9 : 0.1, confidence: 0.9 } : { type: "choice", choice: "bad", probabilities: k === firsts.t ? { good: 0.05, bad: 0.9, neither: 0.05 } : { good: 2 }, confidence: 0.9 },
            ]),
          ),
        });
      },
      "test-key",
    );
    expect(outcome).toMatchObject({ ok: true, rows: unread });
    expect(body).not.toMatch(/test-key|personId|₹/);
    // As Google documents a yes/no and a choice question; anything else comes back as HTTP 400.
    for (const [key, q] of Object.entries((JSON.parse(body) as ReturnType<typeof decisionRequest>).questions)) {
      expect(key).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      if (key.startsWith("h")) expect(q).toEqual({ type: "noul", instructions: expect.any(String), criteria: { true_description: expect.any(String), false_description: expect.any(String) } });
      else expect(q).toEqual({ type: "choice", instructions: expect.any(String), criteria: { good: expect.any(String), bad: expect.any(String), neither: expect.any(String) } });
    }
    expect((await db.prepare("SELECT ROUND(tone, 2) AS tone FROM news_items WHERE sorted_by = 'gemini-decision' AND tone IS NOT NULL").all()).results).toEqual([{ tone: -0.85 }]);
    const asked = await db.prepare("SELECT subject FROM news_items WHERE sorted_by = 'gemini-decision' AND matters > 0.5").first<string>("subject");
    expect((await newsFor(db, asked!, today)).some((n) => n.matters === 0.9 && n.tone !== null && n.tone < 0)).toBe(true);
  });

  it("reads only subjects it knows how to price", () => {
    expect(parseSubject("mf:122639")).toMatchObject({ kind: "mf", key: "122639" });
    expect(parseSubject("yahoo:M&M.NS")).toMatchObject({ kind: "yahoo", key: "M&M.NS" });
    expect(parseSubject("yahoo:../x")).toBeNull();
  });
});
