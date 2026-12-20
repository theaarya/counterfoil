import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { dailyLinkRange, ensureAccount, ensurePeople, importBankStatement, importTradebook, linkOwnTransfers } from "../src/db/ingest";
import { parseDcbStatementText } from "../src/importers/dcb";
import { parseSbiStatementGrid } from "../src/importers/sbi";
import { parseZerodhaTradebook } from "../src/importers/zerodha";
import { SBI_ROWS, SBI_SUMMARY, sbiGrid } from "./fixtures/sbi";
import { createTestDb } from "./helpers/d1";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

async function setup(db: D1Database) {
  await ensurePeople(db, [
    { id: "me", displayName: "Me" },
    { id: "parent1", displayName: "Parent 1" },
    { id: "parent2", displayName: "Parent 2" },
  ]);
  await ensureAccount(db, {
    id: "joint-bank", kind: "bank", platform: "Bank A", label: "Joint savings", source: "statement",
    owners: [{ personId: "parent1", share: 0.5 }, { personId: "parent2", share: 0.5 }],
  });
  await ensureAccount(db, { id: "bank-b", kind: "bank", platform: "Bank B", label: "Bank B savings", source: "statement", owners: [{ personId: "me", share: 1 }] });
  await ensureAccount(db, { id: "zerodha", kind: "demat", platform: "Zerodha", label: "Zerodha", source: "tradebook", owners: [{ personId: "me", share: 1 }] });
}

describe("statement imports", () => {
  let db: D1Database;
  beforeEach(async () => {
    db = createTestDb();
    await setup(db);
  });

  it("skips rows already imported when statements overlap", async () => {
    const full = parseSbiStatementGrid(sbiGrid(SBI_ROWS, SBI_SUMMARY));
    const first = await importBankStatement(db, { accountId: "joint-bank", kind: "sbi_xlsx", statement: full, fileSha256: "a" });
    expect(first).toMatchObject({ parsed: 4, inserted: 4, duplicates: 0 });

    const again = await importBankStatement(db, { accountId: "joint-bank", kind: "sbi_xlsx", statement: full, fileSha256: "a" });
    expect(again).toMatchObject({ inserted: 0, duplicates: 4 });

    const laterRows = [...SBI_ROWS.slice(1), ["01/05/2026", " BY TRANSFER\n NEFT/SAMPLE", "", "", "100.00", "849.50"]];
    const overlapping = parseSbiStatementGrid(sbiGrid(laterRows, SBI_SUMMARY));
    const third = await importBankStatement(db, { accountId: "joint-bank", kind: "sbi_xlsx", statement: overlapping, fileSha256: "b" });
    expect(third).toMatchObject({ inserted: 1, duplicates: 3 });

    const count = await db.prepare("SELECT COUNT(*) AS n FROM bank_txns").first<number>("n");
    expect(count).toBe(5);
    const masked = await db.prepare("SELECT masked_number FROM accounts WHERE id = 'joint-bank'").first<string>("masked_number");
    expect(masked).toBe("XXXX5678");
  });

  it("links both legs of an IMPS transfer and keeps them out of spend", async () => {
    await importBankStatement(db, {
      accountId: "joint-bank", kind: "sbi_xlsx", statement: parseSbiStatementGrid(sbiGrid(SBI_ROWS, SBI_SUMMARY)), fileSha256: null,
    });
    const dcb = parseDcbStatementText([
      "Opening Balance 0.00",
      "03-04-2026 IMPS/P2A/000000000002/FROM OWN 1,000.00 1,000.00",
      "04-04-2026 UPI:DR:000/SAMPLE 1,000.00 0.00",
      "Closing Balance 0.00",
    ]);
    await importBankStatement(db, { accountId: "bank-b", kind: "dcb_pdf", statement: dcb, fileSha256: null });
    expect(await linkOwnTransfers(db)).toEqual({ bankPairs: 1, remittancePairs: 0, ambiguous: 0 });
    const { results } = await db
      .prepare("SELECT account_id, amount_minor FROM bank_txns WHERE transfer_group IS NOT NULL ORDER BY amount_minor")
      .all<{ account_id: string; amount_minor: number }>();
    expect(results).toEqual([
      { account_id: "joint-bank", amount_minor: -100_000 },
      { account_id: "bank-b", amount_minor: 100_000 },
    ]);
    expect(await linkOwnTransfers(db)).toEqual({ bankPairs: 0, remittancePairs: 0, ambiguous: 0 });
  });

  it("links only inside the given date range", async () => {
    const dcb = parseDcbStatementText([
      "Opening Balance 0.00",
      "03-04-2026 IMPS/P2A/000000000002/FROM OWN 1,000.00 1,000.00",
      "Closing Balance 1,000.00",
    ]);
    await importBankStatement(db, { accountId: "joint-bank", kind: "sbi_xlsx", statement: parseSbiStatementGrid(sbiGrid(SBI_ROWS, SBI_SUMMARY)), fileSha256: null });
    await importBankStatement(db, { accountId: "bank-b", kind: "dcb_pdf", statement: dcb, fileSha256: null });
    expect(await linkOwnTransfers(db, { from: "2026-06-01", to: "2026-06-30" })).toEqual({ bankPairs: 0, remittancePairs: 0, ambiguous: 0 });
    expect(await linkOwnTransfers(db, { from: "2026-04-03", to: "2026-04-03" })).toEqual({ bankPairs: 1, remittancePairs: 0, ambiguous: 0 });
  });

  it("reaches back the nightly link to rows that arrived late, such as a newly linked account's history", async () => {
    expect(await dailyLinkRange(db, "2026-12-13")).toEqual({ from: "2026-11-29", to: "2026-12-13" });
    await db.batch([
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, source, dedupe_key, created_at) VALUES ('bank-b', '2026-03-02', 100, 'linked', 'a', '2026-12-08T03:00:00Z')"),
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, source, dedupe_key, created_at) VALUES ('bank-b', '2025-01-02', 100, 'linked', 'b', '2026-11-01T03:00:00Z')"),
    ]);
    expect(await dailyLinkRange(db, "2026-12-13")).toEqual({ from: "2026-03-02", to: "2026-12-13" });
  });

  it("leaves no half-imported statement when the batch fails", async () => {
    const statement = { ...parseSbiStatementGrid(sbiGrid(SBI_ROWS, SBI_SUMMARY)), maskedAccount: "123456789" };
    await expect(importBankStatement(db, { accountId: "joint-bank", kind: "sbi_xlsx", statement, fileSha256: null })).rejects.toThrow();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM bank_txns").first<number>("n")).toBe(0);
    expect(await db.prepare("SELECT status FROM imports").first<string>("status")).toBe("failed");
  });
});

