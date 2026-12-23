import { parseAmountToMinor } from "../lib/money";
import { assignStatementDedupeKeys, countBalanceChainBreaks, maskAccountNumber, type BankStatement, type StatementTxn } from "./types";
import { FileError, findColumns, heading } from "./table";
import { readDate } from "./trades";

// A bank statement from any bank, read by what its columns are called rather than by which bank made it. The running
// balance proves the reading: each row's balance has to be the one before it plus or minus the row's amount.

const COLUMNS = {
  date: /^(txn|tran|transaction|trans|posting|post)? ?date( time)?$|^date\b/,
  narration: /narration|description|particulars|remarks|details/,
  ref: /\bref\b|reference|\bchq\b|cheque|instrument (no|id)|utr/,
  debit: /withdrawal|^(?!.*\bcredit\b).*\bdebit\b|^dr( amount)?$|paid out|money out/,
  credit: /deposit|^(?!.*\bdebit\b).*\bcredit\b|^cr( amount)?$|paid in|money in/,
  balance: /balance|^bal( amount| amt)?$/,
  amount: /^(transaction |txn )?(amount|amt)\b/,
  side: /^(dr cr|cr dr|debit credit|type|transaction type|txn type|d c)$/,
} as const;
type Column = keyof typeof COLUMNS;

const clean = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const EMPTY = /^(-|–|0|0\.0+|na|n\/a|nil)?$/i;
/** An amount as banks write it: "1,234.50", "(500.00)", "INR 20", "300.0000", "12.00 Dr", "+45". Null for an empty cell. */
export function readAmount(text: string | undefined): number | null {
  const cell = clean(text).replace(/^(inr|rs\.?|₹)\s*/i, "").replace(/^\+/, "").replace(/\((cr|dr)\)$/i, "$1").replace(/^\((.*)\)$/, "-$1");
  if (EMPTY.test(cell)) return null;
  const number = /^(-?)([\d,]*)(?:\.(\d+))?\s*(cr|dr)?\.?$/i.exec(cell);
  if (!number) throw new FileError(`Not an amount: "${cell.slice(0, 20)}"`);
  // Excel keeps 0.1 + 0.2 as 0.30000000000000004.
  const paise = Math.round(Number(`0.${number[3] ?? "0"}`) * 100);
  const whole = parseAmountToMinor(`${number[2] || "0"}`) + paise;
  return (number[1] === "-") !== (number[4]?.toLowerCase() === "dr") ? -whole : whole;
}

const EXCEL_DAY_ZERO = Date.UTC(1899, 11, 30);
/** A date in a cell: as written in India, with a time after it, with a two-digit year, or Excel's own day number. */
export function cellDate(text: string | undefined): string | null {
  const cell = clean(text);
  if (/^\d{5}(\.\d+)?$/.test(cell)) return new Date(EXCEL_DAY_ZERO + Math.floor(Number(cell)) * 86_400_000).toISOString().slice(0, 10);
  const day = cell.replace(/[ T]\d{1,2}:\d{2}.*$/, "").replace(/\./g, "/").replace(/^(\d{1,2}[/\- ](?:\d{1,2}|[a-z]{3,9})[/\-, ]+)(\d{2})$/i, "$120$2");
  return readDate(day);
}

type Row = Omit<StatementTxn, "dedupeKey">;

/** The masked number after "Account No", in whatever cell or line it stands. */
function accountIn(lines: string[]): string | null {
  for (const line of lines) {
    const digits = /\b(?:account|a\/c|acct?)\.?\s*(?:number|no)?\.?\s*[:\-|]?\s*([xX*\d][xX*\d ]{5,24}\d)/i.exec(line)?.[1]?.replace(/\s/g, "");
    if (digits && /\d{3,4}$/.test(digits)) return maskAccountNumber(digits);
  }
  return null;
}

function finish(rows: Row[], account: string | null, warnings: string[], opening: number | null = null): BankStatement {
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) throw new FileError("No payments were found in this file.");
  const txns = assignStatementDedupeKeys(rows);
  const breaks = countBalanceChainBreaks(opening, txns);
  // One gap can be a row the bank left out; many mean the columns were misread, and wrong money is worse than none.
  if (breaks > Math.max(1, txns.length * 0.05) || breaks * 3 > txns.length - 1) throw new FileError("The balances in this file don't add up from row to row, so nothing was added. Try the bank's CSV or Excel file.");
  if (breaks > 0) warnings.push(`${breaks} row${breaks === 1 ? "" : "s"} where the balance doesn't follow from the one before`);
  return { maskedAccount: account, periodFrom: first.txnDate, periodTo: last.txnDate, openingBalanceMinor: opening ?? first.balanceMinor - first.amountMinor, closingBalanceMinor: last.balanceMinor, txns, warnings };
}

/** Oldest first, whichever way the bank lists them: the way the balances follow each other says which. */
function oldestFirst(rows: Row[]): Row[] {
  const follows = (list: Row[]) => list.filter((r, i) => i > 0 && (list[i - 1] as Row).balanceMinor + r.amountMinor === r.balanceMinor).length;
  const turned = [...rows].reverse();
  const first = rows[0]?.txnDate ?? "";
  const newestFirst = first > (rows.at(-1)?.txnDate ?? "");
  const [as, back] = [follows(rows), follows(turned)];
  return back > as || (back === as && newestFirst) ? turned : rows;
}

function statementColumns(grid: string[][]) {
  const found = findColumns<Column>(grid, COLUMNS, ["date", "narration", "balance"]);
  return found && ((found.at.debit !== undefined && found.at.credit !== undefined) || found.at.amount !== undefined) ? found : null;
}
export const isStatementGrid = (grid: string[][]) => statementColumns(grid) !== null;

