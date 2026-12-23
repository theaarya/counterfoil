import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkReply, type FactSheet } from "../src/ai/check";
import { changesBetween, holdingSheet } from "../src/ai/facts";
import type { FundCard } from "../src/db/markets";
import { DAILY_NEURONS, replyText, type AiRunner } from "../src/ai/model";
import { PROMPTS, type PromptId } from "../src/ai/prompts";
import { caseAgainst, closestFacts, PRESETS, withoutSharedLabel } from "../src/ai/questions";
import { app } from "../src/app";
import { aiSummary, ask, compareView, lastNights, latestNote, neuronsLeft, nightChanges, nightFailed, nightNote, nightWithin, saveNight, vote } from "../src/db/ai";
import { istDate } from "../src/lib/dates";
import { seedSampleData, seedSampleNights } from "../scripts/sample-data";
import { topicsOf } from "../src/db/answers";
import { createTestDb } from "./helpers/d1";

// `npm run eval` runs this file: the code checks replayed on saved replies (test/ai-cases), so a mistake a model
// made once stays caught. Names and figures in the cases are invented; the mistakes are the ones models made. No model is called.

interface Case {
  about: string;
  job: PromptId;
  sheet: FactSheet;
  reply: string;
  expect: { kept: string[]; dropped: string[] };
}

const CASES_DIR = join(import.meta.dirname, "ai-cases");
const cases = readdirSync(CASES_DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => [f, JSON.parse(readFileSync(join(CASES_DIR, f), "utf8")) as Case] as const);

describe("saved replies", () => {
  it.each(cases)("%s", (_, c) => {
    const { lines, dropped } = checkReply(c.reply, c.sheet, c.job);
    expect(lines.map((l) => l.text)).toEqual(c.expect.kept);
    expect(dropped.map((d) => d.reason)).toEqual(c.expect.dropped);
  });
});

const sheet: FactSheet = {
  subject: "holding:3",
  title: "Holding: Stock C (stock)",
  facts: [
    { id: "f1", text: "Analysts covering it: 30, consensus buy, 80.0% rate it buy" },
    { id: "f2", text: "Price change over 1 year: +12.43%" },
  ],
};

describe("code checks", () => {
  it("lets a line round a cited figure and repeat an analysts' rating the facts give", () => {
    expect(checkReply("Up 12.4% over a year. [f2]\nMost analysts rate it buy. [f1]", sheet, "holding").lines.map((l) => l.text)).toEqual(["Up 12.4% over a year.", "Most analysts rate it buy."]);
  });

  it("drops uncited, over-long and extra lines, and buy or sell the facts don't say", () => {
    const { lines, dropped } = checkReply(`It rose 12.43%.\nThe stock is a buy now. [f2]\n${"Long ".repeat(60)}[f2]\nA. [f2]\nB. [f2]\nC. [f2]\nD. [f2]`, sheet, "holding");
    expect(lines.map((l) => l.text)).toEqual(["A.", "B.", "C."]);
    expect(dropped.map((d) => d.reason)).toEqual(["cites no fact", 'advice word "buy"', "longer than 220 characters", "over the line limit"]);
  });

  it("lets an answer say plainly that the facts don't cover a question", () => {
    expect(checkReply("The facts don't include tax on this fund.", sheet, "ask").lines).toHaveLength(1);
    expect(checkReply("The facts don't include tax on this fund.", sheet, "holding").lines).toHaveLength(0);
  });
});

