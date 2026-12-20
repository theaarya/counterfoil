import { describe, expect, it } from "vitest";
import { parseSbiStatementGrid } from "../src/importers/sbi";
import { readFirstSheet } from "../src/lib/xlsx";
import { SBI_ROWS, SBI_SUMMARY, sbiGrid } from "./fixtures/sbi";
import { buildXlsx } from "./helpers/xlsx";

describe("parseSbiStatementGrid", () => {
  it("reads rows, signs, masked account, period and summary", () => {
    const statement = parseSbiStatementGrid(sbiGrid(SBI_ROWS, SBI_SUMMARY));
    expect(statement.maskedAccount).toBe("XXXX5678");
    expect(statement.periodFrom).toBe("2026-04-01");
    expect(statement.periodTo).toBe("2026-04-30");
    expect(statement.openingBalanceMinor).toBe(100_000);
    expect(statement.closingBalanceMinor).toBe(74_950);
    expect(statement.txns.map((t) => t.amountMinor)).toEqual([50_000, -100_000, 50_000, -25_050]);
    expect(statement.txns[1]?.narration).toBe("TO TRANSFER IMPS/000000000002 TO OWN ACCOUNT");
    expect(statement.txns[3]?.refNo).toBe("000123");
    expect(statement.warnings).toEqual([]);
  });

  it("flags a summary that disagrees with the rows", () => {
    const statement = parseSbiStatementGrid(sbiGrid(SBI_ROWS.slice(0, 3), SBI_SUMMARY));
    expect(statement.warnings).toContain("summary Dr/Cr counts differ from parsed rows");
    expect(statement.warnings).toContain("closing balance differs from last row");
  });

  it("gives identical rows distinct, stable dedupe keys", () => {
    const rows = [
      ["01/04/2026", "A", "", "", "100.00", "1100.00"],
      ["01/04/2026", "B", "", "100.00", "", "1000.00"],
      ["01/04/2026", "C", "", "", "100.00", "1100.00"],
    ];
    const keys = parseSbiStatementGrid(sbiGrid(rows, SBI_SUMMARY)).txns.map((t) => t.dedupeKey);
    expect(new Set(keys).size).toBe(3);
    expect(keys[2]).toBe("2026-04-01|10000|110000|1");
  });

  it("files the bank's own sweep rows as own transfers and leaves every other row uncategorised", () => {
    const rows = [
      ["01/04/2026", "SWEEP TFR DR TO MOD", "", "100.00", "", "1000.00"],
      ["02/04/2026", "SWEEP CREDT TRF OF MOD", "", "", "40.00", "1040.00"],
      ["03/04/2026", "UPI/DR/SWEEPER SERVICES", "", "10.00", "", "1030.00"],
    ];
    expect(parseSbiStatementGrid(sbiGrid(rows, SBI_SUMMARY)).txns.map((t) => t.category)).toEqual(["Self Transfer", "Self Transfer", undefined]);
  });

  it("rejects a sheet without the column row", () => {
    expect(() => parseSbiStatementGrid([["Date", "Narration"]])).toThrow(/column row/);
  });
});

describe("readFirstSheet", () => {
  it("round-trips a statement grid through a real xlsx zip", async () => {
    const grid = sbiGrid(SBI_ROWS, SBI_SUMMARY);
    const read = await readFirstSheet(await buildXlsx(grid));
    expect(parseSbiStatementGrid(read).txns).toHaveLength(4);
    expect(read[1]?.[0]).toBe(grid[1]?.[0]);
  });

  it("explains an encrypted or non-zip file", async () => {
    await expect(readFirstSheet(new Uint8Array(64))).rejects.toThrow(/encrypted/);
  });
});
