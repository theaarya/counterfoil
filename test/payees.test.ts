import { beforeAll, describe, expect, it } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { app } from "../src/app";
import { moneyFlow, moneyView } from "../src/analysis/money";
import { byPayee, loansByPerson } from "../src/analysis/payees";
import { monthName } from "../src/dashboard/format";
import { payee } from "../src/dashboard/payee";
import { ensureAccount, ensurePeople } from "../src/db/ingest";
import { payeeParts } from "../src/db/payees";
import { listTransactions, type MonthlyFlow } from "../src/db/queries";
import { addMonths, istDate } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

// Payees, people, the month's money in one picture, and an earlier month's own figures.

const today = istDate(new Date());
const env = (db: D1Database) => ({ DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" }) as unknown as Env;
const open = async (db: D1Database, path: string) => (await app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, env(db))).text();
const find = async (db: D1Database, q: string, headers: Record<string, string> = {}) =>
  app.request("http://localhost/cash/payees?person=all", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams({ q }).toString() }, env(db));
/** A part of a page as words, tags dropped. */
const words = (html: string, from: string, to = "</section>") => {
  const at = html.indexOf(from);
  expect(at, from).toBeGreaterThan(-1);
  return html.slice(at, html.indexOf(to, at)).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
};

const flow = (kind: MonthlyFlow["flow"], category: string, totalMinor: number, month = "2026-11"): MonthlyFlow => ({ month, flow: kind, category, totalMinor, byTodayMinor: totalMinor, netMinor: totalMinor, count: 1 });

describe("an earlier month", () => {
  it("has its own figures, categories and usual month", () => {
    const flows = [flow("spent", "Rent", 100, "2026-09"), flow("spent", "Rent", 300, "2026-10"), flow("spent", "Travel", 700), flow("earned", "Salary", 900), flow("spent", "Rent", 5, "2026-12")];
    const view = moneyView(flows, "2026-12-20", 3, "2026-11");
    expect(view.now).toEqual({ earned: 900, spent: 700, invested: 0, left: 200 });
    expect(view.usual?.spent).toBe(200);
    expect(view.categories.map((c) => [c.category, c.now, c.usual])).toEqual([["Travel", 700, 0], ["Rent", 0, 200]]);
  });

  it("says on Spending what its own payments add up to", async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    await ensureAccount(db, { id: "sbi", kind: "bank", platform: "SBI", label: "SBI", source: "linked", owners: [{ personId: "me", share: 1 }] });
    const month = (back: number) => addMonths(`${today.slice(0, 7)}-01`, -back).slice(0, 7);
    const rows: [back: number, rupees: number, category: string][] = [[0, 111, "Rent"], [1, 222, "Travel"], [4, 444, "Shopping"], [7, 40, "Groceries"], [9, 999, "Medical"], [10, 500, "Medical"]];
    await db.batch(rows.map(([back, rupees, category], i) => db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, category, source, dedupe_key) VALUES ('sbi', ?, ?, ?, 'linked', ?)").bind(`${month(back)}-01`, -rupees * 100, category, `k${i}`)));
    for (const [back, rupees, category] of rows.slice(0, 5)) {
      const html = await open(db, `/cash?month=${month(back)}`);
      expect(words(html, 'id="sofar"'), month(back)).toContain(`Spent|₹${rupees}|`);
      expect(words(html, 'id="payments"')).toContain(`₹${rupees}`);
      expect(words(html, 'id="where"')).toContain(`${category}|₹${rupees}`);
    }
    // The usual month of one further back than the list of months reaches is read too.
    expect(words(await open(db, `/cash?month=${month(9)}`), 'id="sofar"')).toContain("usually |₹500");
  });
});

