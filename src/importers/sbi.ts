import { parseDayFirstDate, isDayFirstDate } from "../lib/dates";
import { parseAmountToMinor } from "../lib/money";
import {
  assignStatementDedupeKeys,
  countBalanceChainBreaks,
  maskAccountNumber,
  type BankStatement,
  type StatementTxn,
} from "./types";

// SBI account statement .xlsx (already unlocked):
// header block, then `Date | Details | Ref No/Cheque No | Debit | Credit | Balance`, then a summary block.
const COLUMN_ROW = ["date", "details", "ref no/cheque no", "debit", "credit", "balance"];
const SUMMARY_HEADER = "brought forward";
// SBI's auto-sweep (MODS) writes "SWEEP TFR DR …" into the linked deposit and "SWEEP CREDT TRF …" back: money
// moving within the account holder's own money, so they are filed as own transfers.
const SWEEP_NARRATION = /^SWEEP\b/i;
const OWN_TRANSFER_CATEGORY = "Self Transfer";

const normalise = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

function labelledValue(grid: string[][], label: RegExp): string | undefined {
  for (const row of grid) {
    for (const cell of row) {
      const [name, ...rest] = (cell ?? "").split(":");
      if (name && label.test(name.trim()) && rest.length > 0) return rest.join(":").trim();
    }
  }
  return undefined;
}

export function parseSbiStatementGrid(grid: string[][]): BankStatement {
  const warnings: string[] = [];
  const headerIndex = grid.findIndex((row) =>
    COLUMN_ROW.every((name, i) => normalise(row[i]).toLowerCase() === name),
  );
  if (headerIndex < 0) throw new Error("Not an SBI statement: column row not found");

  const rows: Omit<StatementTxn, "dedupeKey">[] = [];
  let i = headerIndex + 1;
  for (; i < grid.length; i++) {
    const row = grid[i] ?? [];
    if (!isDayFirstDate(row[0] ?? "")) break;
    const [date = "", details, ref, debit, credit, balance = ""] = row;
    const debitMinor = normalise(debit) ? parseAmountToMinor(debit ?? "") : 0;
    const creditMinor = normalise(credit) ? parseAmountToMinor(credit ?? "") : 0;
    const amountMinor = creditMinor - debitMinor;
    if (amountMinor === 0) {
      warnings.push(`row ${i + 1}: zero amount skipped`);
      continue;
    }
    rows.push({
      txnDate: parseDayFirstDate(date),
      narration: normalise(details),
      refNo: normalise(ref) || null,
      amountMinor,
      balanceMinor: parseAmountToMinor(balance),
      ...(SWEEP_NARRATION.test(normalise(details)) && { category: OWN_TRANSFER_CATEGORY }),
    });
  }
  const txns = assignStatementDedupeKeys(rows);

  const accountDigits = labelledValue(grid, /^account number$/i)?.replace(/\D/g, "");
  const period = labelledValue(grid, /^statement from$/i)?.match(/(\d{1,2}-\d{1,2}-\d{4})\s+to\s+(\d{1,2}-\d{1,2}-\d{4})/i);

  // Summary block: Brought Forward | Dr Count | Cr Count | Total Debits | Total Credits | Closing Balance.
  let openingBalanceMinor: number | null = null;
  let closingBalanceMinor: number | null = null;
  const summaryIndex = grid.findIndex((row, r) => r >= i && normalise(row[0]).toLowerCase().startsWith(SUMMARY_HEADER));
  const summary = summaryIndex >= 0 ? grid[summaryIndex + 1] : undefined;
  if (summary) {
    const [broughtForward = "", drCount = "", crCount = "", , , closing = ""] = summary.map((c) => normalise(c));
    openingBalanceMinor = parseAmountToMinor(broughtForward);
    closingBalanceMinor = parseAmountToMinor(closing);
    const debits = txns.filter((t) => t.amountMinor < 0).length;
    const credits = txns.length - debits;
    if (Number(drCount) !== debits || Number(crCount) !== credits) warnings.push("summary Dr/Cr counts differ from parsed rows");
    const lastBalance = txns.at(-1)?.balanceMinor;
    if (lastBalance !== undefined && lastBalance !== closingBalanceMinor) warnings.push("closing balance differs from last row");
  } else {
    warnings.push("summary block not found");
  }
  const breaks = countBalanceChainBreaks(openingBalanceMinor, txns);
  if (breaks > 0) warnings.push(`${breaks} rows break the balance chain`);

  return {
    maskedAccount: accountDigits ? maskAccountNumber(accountDigits) : null,
    periodFrom: period?.[1] ? parseDayFirstDate(period[1]) : (txns[0]?.txnDate ?? null),
    periodTo: period?.[2] ? parseDayFirstDate(period[2]) : (txns.at(-1)?.txnDate ?? null),
    openingBalanceMinor,
    closingBalanceMinor,
    txns,
    warnings,
  };
}