describe("tradebook imports", () => {
  it("upserts instruments by ISIN and dedupes overlapping exports", async () => {
    const db = createTestDb();
    await setup(db);
    const first = await importTradebook(db, { accountId: "zerodha", trades: parseZerodhaTradebook(fixture("zerodha-eq-fy24.csv")), fileSha256: null });
    const second = await importTradebook(db, { accountId: "zerodha", trades: parseZerodhaTradebook(fixture("zerodha-eq-fy25.csv")), fileSha256: null });
    expect(first).toMatchObject({ inserted: 3, duplicates: 0, periodFrom: "2024-04-02", periodTo: "2025-01-10" });
    expect(second).toMatchObject({ inserted: 2, duplicates: 1 });
    const { results } = await db.prepare("SELECT symbol, kind, asset_class, ticker FROM instruments ORDER BY symbol").all();
    expect(results).toEqual([
      { symbol: "BSEONLY", kind: "stock", asset_class: "equity", ticker: "BSEONLY.BO" },
      { symbol: "SAMPLEGOLD", kind: "stock", asset_class: "gold", ticker: "SAMPLEGOLD.NS" },
      { symbol: "TESTCO", kind: "stock", asset_class: "equity", ticker: "TESTCO.NS" },
    ]);
  });
});

describe("account owners", () => {
  it("takes a config account's owners as the whole list, so a moved account leaves its old owner", async () => {
    const db = createTestDb();
    await setup(db);
    await ensureAccount(db, { id: "joint-bank", kind: "bank", platform: "Bank A", label: "Joint savings", source: "statement", owners: [{ personId: "parent2", share: 1 }] });
    const owners = await db.prepare("SELECT person_id AS p, share FROM account_owners WHERE account_id = 'joint-bank'").all<{ p: string; share: number }>();
    expect(owners.results).toEqual([{ p: "parent2", share: 1 }]);
  });

  it("leaves a corrected owner alone on accounts that set owners only once", async () => {
    const db = createTestDb();
    await setup(db);
    const linked = { id: "linked-1", kind: "bank" as const, platform: "Bank D", label: "Savings", source: "linked" as const, owners: [{ personId: "me", share: 1 }], ownersIfNew: true };
    await ensureAccount(db, linked);
    await db.prepare("UPDATE account_owners SET person_id = 'parent1' WHERE account_id = 'linked-1'").run();
    await ensureAccount(db, linked);
    expect(await db.prepare("SELECT GROUP_CONCAT(person_id) AS p FROM account_owners WHERE account_id = 'linked-1'").first<string>("p")).toBe("parent1");
  });
});
