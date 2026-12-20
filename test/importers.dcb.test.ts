import { describe, expect, it } from "vitest";
import { parseDcbStatementText } from "../src/importers/dcb";
import { DCB_LINES } from "./fixtures/dcb";

describe("parseDcbStatementText", () => {
  it("infers debit and credit from the balance change", () => {
    const statement = parseDcbStatementText(DCB_LINES);
    expect(statement.txns.map((t) => t.amountMinor)).toEqual([800_000, -25_000, 1_250, -100_000]);
    expect(statement.txns.map((t) => t.txnDate)).toEqual(["2026-02-02", "2026-02-04", "2026-02-28", "2026-03-01"]);
    expect(statement.maskedAccount).toBe("XXXX2345");
    expect(statement.periodFrom).toBe("2026-02-02");
    expect(statement.periodTo).toBe("2026-03-20");
    expect(statement.closingBalanceMinor).toBe(676_250);
  });

  it("skips charge rows that don't chain onto the balance and reports them", () => {
    const statement = parseDcbStatementText(DCB_LINES);
    expect(statement.txns.some((t) => t.narration.includes("CHARGE"))).toBe(false);
    expect(statement.warnings).toEqual(["1 row-like lines skipped (did not chain onto the running balance)"]);
  });

  it("warns when the statement's own count disagrees", () => {
    const lines = DCB_LINES.map((l) => (l.startsWith("Total Number") ? "Total Number of Transactions 3 2" : l));
    expect(parseDcbStatementText(lines).warnings).toContain("statement transaction count differs from parsed rows");
  });

  it("rejects text without an opening balance", () => {
    expect(() => parseDcbStatementText(["02-02-2026 X 1.00 1.00"])).toThrow(/opening balance/);
  });
});