describe("fact sheets", () => {
  it("carry percentages, words and headlines but no rupee amount", () => {
    const s = holdingSheet({
      instrumentId: 3,
      name: "Stock C",
      kind: "stock",
      currency: "INR",
      weight: 0.123,
      verdict: { word: "watch", reason: "12.3% of investments in one stock" },
      signal: null,
      card: null,
      analysts: null,
      news: [{ subject: "ins:3", kind: "news", title: "Stock C wins an order", url: "https://example.test", publisher: "Mint", publishedAt: "2026-12-12T08:00:00Z", matters: 1, tone: null, topic: "Orders", more: 0 }],
    });
    expect(s.facts).toEqual([
      { id: "f1", text: "Share of the family's investments: 12.3%" },
      { id: "f2", text: "Counterfoil's word: Watch, because 12.3% of investments in one stock" },
      { id: "n1", text: "2026-12-12 · Mint · Orders · Stock C wins an order" },
    ]);
    expect(JSON.stringify(s)).not.toMatch(/₹/);
  });

  it("give a fund's beat share and its index's return from the source that names the index", () => {
    const blank = Object.fromEntries(
      ["return3y", "return5y", "benchmark3y", "benchmark5y", "rolling3yMedian", "volatility3y", "sharpe3y", "sortino3y", "beta3y", "upCapture3y", "downCapture3y", "maxDrawdown3y", "riskFree3y", "benchmarkSharpe3y", "benchmarkVolatility3y", "benchmarkMaxDrawdown3y", "benchmarkTri1y", "benchmarkTri3y", "benchmarkTri5y", "categoryRank3y", "categoryCount3y", "categoryReturn3y", "expenseRatio", "plan"].map((k) => [k, null]),
    );
    // INDmoney names the index but has no 1-year figure for it, so the 1-year figure is the index fund's, named as such.
    // 250 windows, but the beat share is of those the index fund covers: no count is claimed.
    const card = { ...blank, instrumentId: 4, name: "Fund D", category: null, asOf: "2026-12-11", historyFrom: null, benchmark: "Nifty 500", benchmarkTriName: "Nifty LargeMidcap 250 TRI", return1y: 0.1, benchmark1y: 0.09, rolling3yBeatShare: 0.47, rollingWindows: 250 } as unknown as FundCard;
    const s = holdingSheet({ instrumentId: 4, name: "Fund D", kind: "mf", currency: "INR", weight: 0.1, verdict: null, signal: null, card, analysts: null, news: [] });
    expect(s.facts.map((f) => f.text)).toEqual(["Share of the family's investments: 10.0%", "Fund return over 1 year: +10.0%; its index (Nifty 500): +9.0%", "Beat its index in 47% of rolling 3-year periods"]);
  });
});

describe("Workers AI replies", () => {
  it("reads chat-completion and plain response shapes", () => {
    expect(replyText({ choices: [{ message: { content: "Line [f1]" } }] })).toBe("Line [f1]");
    expect(replyText({ response: "Line [f1]" })).toBe("Line [f1]");
    expect(replyText({ choices: [{ message: { content: "" } }] })).toBeNull();
  });
});

/** A fake Workers AI that answers each call with the next reply. */
const fakeAi = (...replies: string[]): AiRunner & { calls: { model: string; input: object }[] } => {
  const calls: { model: string; input: object }[] = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      return { choices: [{ message: { content: replies[calls.length - 1] ?? "" } }] };
    },
  };
};

describe("notes and comparisons", () => {
  it("writes a night's note, keeps the checked lines and saves the facts it used", async () => {
    const db = createTestDb();
    const ai = fakeAi("Up 12.4% over a year. [f2]\nIt will rise further. [f2]");
    const night = await nightNote(ai, sheet, "2026-12-12", false);
    expect(night.notes[0]).toMatchObject({ subject: "holding:3", prompt: "holding@v1", lines: [{ text: "Up 12.4% over a year.", cites: ["f2"] }], dropped: [{ reason: 'advice word "will rise"' }] });
    expect(JSON.stringify(ai.calls[0]!.input)).toContain("[f2] Price change over 1 year: +12.43%");
    expect(await saveNight(db, [night])).toMatchObject({ ok: true, rows: 1, detail: "1 lines kept, 1 dropped" });
    // A second run the same day replaces the first in Data's count.
    await saveNight(db, [await nightNote(fakeAi("Up 12.4% over a year. [f2]"), sheet, "2026-12-12", false)]);
    expect(await aiSummary(db)).toEqual({ asOf: "2026-12-12", notes: 1, kept: 1, dropped: 0, open: 0 });
  });

  it("writes both prompts when one is being changed, asks the judge, and maps an A/B pick back to the prompt", async () => {
    const db = createTestDb();
    const original = PROMPTS.holding.candidate;
    PROMPTS.holding.candidate = { version: 2, system: "Try this." };
    try {
      const night = await nightNote(fakeAi("Up 12.4%. [f2]", "Rose 12.43% in a year. [f2]", '{"winner": "B", "reason": "plainer"}'), sheet, "2026-12-12", true);
      expect(night.pairs).toEqual([{ pair: "holding:3:2026-12-12", judge: "candidate" }]);
      await saveNight(db, [night]);
      const view = await compareView(db);
      expect(view.open).toHaveLength(1);
      const c = view.open[0]!;
      const candidateSide = c.aIs === "candidate" ? "a" : "b";
      expect(await vote(db, { pair: c.pair, pick: candidateSide })).toBe(true);
      expect((await compareView(db)).decided).toEqual({ current: 0, candidate: 1, tie: 0, judged: 1, judgeAgrees: 1 });
    } finally {
      PROMPTS.holding.candidate = original;
    }
  });
});

