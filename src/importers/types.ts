export interface StatementTxn {
  txnDate: string;
  narration: string;
  refNo: string | null;
  /** Signed: + credit, - debit. */
  amountMinor: number;
  balanceMinor: number;
  dedupeKey: string;
  /** Set only where the bank's own wording says what the row is (an SBI sweep is an own transfer). */
  category?: string;
}

export interface BankStatement {
  /** "XXXX1234"; never the full number. */
  maskedAccount: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  openingBalanceMinor: number | null;
  closingBalanceMinor: number | null;
  txns: StatementTxn[];
  /** Validation notes (counts, totals, balance chain); no narrations or amounts. */
  warnings: string[];
}

export function maskAccountNumber(digits: string): string {
  return `XXXX${digits.replace(/\D/g, "").slice(-4)}`;
}

/**
 * Key for skipping rows already imported from an overlapping statement.
 * Statements cover whole days, so the nth identical (date, amount, balance) row
 * gets the same ordinal in every file that contains that day. Narration is left
 * out because banks reformat it between exports.
 */
export function assignStatementDedupeKeys(rows: Omit<StatementTxn, "dedupeKey">[]): StatementTxn[] {
  return withOrdinalKeys(rows, (row) => `${row.txnDate}|${row.amountMinor}|${row.balanceMinor}`).map(({ row, key }) => ({ ...row, dedupeKey: key }));
}

/**
 * Keys each row by its base key plus `|n` for the nth repeat, so identical rows each keep their own
 * stable key as long as every run sees the same set of rows (a whole statement day, a source's full history).
 */
export function withOrdinalKeys<T>(rows: T[], baseOf: (row: T) => string): { row: T; key: string }[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = baseOf(row);
    const ordinal = seen.get(base) ?? 0;
    seen.set(base, ordinal + 1);
    return { row, key: `${base}|${ordinal}` };
  });
}

/** Checks each row's balance against the previous one; returns how many rows break the chain. */
export function countBalanceChainBreaks(openingMinor: number | null, txns: StatementTxn[]): number {
  let breaks = 0;
  let previous = openingMinor;
  for (const txn of txns) {
    if (previous !== null && previous + txn.amountMinor !== txn.balanceMinor) breaks++;
    previous = txn.balanceMinor;
  }
  return breaks;
}
