import { describe, expect, it } from "vitest";
import { cellDate, parseStatementGrid, parseStatementLines, readAmount } from "../src/importers/statement";
import { readTable } from "../src/importers/table";

// Synthetic rows under the headings each bank's own file uses.
const table = async (text: string) => parseStatementGrid(await readTable(new TextEncoder().encode(text)));
const amounts = (s: { txns: { amountMinor: number }[] }) => s.txns.map((t) => t.amountMinor);

describe("a bank statement by its headings", () => {
  it.each([
    ["debit and credit columns", "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/12/26,UPI-SHOP,123,01/12/26,100.00,,900.00\n02/12/26,SALARY,456,02/12/26,,500.00,1400.00"],
    ["bracketed units in the headings, a serial number first", "S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount(INR),Deposit Amount(INR),Balance(INR)\n1,01/12/2026,01/12/2026,-,UPI-SHOP,100.0,0.0,900.0\n2,02/12/2026,02/12/2026,-,SALARY,0.0,500.0,1400.0"],
    ["one amount and a Dr/Cr column", "Sl. No.,Transaction Date,Value Date,Description,Chq / Ref No.,Amount,Dr / Cr,Balance,Dr / Cr\n1,01-12-2026,01-12-2026,UPI-SHOP,1,100.00,DR,900.00,CR\n2,02-12-2026,02-12-2026,SALARY,2,500.00,CR,1400.00,CR"],
    ["newest first", "Tran Date,Particulars,Debit,Credit,Balance\n02-12-2026,SALARY,,500.00,1400.00\n01-12-2026,UPI-SHOP,100.00,,900.00"],
    ["lines of its own above and below", "Account No :,XXXXXX1234\nName,Someone\n\nTxn Date,Description,Debit,Credit,Balance\n1 Dec 2026,UPI-SHOP,100.00,,900.00\n2 Dec 2026,SALARY,,500.00,\"1,400.00\"\nTotal,,100.00,500.00,"],
    ["a web page saved as .xls", "<table><tr><td>Txn Date</td><td>Description</td><td>Debit</td><td>Credit</td><td>Balance</td></tr><tr><td>01/12/2026</td><td>UPI-SHOP</td><td>100.00</td><td>&nbsp;</td><td>900.00</td></tr><tr><td>02/12/2026</td><td>SALARY</td><td></td><td>500.00</td><td>1,400.00</td></tr></table>"],
    ["tabs", "Txn Date\tDescription\tDebit\tCredit\tBalance\n01/12/2026\tUPI-SHOP\t100.00\t\t900.00\n02/12/2026\tSALARY\t\t500.00\t1,400.00"],
  ])("reads %s", async (_, text) => {
    const got = await table(text);
    expect(amounts(got)).toEqual([-10_000, 50_000]);
    expect([got.periodFrom, got.periodTo, got.closingBalanceMinor, got.warnings]).toEqual(["2026-12-01", "2026-12-02", 140_000, []]);
    expect(got.txns[0]!.narration).toBe("UPI-SHOP");
  });

  it("masks the account number and never keeps the whole of it", async () => {
    const got = await table("Account Number : 50100012345678\nDate,Details,Debit,Credit,Balance\n01/12/2026,A,,5.00,5.00");
    expect(got.maskedAccount).toBe("XXXX5678");
  });

  it("refuses a file whose balances don't follow, and one that is no statement", async () => {
    await expect(table("Date,Details,Debit,Credit,Balance\n01/12/2026,A,1.00,,9.00\n02/12/2026,B,1.00,,3.00\n03/12/2026,C,1.00,,7.00\n04/12/2026,D,1.00,,1.00")).rejects.toThrow("don't add up");
    await expect(table("Name,Colour\nA,Red")).rejects.toThrow("doesn't look like a bank statement");
    await expect(readTable(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1]))).rejects.toThrow("save it as .xlsx or CSV");
  });

  it("reads amounts and dates however they are written", () => {
    expect(["1,23,456.70", "(50.00)", "12.00 Dr", "₹5", "-", "", "0.30000000000000004", ".5"].map(readAmount)).toEqual([12_345_670, -5_000, -1_200, 500, null, null, 30, 50]);
    expect(["01/12/26", "1-Dec-2026", "01 Dec 26", "2026-12-01", "01/12/2026 14:05", "46357", "31/02/2026", "Total"].map(cellDate)).toEqual(["2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01", null, null]);
  });
});

describe("headings that could be misread", () => {
  const amounts = async (text: string) => (await table(text)).txns.map((t) => [t.amountMinor, t.balanceMinor]);
  it("reads Axis's short ones, a side called Debit/Credit, and an overdrawn balance", async () => {
    expect(await amounts("Tran Date,CHQNO,PARTICULARS,DR,CR,BAL,SOL\n01-12-2026,,SHOP,100.00,,900.00,1\n02-12-2026,,PAY,,500.00,1400.00,1")).toEqual([[-10_000, 90_000], [50_000, 140_000]]);
    expect(await amounts("Date,Narration,Amount,Debit/Credit,Balance\n01/12/2026,SHOP,500.00,DR,500.00\n02/12/2026,PAY,200.00,CR,700.00")).toEqual([[-50_000, 50_000], [20_000, 70_000]]);
    expect(await amounts("Date,Description,Amount,Dr / Cr,Balance,Dr / Cr\n01/12/2026,SHOP,300.00,DR,200.00,DR\n02/12/2026,PAY,500.00,CR,300.00,CR")).toEqual([[-30_000, -20_000], [50_000, 30_000]]);
  });
  it("refuses two rows that don't add up, however few", async () => {
    await expect(table("Date,Narration,Debit,Credit,Balance\n01/12/2026,SHOP,100,,900\n02/12/2026,PAY,,500,9999")).rejects.toThrow("don't add up");
  });
});

describe("a PDF statement", () => {
  it("takes no account number from a payment's own words", () => {
    expect(parseStatementLines(["Opening Balance 1,000.00", "01-12-2026 TO A/C NO 99887766 100.00 900.00", "02-12-2026 PAY 50.00 950.00"]).maskedAccount).toBeNull();
  });

  it("tells money in from money out by the balance, and keeps what isn't a payment out", () => {
    const got = parseStatementLines(["Account No : 000012341234", "Opening Balance 1,000.00", "Date Details Amount Balance", "01-12-2026 UPI/SHOP 100.00 900.00", "02 Dec 2026 02 Dec 2026 SALARY 500.00 1,400.00 Cr", "Page 1 of 2", "03/12/26 ATM 200.00 0.00 1,200.00"]);
    expect(amounts(got)).toEqual([-10_000, 50_000, -20_000]);
    expect([got.maskedAccount, got.openingBalanceMinor, got.closingBalanceMinor]).toEqual(["XXXX1234", 100_000, 120_000]);
  });
  it("starts from the first balance when no opening one is printed, and says so", () => {
    const got = parseStatementLines(["01-12-2026 A 100.00 900.00", "02-12-2026 B 50.00 850.00"]);
    expect([amounts(got), got.warnings.length]).toEqual([[-5_000], 1]);
  });
  it("refuses rows it can't follow", () => {
    expect(() => parseStatementLines(["Opening Balance 10.00", "01-12-2026 A 100.00 900.00", "02-12-2026 B 50.00 7.00", "03-12-2026 C 50.00 1.00"])).toThrow("CSV or Excel");
  });
});