const DEV = { ENVIRONMENT: "dev", AUTH_MODE: "local-stub" };
const pageOf = async (db: D1Database, id: number) => (await app.request(`http://localhost/ask/${id}`, { headers: { host: "localhost" } }, { DB: db, ...DEV })).text();

describe("questions", () => {
  it("answers from the sheet, and keeps the question's page when nothing is left after the checks", async () => {
    const db = createTestDb();
    const result = await ask(db, fakeAi("The facts don't include that."), "Is gold a good hedge?", "2026-12-13", "2026-12-12");
    const page = await pageOf(db, result!.id);
    expect(page).toContain("Is gold a good hedge?");
    expect(page).toContain("The facts don&#39;t include that.");
    const dropped = await ask(db, fakeAi("You should buy more of everything."), "How is the market?", "2026-12-13", "2026-12-12");
    expect(await pageOf(db, dropped!.id)).toContain("no line it wrote passed the checks");
  });

  it("answers about amounts itself, without the model", async () => {
    const db = createTestDb();
    await seedSampleData(db, "2026-12-13");
    const never: AiRunner = { run: () => Promise.reject(new Error("the model was asked")) };
    const left = await neuronsLeft(db);
    const answer = async (q: string, person: string | null = null) => pageOf(db, (await ask(db, never, q, "2026-12-13", "2026-12-13", person))!.id);
    expect(await answer("How much tax will I pay?")).toContain("File the tax return");
    const bill = await answer("When is my next bill?");
    expect(bill).toContain("Health premium");
    // Money coming in is no bill, but it is coming up.
    expect(bill).not.toContain("repays");
    expect(await answer("What is coming up?")).toContain("repays");
    // Nothing of one's own to pay still shows what the family has coming.
    await db.prepare("DELETE FROM policy_insured WHERE person_id = 'parent1'").run();
    const own = await answer("When is my next bill?", "parent1");
    expect(own).toContain("Parent 1 · Nothing to pay falls due in the next year. For the rest of the family:");
    expect(own).toContain("Health premium");
    expect(await answer("How much did I spend on groceries?")).toContain("Family · Spent on Groceries in December 2026 so far");
    expect(await answer("How much did I spend?")).toContain("No AI was asked");
    // For whoever the page is on, unless the question says the family.
    const worth = async (q: string, person: string | null) => (await answer(q, person)).replace(/<[^>]+>/g, "").match(/(Me|Family) · Net worth: (₹[\d,]+)/)!.slice(1);
    const [me, family] = [await worth("networth?", "me"), await worth("What is my net worth?", null)];
    expect([me[0], family[0]]).toEqual(["Me", "Family"]);
    expect(me[1]).not.toBe(family[1]);
    expect(await worth("What is the family's net worth?", "me")).toEqual(family);
    // For the month it names, and never a month it doesn't.
    expect(await answer("How much did I spend on groceries in November?")).toContain("Spent on Groceries in November 2026: ");
    expect(await answer("how much groceries last month")).toContain("Spent on Groceries in November 2026: ");
    expect(await answer("How much did I spend in March 2001?")).toContain("No spending is recorded in March 2001");
    expect(await answer("How much did I spend on zeppelins?")).toContain("No tag has that name");
    expect(await neuronsLeft(db)).toBe(left);
    // A stretch of time with no total of its own gets the nearest figures, not another month's amount.
    expect(await answer("How much did I spend this year?")).toContain("The figures nearest your question");
    // Only a question that asks for an amount: the rest is still put into words.
    for (const q of [...Object.values(PRESETS).map((p) => p.question), caseAgainst("Sample Fund"), "Is the fall due to rates?", "Should I spend on a car?", "How much is gold up?"]) expect(topicsOf(q), q).toEqual([]);
  });

  it("shows the nearest figures when the model is away, fails, or the day's share is used up", async () => {
    const db = createTestDb();
    await seedSampleData(db, "2026-12-13");
    const question = PRESETS.flow.question;
    const away = await pageOf(db, (await ask(db, undefined, question, "2026-12-13", "2026-12-13"))!.id);
    for (const text of ["the AI model runs on Cloudflare only", "This month so far: ", "The figures nearest your question"]) expect(away).toContain(text);
    expect(away).not.toContain("Money · ");
    const broken: AiRunner = { run: () => Promise.reject(new Error("4006: you have used up your daily free allocation")) };
    expect(await pageOf(db, (await ask(db, broken, question, "2026-12-13", "2026-12-13"))!.id)).toContain("the AI model didn&#39;t answer");
    // Only calls that reached the model count against the share.
    const before = await neuronsLeft(db);
    expect(before).toBeLessThan(DAILY_NEURONS);
    for (let left = before; left > 400; left = await neuronsLeft(db)) await ask(db, broken, question, "2026-12-13", "2026-12-13");
    let called = 0;
    const counting: AiRunner = { run: async () => { called++; return { response: "x" }; } };
    let page = "";
    for (let i = 0; i < 3 && !page.includes("allowance is used up"); i++) page = await pageOf(db, (await ask(db, counting, question, "2026-12-13", "2026-12-13"))!.id);
    expect(page).toContain("free AI allowance is used up");
    expect(called).toBeLessThan(3);
    expect(await neuronsLeft(db)).toBeGreaterThanOrEqual(0);
  });

  it("gives the model the whole picture in shares: no rupees, no account, no person, no category the family named", async () => {
    const db = createTestDb();
    await seedSampleData(db, "2026-12-13");
    await db.prepare("UPDATE bank_txns SET category = 'Cousin Sample' WHERE id = (SELECT id FROM bank_txns WHERE amount_minor < 0 AND category IS NOT NULL AND transfer_group IS NULL AND txn_date < '2026-12-01' ORDER BY amount_minor LIMIT 1)").run();
    const ai = fakeAi("Nothing.");
    await ask(db, ai, "Where does my money go?", "2026-12-13", "2026-12-13");
    const prompt = JSON.stringify(ai.calls[0]!.input);
    for (const text of ["Since last night · ", "Money · This month so far", "Usual month", "Checkup · ", "Investments · "]) expect(prompt).toContain(text);
    expect(prompt).not.toMatch(/₹|XXXX|Cousin|Friend A|Parent 1|Parent 2|Sample Client/i);
  });

  it("opens the question's page without a model, and sends an empty question back with the reason", async () => {
    const post = (db: D1Database, question: string) =>
      app.request("http://localhost/ask", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ question }) }, { DB: db, ...DEV });
    const db = createTestDb();
    expect((await post(db, "Hm")).headers.get("location")).toMatch(/^\/ask\?error=Ask/);
    expect((await post(db, "How is the market?")).headers.get("location")).toMatch(/^\/ask\?error=Nothing/);
    await seedSampleData(db, "2026-12-13");
    expect((await post(db, "How is the market?")).headers.get("location")).toMatch(/^\/ask\/\d+$/);
  });

  it("finds a tapped question's own facts, a named holding's, then the closest words", () => {
    const facts = ["Money · Usual month", "Market · Nifty 50: Uptrend", "Fund D · Beat its index", "Investments · Mix of investments: equity 60%"].map((text, i) => ({ id: `f${i}`, text }));
    const texts = (q: string) => closestFacts(q, facts).map((f) => f.text);
    expect(texts(PRESETS.markets.question)).toEqual(["Market · Nifty 50: Uptrend"]);
    expect(texts(caseAgainst("Fund D - Direct Plan - Growth"))).toEqual(["Fund D · Beat its index"]);
    expect(texts("is equity too much")).toEqual(["Investments · Mix of investments: equity 60%"]);
    expect(texts("cricket score")).toEqual([]);
    const checks = ["Checkup · Fees passes", "Checkup · Life cover fails: none recorded", "Missing · Target mix: not set"].map((text, i) => ({ id: `f${i}`, text }));
    const missing = closestFacts(PRESETS.missing.question, checks);
    expect(withoutSharedLabel(missing)).toEqual(["Checkup · Life cover fails: none recorded", "Missing · Target mix: not set"]);
    expect(withoutSharedLabel(missing.slice(1))).toEqual(["Target mix: not set"]);
  });
});