/** A CSV or Excel statement. */
export function parseStatementGrid(grid: string[][]): BankStatement {
  const found = statementColumns(grid);
  if (!found)
    throw new FileError("This doesn't look like a bank statement: it needs columns for the date, the details, the amount (or debit and credit) and the balance.");
  const { at } = found;
  // A "Dr / Cr" of its own beside the balance says whether the account was overdrawn.
  const besideBalance = (at.balance as number) + 1;
  const balanceSide = COLUMNS.side.test(heading(grid[found.row]?.[besideBalance])) && !(at.amount !== undefined && at.side === besideBalance) ? besideBalance : null;
  const warnings: string[] = [];
  const rows: Row[] = [];
  let skipped = 0;
  for (const cells of grid.slice(found.row + 1)) {
    const cell = (c: Column) => (at[c] === undefined ? undefined : cells[at[c]]);
    const txnDate = cellDate(cell("date"));
    if (!txnDate) continue;
    const balance = readAmount(cell("balance"));
    const balanceMinor = balance !== null && balanceSide !== null && /^(dr|debit|d)$/.test(heading(cells[balanceSide])) ? -Math.abs(balance) : balance;
    let amountMinor: number;
    if (at.debit !== undefined && at.credit !== undefined) amountMinor = Math.abs(readAmount(cell("credit")) ?? 0) - Math.abs(readAmount(cell("debit")) ?? 0);
    else {
      const amount = readAmount(cell("amount")) ?? 0;
      const side = heading(cell("side"));
      amountMinor = /^(dr|debit|d|withdrawal)$/.test(side) ? -Math.abs(amount) : /^(cr|credit|c|deposit)$/.test(side) ? Math.abs(amount) : amount;
    }
    if (amountMinor === 0 || balanceMinor === null) {
      skipped++;
      continue;
    }
    rows.push({ txnDate, narration: clean(cell("narration")), refNo: clean(cell("ref")).replace(/^(-|0+|'|NA)$/i, "") || null, amountMinor, balanceMinor });
  }
  if (skipped > 0) warnings.push(`${skipped} row${skipped === 1 ? "" : "s"} without an amount or a balance left out`);
  const head = grid.slice(0, found.row).map((r) => r.map(clean).filter(Boolean).join(" "));
  return finish(oldestFirst(rows), accountIn(head), warnings);
}

// A date (with a value date or a serial number beside it), the details, then the amount and the balance.
const PDF_DATE = String.raw`\d{1,2}[/\-. ](?:\d{1,2}|[A-Za-z]{3})[/\-. ,]{1,2}\d{2,4}`;
const PDF_ROW = new RegExp(String.raw`^(?:\d{1,5}\s+)?(${PDF_DATE})(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?(?:\s+${PDF_DATE})?\s+(.*)$`);
const PDF_MONEY = /-?(?:₹|INR|Rs\.?)?\s?\d[\d,]*\.\d{2}(?:\s*\(?(?:Cr|Dr)\)?)?(?=\s|$)/gi;
const PDF_OPENING = /(?:opening balance|brought forward|b\/f)\D*(-?[\d,]+\.\d{2}(?:\s*(?:Cr|Dr))?)/i;

/**
 * A PDF statement's text, one line for each row on the page. PDFs lose which column an amount stood in, so whether a row
 * is money in or out comes from the balance after it. A line that doesn't follow the balance is no payment, or misread.
 */
export function parseStatementLines(lines: string[]): BankStatement {
  const text = lines.map(clean);
  const warnings: string[] = [];
  const found: { date: string; narration: string; amounts: number[]; balance: number }[] = [];
  for (const [i, line] of text.entries()) {
    const row = PDF_ROW.exec(line);
    const date = row && cellDate(row[1]);
    if (!row || !date) continue;
    const money = [...(row[2] as string).matchAll(PDF_MONEY)];
    const last = money.at(-1);
    if (!last || money.length < 2) continue;
    const words = (row[2] as string).slice(0, money[0]?.index).trim();
    const after = text[i + 1] ?? "";
    found.push({ date, narration: words || (PDF_ROW.test(after) ? "" : after), amounts: money.slice(0, -1).map((m) => Math.abs(readAmount(m[0]) ?? 0)), balance: readAmount(last[0]) ?? 0 });
  }
  const openingText = text.map((l) => PDF_OPENING.exec(l)?.[1]).find(Boolean);
  let running = openingText ? readAmount(openingText) : null;
  const newestFirst = (found[0]?.date ?? "") > (found.at(-1)?.date ?? "");
  const rows: Row[] = [];
  let skipped = 0;
  for (const r of newestFirst ? found.reverse() : found) {
    const before = running;
    const signed = before === null ? undefined : r.amounts.flatMap((a) => [a, -a]).find((a) => a !== 0 && before + a === r.balance);
    if (signed === undefined) {
      // Without an opening balance the first row only says where the balance starts.
      if (running === null) {
        running = r.balance;
        warnings.push("the first payment is left out: the file doesn't say if it went in or out");
      } else skipped++;
      continue;
    }
    rows.push({ txnDate: r.date, narration: r.narration, refNo: null, amountMinor: signed, balanceMinor: r.balance });
    running = r.balance;
  }
  if (skipped > Math.max(1, rows.length * 0.05)) throw new FileError("This PDF's rows couldn't be followed from balance to balance, so nothing was added. Use the bank's CSV or Excel file instead.");
  if (skipped > 0) warnings.push(`${skipped} line${skipped === 1 ? "" : "s"} left out: the balance didn't follow`);
  return finish(rows, accountIn(text.slice(0, Math.max(0, text.findIndex((l) => PDF_ROW.test(l))))), warnings);
}
