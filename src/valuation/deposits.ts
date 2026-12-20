import { addMonths, DAYS_PER_YEAR, daysBetween, wholeMonthsBetween } from "../lib/dates";

export type Compounding = "monthly" | "quarterly" | "half_yearly" | "yearly" | "simple";

const PERIODS_PER_YEAR: Record<Exclude<Compounding, "simple">, number> = { monthly: 12, quarterly: 4, half_yearly: 2, yearly: 1 };

function growth(ratePct: number, compounding: Compounding, years: number): number {
  const rate = ratePct / 100;
  if (compounding === "simple") return 1 + rate * years;
  const n = PERIODS_PER_YEAR[compounding];
  return (1 + rate / n) ** (n * years);
}

export interface DepositTerms {
  kind: "FD" | "RD";
  principalMinor: number | null;
  installmentMinor: number | null;
  ratePct: number;
  compounding: Compounding;
  startDate: string;
  maturityDate: string;
  /** 1 when the interest goes to the bank account, so the deposit stays at its principal. */
  paysOut?: number;
}

/**
 * Accrued value on a date (capped at maturity). RD: one installment per month from the start date,
 * each compounding from its own month. ⚠ Banks round interest per quarter and post-office RD rules
 * differ slightly; treat this as an estimate until a passbook value is entered.
 */
export function depositValueMinor(terms: DepositTerms, asOf: string): number {
  const end = asOf < terms.maturityDate ? asOf : terms.maturityDate;
  const elapsedDays = Math.max(0, daysBetween(terms.startDate, end));
  if (terms.kind === "FD") {
    if (terms.paysOut) return terms.principalMinor ?? 0;
    return Math.round((terms.principalMinor ?? 0) * growth(terms.ratePct, terms.compounding, elapsedDays / DAYS_PER_YEAR));
  }
  // Installments fall on the start date's day each calendar month (clamped in short months).
  const installment = terms.installmentMinor ?? 0;
  const paidInstallments = wholeMonthsBetween(terms.startDate, end) + 1;
  const termInstallments = Math.max(1, wholeMonthsBetween(terms.startDate, terms.maturityDate));
  let value = 0;
  for (let month = 0; month < Math.min(paidInstallments, termInstallments); month++) {
    const years = Math.max(0, daysBetween(addMonths(terms.startDate, month), end) / DAYS_PER_YEAR);
    value += installment * growth(terms.ratePct, terms.compounding, years);
  }
  return Math.round(value);
}

/** What was paid in by a date: an FD's principal, an RD's instalments so far. */
function paidInMinor(terms: DepositTerms, asOf: string): number {
  if (terms.kind === "FD") return terms.principalMinor ?? 0;
  const end = asOf < terms.maturityDate ? asOf : terms.maturityDate;
  const term = Math.max(1, wholeMonthsBetween(terms.startDate, terms.maturityDate));
  return (terms.installmentMinor ?? 0) * Math.min(term, wholeMonthsBetween(terms.startDate, end) + 1);
}

/** Interest that builds up inside the deposit between two dates (none when it is paid out: that reaches the bank account). */
export function interestBetweenMinor(terms: DepositTerms, from: string, to: string): number {
  if (terms.paysOut) return 0;
  const start = terms.startDate > from ? terms.startDate : from;
  const end = terms.maturityDate < to ? terms.maturityDate : to;
  if (end <= start) return 0;
  const interest = (day: string) => depositValueMinor(terms, day) - paidInMinor(terms, day);
  return Math.max(0, interest(end) - interest(start));
}