describe("two nights", () => {
  const night = (word: string, trend: string, nifty: string): FactSheet[] => [
    { subject: "holding:7", title: "Holding: Fund D - Direct Plan (mutual fund)", facts: [{ id: "f1", text: "Share of the family's investments: 12.0%" }, { id: "f2", text: `Counterfoil's word: ${word}, because of its index` }, { id: "f3", text: `Trend: ${trend} (price above its 200 EMA)` }] },
    { subject: "market", title: "Market", facts: [{ id: "f1", text: `Nifty 50: ${nifty}, 1 month +1.0%` }, { id: "f2", text: "Mood: greed" }] },
  ];

  it("reports only words and trends that changed, the worse first", () => {
    const before = night("Continue", "Uptrend", "Downtrend");
    expect(changesBetween(before, night("Continue", "Uptrend", "Downtrend"))).toEqual([]);
    expect(changesBetween(before, night("Review", "Strong uptrend", "Sideways"))).toEqual([
      { subject: "holding:7", name: "Fund D", what: "Word", from: "Continue", to: "Review", better: false },
      { subject: "holding:7", name: "Fund D", what: "Trend", from: "Uptrend", to: "Strong uptrend", better: true },
      { subject: "market", name: "Nifty 50", what: "Trend", from: "Downtrend", to: "Sideways", better: true },
    ]);
    // A holding missing on one night (sold, new, or a night that failed) is not a change.
    expect(changesBetween([], night("Exit", "Downtrend", "Downtrend"))).toEqual([]);
  });

  it("keeps the facts when the model fails or the share is used up, without showing an empty note", async () => {
    const db = createTestDb();
    await saveNight(db, [await nightNote(fakeAi("Up 12.4%. [f2]"), sheet, "2026-12-11", false)]);
    const { took, ...failed } = await nightFailed(sheet, "2026-12-12", false, new Error("boom"));
    expect(took).toBeGreaterThan(0);
    await saveNight(db, [failed]);
    expect(await latestNote(db, "holding:3")).toMatchObject({ asOf: "2026-12-11" });
    expect((await lastNights(db, "2026-12-12", "all")).map((n) => n.asOf)).toEqual(["2026-12-12", "2026-12-11"]);
    const ai = fakeAi("never");
    expect(await nightWithin(ai, sheet, "2026-12-13", false, 10)).toMatchObject({ took: 0, notes: [{ model: "none", reply: "" }] });
    expect(ai.calls).toHaveLength(0);
    expect(await aiSummary(db)).toMatchObject({ asOf: "2026-12-11", notes: 1 });
  });

  it("shows on Home what changed between the sample's two nights", async () => {
    const db = createTestDb();
    const today = istDate(new Date());
    await seedSampleData(db, today);
    await seedSampleNights(db, today);
    const changes = await nightChanges(db, today);
    expect(changes!.length).toBeGreaterThan(0);
    const html = await (await app.request("http://localhost/", { headers: { host: "localhost" } }, { DB: db, ...DEV })).text();
    for (const c of changes!.slice(0, 2)) expect(html).toContain(`${c.from} → ${c.to}`);
  });
});