describe("the month in one picture", () => {
  const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0);
  it.each([
    ["more came in than went out", [flow("earned", "Salary", 1_000), flow("earned", "Interest", 20), flow("spent", "Rent", 400), flow("invested", "Investment", 300)]],
    ["more went out than came in", [flow("earned", "Salary", 100), flow("spent", "Rent", 400), flow("invested", "Investment", 300)]],
    ["investments were sold to spend", [flow("spent", "Rent", 400), flow("returned", "Redemption", 900)]],
    ["nothing came in", [flow("spent", "Rent", 400)]],
  ])("adds up on both sides when %s", (_, flows) => {
    const f = moneyFlow(flows, "2026-11");
    const { now } = moneyView(flows, "2026-11-30", 3);
    expect(sum(f.earned.map((e) => e.minor)) + f.fromBefore + f.fromInvestments).toBe(f.total);
    expect(f.spent + f.invested + f.left).toBe(f.total);
    expect([f.spent, f.left - f.fromBefore, f.invested - f.fromInvestments]).toEqual([now.spent, now.left, now.invested]);
  });

  it("is on Spending with its table, and says where the rest came from in a month that overspent", async () => {
    const db = createTestDb();
    await seedSampleData(db, today);
    const html = await open(db, `/cash?person=all&month=${addMonths(today, -1).slice(0, 7)}`);
    expect(html).toContain('class="flow"');
    expect(words(html, `Where ${monthName(addMonths(today, -1), true)}&#39;s money went</caption>`, "</table>")).toMatch(/Came from\|Salary.*Went to\|Spent.*Spent on\|Rent/);
    await db.prepare("UPDATE bank_txns SET category = 'Self Transfer' WHERE amount_minor > 0").run();
    expect(await open(db, "/cash?person=all")).toContain("so it came from money you already had");
    // The month on show is always one of those to choose from, even with nothing spent in it.
    const quiet = addMonths(today, -8).slice(0, 7);
    expect(await open(db, `/cash?person=all&month=${quiet}`)).toMatch(new RegExp(`href="/cash\\?month=${quiet}[^>]*aria-current`));
  });
});

