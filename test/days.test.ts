import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { monthDays, paceOf } from "../src/analysis/money";
import { app } from "../src/app";
import { inr } from "../src/dashboard/format";
import { flowsByMonth, listTransactions, spentByDay } from "../src/db/queries";
import { addMonths, istDate } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

// Spending day by day: the days add up to the month everywhere, and a chosen day lists its own payments.

const today = istDate(new Date());
const month = today.slice(0, 7);
/** The family's page is the longer one; mine is held to the limit in speed.test.ts. */
const LATE_KB = 66;
const paid = (txnDate: string, countedMinor: number, countedAs = "food") => ({ txnDate, countedMinor, countedAs });

describe("a month's days", () => {
  it("adds up by day, in all and by category, and stops at today", () => {
    const got = monthDays([paid("2026-12-02", 500, "rent"), paid("2026-12-02", 700), paid("2026-12-04", 100, "fun"), paid("2026-12-04", 50, "books")], "2026-12", "2026-12-05", 2);
    expect([got.length, got.days.length, got.named]).toEqual([31, 5, ["food", "rent"]]);
    expect(got.days.map((d) => [d.minor, d.count, d.soFar])).toEqual([[0, 0, 0], [1200, 2, 1200], [0, 0, 1200], [150, 2, 1350], [0, 0, 1350]]);
    expect(got.days[1]).toMatchObject({ biggest: { countedMinor: 700 }, byThen: [700, 500] });
    expect(got.days[4]).toMatchObject({ biggest: null, byThen: [700, 500] });
  });
  it("gives an earlier month all its days, and puts a payment dated outside it on none", () => {
    const got = monthDays([paid("2026-02-28", 100), paid("2026-01-31", 40), paid("2026-03-01", 5)], "2026-02", "2026-12-05", 5);
    expect([got.days.length, got.days.at(-1)!.soFar, got.elsewhere]).toEqual([28, 100, { count: 2, minor: 45 }]);
    expect(monthDays([], "2026-02", "2026-12-05", 5)).toMatchObject({ named: [], elsewhere: { count: 0, minor: 0 } });
  });
});

describe("late in a long month", () => {
  afterEach(() => void vi.useRealTimers());
  it("keeps the page small when every day has come", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T08:00:00Z") });
    const db = createTestDb();
    await seedSampleData(db, "2026-12-31");
    const html = await (await app.request("http://localhost/cash?person=all", { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" } as unknown as Env)).text();
    expect(html).toContain('aria-valuetext="31 Dec: ');
    expect(html.length / 1024).toBeLessThanOrEqual(LATE_KB);
  });
});

describe("on Spending", () => {
  const db = createTestDb();
  const open = async (path: string) => (await app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" } as unknown as Env)).text();
  const said = (html: string) => {
    const at = html.indexOf("data-days=");
    return at < 0 ? null : (JSON.parse(html.slice(html.indexOf(">", html.indexOf("<script", at)) + 1, html.indexOf("</script>", at))) as { month: string; days: [number, number, string, number, ...number[]][] }).days;
  };
  const listed = (html: string) => html.slice(html.indexOf('id="payments"')).match(/<details class="tx/g)?.length ?? 0;
  beforeAll(async () => {
    await seedSampleData(db, today);
  });

  it("agrees with the month's Spent and the running total, for Me and the family, this month and before", async () => {
    let seen = 0;
    for (const back of [0, 1, 2]) {
      for (const person of ["me", "all"]) {
        const m = addMonths(`${month}-01`, -back).slice(0, 7);
        const id = person === "all" ? undefined : person;
        const days = said(await open(`/cash?month=${m}&person=${person}`));
        const spent = (await flowsByMonth(db, today, 6, id)).filter((f) => f.month === m && f.flow === "spent").reduce((s, f) => s + f.totalMinor, 0);
        if (spent === 0) continue;
        seen++;
        const line = paceOf(await spentByDay(db, today, 6, id), m, today, []).now;
        let sum = 0;
        // biome-ignore lint/suspicious/noAssignInExpressions: a running total, added up as it is read.
        expect(days!.map(([own]) => inr((sum += own)))).toEqual(line.map((v) => inr(v)));
        expect(inr(sum)).toBe(inr(spent));
        for (const [own, , , , ...tags] of days!) expect(tags.reduce((s, v) => s + v, 0)).toBeCloseTo(own, 0);
      }
    }
    expect(seen).toBeGreaterThan(2);
  });

  it("lists a chosen day's payments, and shows the whole month for a day that isn't one", async () => {
    const rows = await listTransactions(db, { flow: "spent", month: addMonths(`${month}-01`, -1).slice(0, 7), limit: 500 });
    const date = rows[0]!.txnDate;
    const m = date.slice(0, 7);
    const own = rows.filter((r) => r.txnDate === date).length;
    const html = await open(`/cash?month=${m}&day=${Number(date.slice(8))}&person=all`);
    expect(listed(html)).toBe(own);
    expect(html).toMatch(/id="view-days" checked/);
    expect(html).toContain(`value="${Number(date.slice(8))}" aria-label="Day of`);
    for (const wrong of ["0", "32", "-1", "1.5", "x"]) expect(listed(await open(`/cash?month=${m}&day=${wrong}&person=all`))).toBe(Math.min(40, rows.length));
    // Tomorrow hasn't happened, and a category asked for as well comes first.
    expect(await open(`/cash?month=${m}&day=1&category=${encodeURIComponent(rows[0]!.countedAs)}&person=all`)).toMatch(/id="view-total" checked/);
    const [y, mo] = m.split("-").map(Number);
    expect(new Date(Date.UTC(y!, mo!, 0)).getUTCDate()).toBe(said(html)!.length);
  });

  it("names a payment counted in this month but dated outside it, and puts it on no day", async () => {
    const m = addMonths(`${month}-01`, -1).slice(0, 7);
    const [one] = await listTransactions(db, { flow: "spent", month: m, limit: 1 });
    const move = (to: string | null) => db.prepare("UPDATE bank_txns SET flow_month = ? WHERE id = ?").bind(to, one!.id).run();
    const before = addMonths(`${month}-01`, -2).slice(0, 7);
    await move(before);
    const html = (await open(`/cash?month=${before}&person=all`)).replace(/<[^>]+>/g, "");
    expect(html).toContain(`Not on a day here: 1 payment, ${inr(one!.countedMinor)}, that its source counts in`);
    await move(null);
    expect(await open(`/cash?month=${before}&person=all`)).not.toContain("Not on a day here");
  });

  it("says when nothing was spent, and Show all shows all", async () => {
    const quiet = addMonths(`${month}-01`, -30).slice(0, 7);
    expect(await open(`/cash?month=${quiet}&person=all`)).toContain("Nothing spent in ");
    const [one] = await listTransactions(db, { flow: "spent", month, limit: 1 });
    await db.batch(
      Array.from({ length: 45 }, (_, i) =>
        db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, narration, category, dedupe_key, source) VALUES (?, ?, ?, ?, 'Groceries', ?, 'sample')").bind(one!.accountId, `${month}-01`, -1000 - i, `UPI/P2M/${i}/CORNER SHOP ${i}`, `days-${i}`),
      ),
    );
    const some = await open("/cash?person=all");
    expect(listed(some)).toBe(40);
    const more = /href="(\/cash\?[^"]*show=all)"/.exec(some)![1]!.replaceAll("&amp;", "&");
    expect(listed(await open(`${more}&person=all`))).toBeGreaterThan(45);
    expect(listed(await open(`/cash?month=${month}&day=1&show=all&person=all`))).toBeGreaterThanOrEqual(45);
  });
});
