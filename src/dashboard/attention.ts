import { BROKER_IDS, SOURCES } from "../sources/connection";
import type { AssetsView } from "../db/queries";
import type { TaxPosition } from "../db/tax";
import { incomeTotal, slabsFor } from "../analysis/tax";
import { daysBetween } from "../lib/dates";
import { depositValueMinor, type Compounding } from "../valuation/deposits";
import type { Level } from "./charts";
import { inr } from "./format";

// What falls due, for Home's list and the Coming up page, and the names sources go by. Pure functions over data the routes already read.

/** Dues this close are marked. */
export const DUE_SOON_DAYS = 30;
/** A statement account with no row this recent counts as stale (statements are imported monthly). */
export const STATEMENT_STALE_DAYS = 35;
/** The valuation runs nightly; older than this means the collector missed a night. */
export const STALE_VALUATION_DAYS = 1;

const SOURCE_LABELS: Record<string, string> = {
  indmoney: "INDmoney",
  ...Object.fromEntries(BROKER_IDS.map((id) => [id, `${SOURCES[id].label} holdings`])),
  nse_symbols: "Share symbols (NSE)",
  balances: "Bank balances against payments",
  amfi: "MF scheme list (AMFI)",
  mfapi: "MF NAVs",
  yahoo: "Stock prices",
  coingecko: "Crypto prices",
  frankfurter: "USD/INR rate",
  gold: "Gold rate",
  valuation: "Valuation",
  history: "History (days rewritten)",
  past_prices: "Past prices and rates",
  indmoney_market: "INDmoney market data",
  nse: "NSE indices",
  tickertape: "Market mood",
  nsdl: "Foreign investor flows",
  signals: "Signals",
  fund_stats: "Fund scorecard",
  news: "News",
  sebi: "Mutual fund flows",
  rbi: "RBI rates",
  us_mood: "US mood",
  alerts: "Unusual moves",
  ai: "Counterfoil's read (AI)",
  nsi: "Small savings rates",
  fund_holdings: "Fund holdings",
  dividends: "Dividends",
  period_returns: "Returns against the index",
  news_sort: "News sorting",
  decisions: "Decision prices",
};
export const sourceLabel = (source: string) => SOURCE_LABELS[source] ?? source;

export interface Due {
  id: string;
  date: string;
  days: number;
  kind: "deposit" | "policy" | "iou" | "tax";
  title: string;
  short: string;
  detail: string;
  amount: string | null;
  /** Whose due it is: the deposit's or IOU's person, a policy's insured (empty: counts for everyone). */
  personIds: string[];
}

type Names = (personId: string) => string;

const money = (minor: number, currency: string) =>
  currency === "INR" ? inr(minor) : (minor / 100).toLocaleString("en-IN", { style: "currency", currency, maximumFractionDigits: 0 });

/** FD/RD maturities, policy renewals and IOU due dates up to `horizon` days ahead (overdue included), soonest first. */
export function upcomingDues(assets: AssetsView, name: Names, today: string, horizon: number): Due[] {
  const dues: Due[] = [];
  for (const d of assets.deposits) {
    if (d.status !== "active") continue;
    const matured = depositValueMinor({ ...d, kind: d.kind as "FD" | "RD", compounding: d.compounding as Compounding }, d.maturityDate);
    dues.push({
      id: `dep-${d.id}`,
      date: d.maturityDate,
      days: daysBetween(today, d.maturityDate),
      kind: "deposit",
      title: `${d.kind} ${d.autoRenews ? "renews itself" : "matures"}`,
      short: d.kind,
      detail: [d.institution, d.maskedNumber, name(d.personId)].filter(Boolean).join(" · "),
      amount: inr(matured),
      personIds: [d.personId],
    });
  }
  for (const p of assets.policies) {
    if (!p.renewalDate) continue;
    const insuredIds = (p.insured ?? "").split(",").filter(Boolean);
    const insured = insuredIds.map(name);
    dues.push({
      id: `pol-${p.id}`,
      date: p.renewalDate,
      days: daysBetween(today, p.renewalDate),
      kind: "policy",
      title: `${p.kind === "other" ? "Insurance" : p.kind.charAt(0).toUpperCase() + p.kind.slice(1)} premium`,
      short: "Premium",
      detail: [p.insurer, insured.length > 1 ? "Family" : insured[0]].filter(Boolean).join(" · "),
      amount: p.premiumMinor === null ? null : inr(p.premiumMinor),
      personIds: insuredIds,
    });
  }
  for (const l of assets.ious) {
    if (l.status !== "open" || !l.dueDate) continue;
    dues.push({
      id: `iou-${l.id}`,
      date: l.dueDate,
      days: daysBetween(today, l.dueDate),
      kind: "iou",
      title: l.direction === "lent" ? `${l.counterparty} repays` : `Repay ${l.counterparty}`,
      short: "IOU",
      detail: `${l.direction === "lent" ? "Lent by" : "Borrowed by"} ${name(l.personId)}`,
      amount: money(l.outstandingMinor, l.currency),
      personIds: [l.personId],
    });
  }
  return dues.filter((d) => d.days <= horizon).sort((a, b) => a.date.localeCompare(b.date));
}

/** Return due dates (month and day). ⚠ As they were in 2026 (31 July; 31 August with business or professional income and no
 * audit); for the year 2026-27 the department says only "July 2027" so far. */
const FILING_DAY = { others: "07-31", business: "08-31" } as const;

/** Advance tax still to pay and each person's return, from the year's tax estimate. */
export function taxDues(position: TaxPosition | null, today: string, horizon: number): Due[] {
  const dues: Due[] = [];
  for (const p of position?.people ?? []) {
    const due = (id: string, date: string, title: string, short: string, detail: string, amount: string | null) =>
      dues.push({ id: `${id}-${p.id}`, date, days: daysBetween(today, date), kind: "tax", title, short, detail, amount, personIds: [p.id] });
    const next = p.advance.next;
    if (next && next.byThen > 0) due("adv", next.date, "Advance tax", "Tax", `${p.name} · estimate, pay by this day`, inr(Math.round(next.byThen * 100)));
    // A return is due from anyone over the basic exemption, anyone who paid tax and may get some back, and anyone holding something abroad.
    const exempt = slabsFor(p)[0]?.[0] ?? 0;
    if (p.minor || (incomeTotal(p.income) <= exempt && p.paid.tds + p.paid.advance <= 0 && !p.abroad)) continue;
    const day = p.basis === "presumptive_professional" || p.gross.businessDigital + p.gross.businessOther > 0 ? FILING_DAY.business : FILING_DAY.others;
    const thisYear = `${today.slice(0, 4)}-${day}`;
    const date = thisYear >= today ? thisYear : `${Number(today.slice(0, 4)) + 1}-${day}`;
    due("itr", date, "File the tax return", "Return", `${p.name} · last year's date, may change`, null);
  }
  return dues.filter((d) => d.days <= horizon);
}

/** Two lists of dues as one, soonest first. */
export const mergeDues = (...lists: Due[][]): Due[] => lists.flat().sort((a, b) => a.date.localeCompare(b.date));

/** One person's dues (everyone's when no person is chosen); a policy that names no one counts for everyone. */
export const duesFor = (dues: Due[], personId: string | null): Due[] =>
  personId === null ? dues : dues.filter((d) => d.personIds.length === 0 || d.personIds.includes(personId));

export const dueLevel = (days: number): Level => (days < 0 ? "crit" : days <= DUE_SOON_DAYS ? "warn" : "ok");
