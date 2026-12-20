import { DAYS_PER_YEAR, daysBetween, wholeMonthsBetween } from "../lib/dates";

// Balances no source reports (EPF, a home, a car, a loan), typed once and carried forward by their own yearly
// rate and monthly amount until they are typed again.

export const OWN_KINDS = {
  epf: { label: "EPF", assetClass: "retirement" },
  ppf: { label: "PPF", assetClass: "retirement" },
  nps: { label: "NPS", assetClass: "retirement" },
  property: { label: "Property", assetClass: "real_estate" },
  vehicle: { label: "Vehicle", assetClass: "vehicle" },
  unlisted: { label: "Unlisted shares or ESOPs", assetClass: "unlisted" },
  crypto: { label: "Crypto held elsewhere", assetClass: "crypto" },
  savings: { label: "Savings elsewhere", assetClass: "cash" },
  loan: { label: "Loan owed", assetClass: "debts" },
} as const;
export type OwnKind = keyof typeof OWN_KINDS;

/** After this many days a typed balance is asked about again. */
export const OWN_STALE_DAYS = 45;

export interface OwnBalance {
  personId: string;
  kind: OwnKind;
  balanceMinor: number;
  monthlyMinor: number;
  ratePct: number;
  asOf: string;
}

/** Every reading of every balance, oldest first: read with `readingsOn`. */
export const ownReadingsStatement = (db: D1Database) =>
  db.prepare(
    `SELECT b.id, b.label, b.person_id AS personId, b.kind, b.closed_on AS closedOn, r.balance_minor AS balanceMinor, r.monthly_minor AS monthlyMinor, r.rate_pct AS ratePct, r.as_of AS asOf
     FROM own_balances b JOIN own_readings r ON r.balance_id = b.id WHERE b.closed_on IS NULL OR b.closed_on > date(b.created_at) ORDER BY b.kind = 'loan', b.kind, b.label, b.id, r.as_of`,
  );

export type OwnReading = OwnBalance & { id: number; label: string; closedOn: string | null };

/**
 * The reading each balance stood on that day: the last one typed up to then, or the first one before any (adding
 * what was always there is not a gain). Nothing once it was taken off.
 */
export function readingsOn(rows: readonly OwnReading[], date: string): OwnReading[] {
  const on = new Map<number, OwnReading>();
  for (const r of rows) if ((r.closedOn === null || date < r.closedOn) && (!on.has(r.id) || r.asOf <= date)) on.set(r.id, r);
  return [...on.values()];
}

export const ownBalanceClass = (kind: OwnKind): string => OWN_KINDS[kind].assetClass;

/**
 * What a balance stands at on `date`: the typed figure grown at its yearly rate, and each whole month's amount grown
 * from the day it went in. A loan grows by its interest and falls by each EMI, never past zero, and counts as owed.
 */
export function ownBalanceMinor(b: Omit<OwnBalance, "personId">, date: string): number {
  const years = Math.max(0, daysBetween(b.asOf, date)) / DAYS_PER_YEAR;
  const growth = 1 + b.ratePct / 100;
  const months = Math.max(0, wholeMonthsBetween(b.asOf, date));
  let added = 0;
  for (let m = 1; m <= months; m++) added += b.monthlyMinor * growth ** Math.max(0, years - m / 12);
  const value = b.balanceMinor * growth ** years + (b.kind === "loan" ? -added : added);
  return Math.round(b.kind === "loan" ? -Math.max(0, value) : Math.max(0, value));
}