describe("payees and people", () => {
  const db = createTestDb();
  beforeAll(async () => {
    await seedSampleData(db, today);
  });

  it("adds up each payee the same way one by one and all together", async () => {
    const payees = byPayee(await payeeParts(db, { since: null, personId: null }), payee);
    const rows = await listTransactions(db, { limit: 500 });
    expect(payees.length).toBeGreaterThan(8);
    expect(new Set(payees.map((p) => p.name)).size).toBe(payees.length);
    for (const p of payees) {
      const mine = rows.filter((t) => payee(t) === p.name);
      const total = (sign: number) => mine.filter((t) => Math.sign(t.amountMinor) === sign).reduce((s, t) => s + t.countedMinor, 0);
      expect([p.paid + p.came, p.paidMinor, p.cameMinor], p.name).toEqual([mine.length, total(-1), total(1)]);
      expect(p.last).toBe(mine[0]?.txnDate);
      // The page about it reads exactly the same payments.
      expect((await listTransactions(db, { payee: { name: p.name, byKind: ["Interest", "Bank charges", "Cash withdrawal", "Bank entry"].includes(p.name) } })).filter((t) => payee(t) === p.name).map((t) => t.id)).toEqual(mine.map((t) => t.id));
    }
    expect(payees.map((p) => p.paidMinor)).toEqual([...payees.map((p) => p.paidMinor)].sort((a, b) => b - a));
  });

  it("joins a payee its source names with the same one read off the bank text, whatever the case and spacing", async () => {
    const own = createTestDb();
    await ensurePeople(own, [{ id: "me", displayName: "Me" }, { id: "mom", displayName: "Mother" }]);
    await ensureAccount(own, { id: "joint", kind: "bank", platform: "SBI", label: "Joint", source: "linked", owners: [{ personId: "me", share: 0.5 }, { personId: "mom", share: 0.5 }] });
    const add = (amount: number, merchant: string | null, narration: string, category: string | null = null) =>
      own.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, merchant, narration, category, source, dedupe_key) VALUES ('joint', ?, ?, ?, ?, ?, 'linked', ?)").bind(today, amount, merchant, narration, category, narration).run();
    await add(-100_00, "sample  kirana", "UPI/1");
    await add(-50_00, null, "UPI/DR/SAMPLE KIRANA/PAY");
    await add(-9_00, "SBI", "INT.PD REVERSAL");
    await add(-70_00, "Sample Kirana", "UPI/2", "Self Transfer");
    const html = await open(own, "/cash/payee/1?person=all");
    expect(html).toContain("2 payments");
    expect(words(html, 'class="figs"', "</section>")).toContain("Paid|₹150|");
    expect(words(await open(own, "/cash/payee/1?person=me"), 'class="figs"')).toContain("Paid|₹75|");
    expect(byPayee(await payeeParts(own, { since: null, personId: null }), payee).map((p) => p.name)).toEqual(["Sample Kirana", "Interest"]);
    expect(await open(own, "/cash/payee/3?person=all")).toContain("1 payment");
  });

  it("finds a name typed there, says when there is none, and never puts a name in an address", async () => {
    const list = await open(db, "/cash/payees?person=all");
    expect(list).toContain("Sample Landlord");
    for (const [, href] of list.matchAll(/href="([^"]*)"/g)) expect(href!.toLowerCase()).not.toMatch(/sample|landlord/);
    const part = await (await find(db, "land", { "x-part": "list" })).text();
    expect(part).toMatch(/^<div class="panel" id="payees"/);
    expect([...part.matchAll(/class="t">([^<]*)/g)].map((m) => m[1])).toEqual(["Sample Landlord"]);
    expect(await (await find(db, "  LAND ")).text()).toContain('value="LAND"');
    expect(await (await find(db, "<b>nobody")).text()).toContain("Nobody called &quot;&lt;b&gt;nobody&quot;");
    expect((await find(db, "land", { origin: "https://evil.example" })).status).toBe(403);
  });

  it("counts only money tagged lent, borrowed or paid back with each person", async () => {
    const loans = loansByPerson(await payeeParts(db, { since: null, personId: null, loans: true }), payee);
    expect(loans.map((l) => [l.name, l.lent, l.theyPaid, l.borrowed, l.youPaid, l.out].map((v) => (typeof v === "number" ? v / 100 : v)))).toEqual([
      ["Sample Friend", 7_500, 4_000, 0, 0, 3_500],
      ["Sample Cousin", 0, 0, 5_000, 1_500, -3_500],
      ["Sample Flatmate", 2_200, 2_200, 0, 0, 0],
    ]);
    const html = await open(db, "/cash/people?person=all");
    expect(words(html, 'id="out"')).toMatch(/Still out\|₹3,500\|.*Sample Friend\|₹7,500\| lent · \|₹4,000\| paid back to you/);
    expect(words(html, 'id="over"')).toMatch(/Sample Cousin\|₹5,000\| borrowed · \|₹1,500\| paid back by you/);
    expect(html).toContain("Only payments tagged Lent, Borrowed or Return count");
    // The axis names its lines as they are: ₹2.5k, not ₹3k.
    const friend = loans[0]!;
    expect([...(await open(db, `/cash/payee/${friend.id}?person=all`)).matchAll(/class="tick y"[^>]*>([^<]*)/g)].slice(0, 3).map((m) => m[1])).toEqual(["₹2.5k", "₹5.0k", "₹7.5k"]);
    // What was paid and what came in are each there by month, on one scale.
    const about = await open(db, `/cash/payee/${friend.id}?person=all`);
    const inNov = (side: string) => words(about, `${side} per month</caption>`, "</table>");
    expect(inNov("Paid")).toContain("|₹7,500|");
    expect(inNov("Came in")).toContain("|₹4,000|");
    // None of it is Parent 2's: their page says so instead of showing another's.
    expect(await open(db, "/cash/people?person=parent2")).toContain("Nothing you lent is still out.");
  });

  it("shows what else was paid the day of a payment nobody named, and leads to its payee", async () => {
    const html = await open(db, "/cash?person=all&category=uncategorised");
    const month = (await listTransactions(db, { limit: 500 })).filter((t) => t.category === null && t.flow === "spent" && t.txnDate.startsWith(today.slice(0, 7)));
    if (month.length > 0) expect(html).toMatch(/<dt>Same day<\/dt><dd>(Sample Food App|Nothing else)/);
    const [any] = await listTransactions(db, { flow: "spent", month: today.slice(0, 7) });
    if (any) expect(await open(db, "/cash?person=all")).toContain(`href="/cash/payee/${any.id}"`);
    expect((await app.request("http://localhost/cash/payee/999999", { headers: { host: "localhost" } }, env(db))).status).toBe(404);
  });
});
