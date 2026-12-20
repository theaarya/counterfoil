import { parseDayFirstDate } from "../lib/dates";
import { parseAmountToMinor } from "../lib/money";
import { assignStatementDedupeKeys, maskAccountNumber, type BankStatement, type StatementTxn } from "./types";

// DCB statement PDF text (already unlocked), one line per text row as unpdf extracts it.
// Rows read `DD-MM-YYYY <details> <amount> <balance>`; withdrawal vs deposit isn't labelled,
// so the sign comes from the balance change. Rows that don't chain onto the running balance
// (pending/recovered charges tables, which pdf text can interleave with the ledger) are skipped.
const ROW = /^(\d{2}-\d{2}-\d{4})\s+(.*?)\s+(-?[\d,]+\.\d{2})\s+(-?[\d,]+\.\d{2}(?:\s*(?:Cr|Dr))?)$/i;
const OPENING = /^Opening Balance\s+(-?[\d,]+\.\d{2})/i;
const CLOSING = /^Closing Balance\s+(-?[\d,]+\.\d{2})/i;
const PERIOD = /Statement Period\s*:\s*(\d{2}-\d{2}-\d{4})\s+To\s+(\d{2}-\d{2}-\d{4})/i;
const ACCOUNT = /Account Number\s*:?\s*(\d{6,})/i;
const TXN_COUNTS = /^Total Number of Transactions\s+(\d+)\s+(\d+)/i;

export function parseDcbStatementText(lines: string[]): BankStatement {
  const warnings: string[] = [];
  const trimmed = lines.map((line) => line.replace(/\s+/g, " ").trim());
  const openingIndex = trimmed.findIndex((line) => OPENING.test(line));
  if (openingIndex < 0) throw new Error("Not a DCB statement: opening balance line not found");
  const openingBalanceMinor = parseAmountToMinor(OPENING.exec(trimmed[openingIndex] ?? "")?.[1] ?? "");

  const rows: Omit<StatementTxn, "dedupeKey">[] = [];
  let running = openingBalanceMinor;
  let closingBalanceMinor: number | null = null;
  let closingIndex = trimmed.length;
  let skipped = 0;
  for (let i = openingIndex + 1; i < trimmed.length; i++) {
    const line = trimmed[i] ?? "";
    const closing = CLOSING.exec(line);
    if (closing) {
      closingBalanceMinor = parseAmountToMinor(closing[1] ?? "");
      closingIndex = i;
      break;
    }
    const match = ROW.exec(line);
    if (!match) continue;
    const [, date = "", details = "", amountText = "", balanceText = ""] = match;
    const amount = parseAmountToMinor(amountText);
    const balance = parseAmountToMinor(balanceText);
    const signed = running + amount === balance ? amount : running - amount === balance ? -amount : null;
    if (signed === null || signed === 0) {
      skipped++;
      continue;
    }
    rows.push({ txnDate: parseDayFirstDate(date), narration: details, refNo: null, amountMinor: signed, balanceMinor: balance });
    running = balance;
  }
  if (skipped > 0) warnings.push(`${skipped} row-like lines skipped (did not chain onto the running balance)`);
  if (closingBalanceMinor === null) warnings.push("closing balance line not found");
  else if (closingBalanceMinor !== running) warnings.push("closing balance differs from last row");

  const counts = trimmed.slice(closingIndex).map((line) => TXN_COUNTS.exec(line)).find(Boolean);
  if (counts && Number(counts[1]) + Number(counts[2]) !== rows.length) {
    warnings.push("statement transaction count differs from parsed rows");
  }

  const text = trimmed.join("\n");
  const period = PERIOD.exec(text);
  const accountDigits = ACCOUNT.exec(text)?.[1];
  const txns = assignStatementDedupeKeys(rows);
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
