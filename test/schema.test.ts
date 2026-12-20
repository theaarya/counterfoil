import { describe, expect, it } from "vitest";
import { createTestDb } from "./helpers/d1";

describe("schema", () => {
  it("rejects an unmasked account number", async () => {
    const db = createTestDb();
    const insert = (masked: string) =>
      db
        .prepare("INSERT INTO accounts (id, kind, platform, label, masked_number, source) VALUES (?, 'bank', 'Test Bank', 'Savings', ?, 'manual')")
        .bind(`acct-${masked}`, masked)
        .run();
    await expect(insert("XXXX1234")).resolves.toBeTruthy();
    await expect(insert("123456789012")).rejects.toThrow(/CHECK/);
  });

  it("accepts each manual asset kind and enforces its required fields", async () => {
    const db = createTestDb();
    await db.prepare("INSERT INTO people (id, display_name) VALUES ('me', 'Me')").run();
    await db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('wallet-1', 'crypto', 'Exchange', 'Wallet', 'manual')").run();
    await db.prepare("INSERT INTO instruments (symbol, kind, asset_class, currency, coingecko_id) VALUES ('BTC', 'crypto', 'crypto', 'INR', 'bitcoin')").run();
    const rows = [
      "INSERT INTO manual_assets (person_id, kind, label, amount_minor) VALUES ('me', 'cash', 'Wallet cash', 500000)",
      "INSERT INTO manual_assets (person_id, kind, label, weight_g, purity) VALUES ('me', 'gold_item', 'Chain', 10, 0.916)",
      "INSERT INTO manual_assets (person_id, kind, label, amount_minor, currency) VALUES ('me', 'claim', 'Exchange claim', 12000, 'USD')",
      "INSERT INTO manual_assets (person_id, kind, label, account_id, instrument_id, quantity, cost_minor) VALUES ('me', 'fixed_holding', 'BTC', 'wallet-1', 1, 0.001, 1000000)",
    ];
    for (const sql of rows) await db.prepare(sql).run();
    await expect(
      db.prepare("INSERT INTO manual_assets (person_id, kind, label) VALUES ('me', 'gold_item', 'No weight')").run(),
    ).rejects.toThrow(/CHECK/);
    await expect(
      db.prepare("INSERT INTO manual_assets (person_id, kind, label, amount_minor) VALUES ('me', 'jewel', 'Bad kind', 1)").run(),
    ).rejects.toThrow(/CHECK/);
  });
});
