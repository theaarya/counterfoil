import { daysBetween } from "../lib/dates";
import { REMITTANCE_HINT } from "../valuation/funded";

// Own-account transfers: both legs get one transfer_group and stay out of spend and income.

export interface BankLeg {
  id: number;
  accountId: string;
  txnDate: string;
  /** Signed: + credit, - debit (INR paise). */
  amountMinor: number;
  narration: string;
  /** The row's tag, if any. */
  category?: string | null;
}

export interface BrokerDeposit {
  id: number;
  accountId: string;
  tradeDate: string;
  /** Positive, in the broker account's currency minor units. */
  amountMinor: number;
  currency: string;
}

export interface TransferMatches {
  pairs: { debitId: number; creditId: number }[];
  /** Debits with more than one equally good counterpart; left unmatched for a person to decide. */
  ambiguousDebitIds: number[];
}

// A bank-to-bank move names its rail in the narration on at least one side (IMPS, say), or the source
// marks one side a self transfer. UPI alone is not enough: everyday UPI payments of the same amount on two
// family accounts would pair up and vanish from spend and income.
const BANK_TRANSFER_HINT = /\b(IMPS|NEFT|RTGS|TRANSFER|TRF|FT)\b/i;
const SELF_TRANSFER = "self transfer";
const categoryOf = (leg: BankLeg) => (leg.category ?? "").trim().toLowerCase();
// A leg with a tag of its own (rent, earnings, salary) is that, whatever lands on another account.
const pairable = (leg: BankLeg) => ["", "transfer", SELF_TRANSFER].includes(categoryOf(leg));
const hinted = (leg: BankLeg) => BANK_TRANSFER_HINT.test(leg.narration) || categoryOf(leg) === SELF_TRANSFER;
// ⚠ ICICI Money2World narration format not checked against a real row.

const DEFAULT_BANK_WINDOW_DAYS = 3;
const DEFAULT_REMIT_WINDOW_DAYS = 7;
// Remittance FX spread plus bank and broker fees; a wider gap is a different payment.
const DEFAULT_REMIT_TOLERANCE = 0.03;
/** Widest gap either matcher accepts between two legs; callers widen their date range by this much. */
export const TRANSFER_MATCH_WINDOW_DAYS = Math.max(DEFAULT_BANK_WINDOW_DAYS, DEFAULT_REMIT_WINDOW_DAYS);

export function matchBankTransfers(legs: BankLeg[], windowDays = DEFAULT_BANK_WINDOW_DAYS): TransferMatches {
  const debits = legs.filter((l) => l.amountMinor < 0 && pairable(l)).sort((a, b) => a.txnDate.localeCompare(b.txnDate) || a.id - b.id);
  // Credits by amount, so each debit only looks at same-amount credits: O(n) overall instead of debits × credits.
  const creditsByAmount = new Map<number, BankLeg[]>();
  for (const leg of legs) {
    if (leg.amountMinor <= 0 || !pairable(leg)) continue;
    const list = creditsByAmount.get(leg.amountMinor);
    if (list) list.push(leg);
    else creditsByAmount.set(leg.amountMinor, [leg]);
  }
  const used = new Set<number>();
  const result: TransferMatches = { pairs: [], ambiguousDebitIds: [] };

  for (const debit of debits) {
    const debitHinted = hinted(debit);
    const candidates = (creditsByAmount.get(-debit.amountMinor) ?? [])
      .filter((credit) => !used.has(credit.id) && credit.accountId !== debit.accountId && (debitHinted || hinted(credit)))
      .map((credit) => ({ credit, gap: daysBetween(debit.txnDate, credit.txnDate) }))
      .filter(({ gap }) => gap >= 0 && gap <= windowDays)
      .sort((a, b) => a.gap - b.gap);
    const [best, next] = candidates;
    if (!best) continue;
    if (next && next.gap === best.gap) {
      result.ambiguousDebitIds.push(debit.id);
      continue;
    }
    used.add(best.credit.id);
    result.pairs.push({ debitId: debit.id, creditId: best.credit.id });
  }
  return result;
}

export function matchRemittances(
  bankDebits: BankLeg[],
  deposits: BrokerDeposit[],
  inrPerUnit: (currency: string, date: string) => number | undefined,
  windowDays = DEFAULT_REMIT_WINDOW_DAYS,
  tolerance = DEFAULT_REMIT_TOLERANCE,
): { pairs: { debitId: number; depositId: number }[] } {
  const used = new Set<number>();
  const pairs: { debitId: number; depositId: number }[] = [];
  const debits = bankDebits
    .filter((d) => d.amountMinor < 0 && REMITTANCE_HINT.test(d.narration))
    .sort((a, b) => a.txnDate.localeCompare(b.txnDate) || a.id - b.id);
  for (const debit of debits) {
    const sent = -debit.amountMinor;
    const best = deposits
      .filter((dep) => !used.has(dep.id))
      .map((dep) => {
        const gap = daysBetween(debit.txnDate, dep.tradeDate);
        const rate = inrPerUnit(dep.currency, dep.tradeDate);
        const received = rate === undefined ? undefined : dep.amountMinor * rate;
        return { dep, gap, diff: received === undefined ? Infinity : Math.abs(received - sent) / sent };
      })
      .filter((c) => c.gap >= 0 && c.gap <= windowDays && c.diff <= tolerance)
      .sort((a, b) => a.diff - b.diff || a.gap - b.gap)[0];
    if (!best) continue;
    used.add(best.dep.id);
    pairs.push({ debitId: debit.id, depositId: best.dep.id });
  }
  return { pairs };
}
