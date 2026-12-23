import { beforeEach, describe, expect, it } from "vitest";
import { ALL_MATCH, BALANCE_GAP, checkBalances } from "../src/valuation/balances";
import { createTestDb } from "./helpers/d1";

describe("each bank account against its own balance", () => {
  let db: D1Database;
  const read = (day: string, rupees: number) =>
    db
      .prepare("INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source) VALUES (?1, 'f1', ?2, 'INR', 1, ?2, ?1, 'linked') ON CONFLICT DO UPDATE SET balance_minor = excluded.balance_minor")
      .bind(day, Math.round(rupees * 100))
      .run();
  let n = 0;
  const pay = (account: string, day: string, rupees: number, balance: number | null = null) =>
    db
      .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, balance_minor, source, dedupe_key) VALUES (?, ?, ?, ?, 'x', ?)")
      .bind(account, day, Math.round(rupees * 100), balance === null ? null : Math.round(balance * 100), `k${n++}`)
      .run();
  const open = async () => (await db.prepare("SELECT subject, detail FROM review_queue WHERE kind = ? AND resolved_at IS NULL").bind(BALANCE_GAP).all<{ subject: string; detail: string }>()).results;

  beforeEach(async () => {
    db = await createTestDb();
    await db.batch([
      db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('f1', 'bank', 'ICICI', 'ICICI', 'linked')"),
      db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('s1', 'bank', 'DCB', 'DCB', 'statement')"),
    ]);
    await pay("f1", "2026-12-07", -100);
    await read("2026-12-08", 1_000);
  });

  const gapOf = async (account: string, day: string) => {
    await checkBalances(db, day);
    const found = (await open()).find((r) => r.subject.startsWith(`${account}:`));
    return found ? Number(found.subject.split(":")[1]) : 0;
  };

  it("counts a payment made after the morning's reading on the next one, not as a gap", async () => {
    // Read at 8 am, spent at noon: that day's own reading doesn't have it yet.
    await read("2026-12-09", 1_000);
    await pay("f1", "2026-12-09", -250.5);
    await read("2026-12-10", 749.5);
    await pay("s1", "2026-12-01", 500, 1_500);
    expect(await checkBalances(db, "2026-12-10")).toEqual({ source: "balances", ok: true, rows: 2, detail: ALL_MATCH });
    expect(await open()).toEqual([]);
  });

  it("names the account and the amount to the paisa when a payment is missing, and clears it when the payment comes", async () => {
    await pay("s1", "2026-12-01", 500, 1_500);
    await read("2026-12-10", 599.6);
    expect(await checkBalances(db, "2026-12-10")).toMatchObject({ ok: true, rows: 2, detail: "1 of 2 match their payments" });
    expect(await open()).toEqual([{ subject: "f1:-40040", detail: "ICICI: the balance is ₹400.40 less than its payments since 8 Dec 2026 come to" }]);
    // Still named weeks later, though each day since adds up on its own.
    await read("2027-02-20", 599.6);
    await checkBalances(db, "2027-02-20");
    expect(await open()).toHaveLength(1);
    await pay("f1", "2026-12-09", -400.4);
    expect(await checkBalances(db, "2027-02-20")).toMatchObject({ detail: ALL_MATCH });
    expect(await open()).toEqual([]);
  });

  it("keeps a gap, and doesn't say all is well, on a night the account couldn't be checked", async () => {
    await pay("s1", "2026-12-01", 500, 1_500);
    await read("2026-12-10", 600);
    await checkBalances(db, "2026-12-10");
    // The source wasn't read: no balance for the day.
    expect(await checkBalances(db, "2026-12-11")).toMatchObject({ rows: 1, detail: "1 of 2 match their payments; couldn't check ICICI" });
    expect(await open()).toHaveLength(1);
  });

  it("says so when every day it was read had payments, so there is nothing to start from", async () => {
    await db.prepare("DELETE FROM balances_daily").run();
    for (const day of ["2026-12-09", "2026-12-10"]) {
      await pay("f1", day, -10);
      await read(day, 900);
    }
    expect((await checkBalances(db, "2026-12-10")).detail).toContain("couldn't check ICICI");
  });

  it("starts only from a reading that has payments before it, as an account may be followed from a later day", async () => {
    await pay("s1", "2026-12-01", 500, 1_500);
    await db.prepare("DELETE FROM bank_txns WHERE account_id = 'f1'").run();
    await read("2026-12-09", 800);
    await pay("f1", "2026-12-11", -50);
    await read("2026-12-12", 750);
    expect((await checkBalances(db, "2026-12-12")).detail).toContain("couldn't check ICICI");
    expect(await open()).toEqual([]);
  });

  it("drops an account taken out of its source, and its gap, after a month without a balance", async () => {
    await pay("s1", "2026-12-01", 500, 1_500);
    await read("2026-12-10", 600);
    await checkBalances(db, "2026-12-10");
    await checkBalances(db, "2027-01-05");
    expect(await open()).toHaveLength(1);
    expect((await checkBalances(db, "2027-01-20")).detail).toBe(ALL_MATCH);
    expect(await open()).toEqual([]);
  });

  it("asks again for another gap in the same account", async () => {
    await read("2026-12-10", 600);
    await checkBalances(db, "2026-12-10");
    const first = await db.prepare("SELECT id FROM review_queue").first<number>("id");
    await pay("f1", "2026-12-09", -400);
    await read("2026-12-11", 100);
    await checkBalances(db, "2026-12-11");
    expect((await open()).map((r) => r.subject)).toEqual(["f1:-50000"]);
    expect(await db.prepare("SELECT id FROM review_queue WHERE resolved_at IS NULL").first<number>("id")).not.toBe(first);
  });

  it("finds a payment that is in twice", async () => {
    await pay("f1", "2026-12-09", -400);
    await pay("f1", "2026-12-09", -400);
    await read("2026-12-10", 600);
    expect(await gapOf("f1", "2026-12-10")).toBe(40_000);
  });

  it("goes by the day the balance is from when the account wasn't refreshed", async () => {
    await pay("f1", "2026-12-09", -100);
    await read("2026-12-10", 900);
    await db.prepare("INSERT INTO balances_daily SELECT '2026-12-12', account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source FROM balances_daily WHERE as_of = '2026-12-10'").run();
    await pay("f1", "2026-12-11", -50);
    expect(await gapOf("f1", "2026-12-12")).toBe(0);
  });

  it("leaves out a closed account", async () => {
    await read("2026-12-10", 600);
    await db.prepare("UPDATE accounts SET closed_on = '2026-12-09' WHERE id = 'f1'").run();
    expect((await checkBalances(db, "2026-12-10")).detail).not.toContain("ICICI");
    expect(await open()).toEqual([]);
  });

  it("checks a statement account from its first row to its last", async () => {
    await pay("s1", "2026-12-01", 500, 1_500);
    await pay("s1", "2026-12-05", -200, 1_300);
    await pay("s1", "2026-12-06", -300, 1_000);
    expect(await gapOf("s1", "2026-12-08")).toBe(0);
    await db.prepare("DELETE FROM bank_txns WHERE account_id = 's1' AND txn_date = '2026-12-05'").run();
    expect(await gapOf("s1", "2026-12-08")).toBe(-20_000);
  });
});
