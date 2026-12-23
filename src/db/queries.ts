import { addDays, addMonths } from "../lib/dates";
import { TOTAL_KEY } from "../valuation/aggregate";
import { backRolledBalances, balanceOn, statementBalances } from "../valuation/history";
import { istDate } from "../lib/dates";
import { ownReadingsStatement, readingsOn, type OwnReading } from "../valuation/own";

// Read-only queries over precomputed tables, shared by the dashboard and the MCP server.
// Request handlers only call these: no valuation maths happens per request.

export interface Breakdown {
  key: string;
  label: string;
  valueInrPaise: number;
}

export interface NetWorthSnapshot {
  asOf: string;
  /** The selected person's, when one is selected; else the family's. */
  totalInrPaise: number;
  byPerson: Breakdown[];
  byAssetClass: Breakdown[];
  byPlatform: Breakdown[];
  /** Every person's asset classes and platforms, whatever is selected (the Family page). */
  personAssetClasses: (Breakdown & { personId: string })[];
  personPlatforms: (Breakdown & { personId: string })[];
}

export const ASSET_CLASS_LABELS: Record<string, string> = {
  equity: "Equity",
  debt: "Debt",
  hybrid: "Hybrid",
  gold: "Gold",
  crypto: "Crypto",
  cash: "Cash & bank",
  deposits: "FDs & RDs",
  loans: "Loans & IOUs",
  retirement: "Retirement (PPF, EPF, NPS)",
  real_estate: "Property",
  vehicle: "Vehicles",
  unlisted: "Unlisted shares",
  debts: "Cards & loans owed",
  other: "Other",
};

/**
 * How people are labelled. "roles" (Parent 1, Parent 2) is the default and the only one the MCP uses, since its
 * answers go into an LLM prompt; the dashboard asks for "names", which falls back to the role.
 */
export type PersonLabels = "roles" | "names";
export const personLabelSql = (labels: PersonLabels, alias = "") => (labels === "names" ? `COALESCE(${alias}first_name, ${alias}display_name)` : `${alias}display_name`);

export const latestValuationStatement = (db: D1Database) => db.prepare("SELECT MAX(as_of) AS d FROM net_worth_daily");
export async function latestValuationDate(db: D1Database): Promise<string | null> {
  return latestValuationStatement(db).first<string | null>("d");
}

export async function netWorthSnapshot(db: D1Database, asOf: string, labels: PersonLabels = "roles", personId?: string): Promise<NetWorthSnapshot> {
  const [rows, people] = await Promise.all([
    db.prepare("SELECT dimension, dim_key AS key, value_inr_paise AS value FROM net_worth_daily WHERE as_of = ? ORDER BY value DESC").bind(asOf).all<{ dimension: string; key: string; value: number }>(),
    db.prepare(`SELECT id, ${personLabelSql(labels)} AS name FROM people`).all<{ id: string; name: string }>(),
  ]);
  const personName = new Map(people.results.map((p) => [p.id, p.name]));
  const classLabel = (k: string) => ASSET_CLASS_LABELS[k] ?? k;
  const pick = (dimension: string, label: (key: string) => string) =>
    rows.results.filter((r) => r.dimension === dimension).map((r) => ({ key: r.key, label: label(r.key), valueInrPaise: r.value }));
  // Per-person rows are keyed `<person>:<key>`; a person id never holds a colon.
  const perPerson = (dimension: string, label: (key: string) => string) =>
    rows.results
      .filter((r) => r.dimension === dimension)
      .map((r) => {
        const cut = r.key.indexOf(":");
        const key = r.key.slice(cut + 1);
        return { personId: r.key.slice(0, cut), key, label: label(key), valueInrPaise: r.value };
      });
  const personAssetClasses = perPerson("person_asset_class", classLabel);
  const personPlatforms = perPerson("person_platform", (k) => k);
  const mine = <T extends { personId: string }>(list: T[]) => list.filter((r) => r.personId === personId);
  return {
    asOf,
    totalInrPaise: personId ? (rows.results.find((r) => r.dimension === "person" && r.key === personId)?.value ?? 0) : (rows.results.find((r) => r.dimension === "total")?.value ?? 0),
    byPerson: pick("person", (k) => personName.get(k) ?? k),
    byAssetClass: personId ? mine(personAssetClasses) : pick("asset_class", classLabel),
    byPlatform: personId ? mine(personPlatforms) : pick("platform", (k) => k),
    personAssetClasses,
    personPlatforms,
  };
}

/** Daily totals, oldest first: the latest `limit` days, from `since` on when given; one person's when given. */
export async function netWorthHistory(db: D1Database, limit = 180, since?: string, personId?: string): Promise<{ asOf: string; valueInrPaise: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT as_of AS asOf, value_inr_paise AS valueInrPaise FROM net_worth_daily
       WHERE dimension = ? AND dim_key = ? AND as_of >= ? ORDER BY as_of DESC LIMIT ?`,
    )
    .bind(personId ? "person" : "total", personId ?? TOTAL_KEY, since ?? "", limit)
    .all<{ asOf: string; valueInrPaise: number }>();
  return results.reverse();
}

export interface HoldingRow {
  accountId: string;
  accountLabel: string;
  platform: string;
  instrumentId: number;
  symbol: string;
  name: string | null;
  kind: string;
  assetClass: string;
  sebiCategory: string | null;
  quantity: number;
  price: number;
  priceDate: string;
  /** What the price is in: INDmoney gives US shares in rupees. */
  currency: string;
  /** What the holding is listed in, which is what makes it a US one. */
  listedIn: string;
  /** Owner share applied when filtered by person. */
  valueInrPaise: number;
  costInrPaise: number;
}

export interface HoldingFilter {
  personId?: string;
  assetClass?: string;
  platform?: string;
  instrumentId?: number;
}

export async function holdingsOn(db: D1Database, asOf: string, filter: HoldingFilter = {}): Promise<HoldingRow[]> {
  const share = filter.personId ? "COALESCE((SELECT share FROM account_owners o WHERE o.account_id = h.account_id AND o.person_id = ?), 0)" : "1";
  const { results } = await db
    .prepare(
      `SELECT h.account_id AS accountId, a.label AS accountLabel, a.platform, h.instrument_id AS instrumentId, i.symbol, i.name, i.kind,
              i.asset_class AS assetClass, i.sebi_category AS sebiCategory, h.quantity * ${share} AS quantity, h.price, h.price_date AS priceDate, h.currency, i.currency AS listedIn,
              CAST(ROUND(h.value_inr_paise * ${share}) AS INTEGER) AS valueInrPaise, CAST(ROUND(h.cost_inr_paise * ${share}) AS INTEGER) AS costInrPaise
       FROM holdings_daily h JOIN accounts a ON a.id = h.account_id JOIN instruments i ON i.id = h.instrument_id
       WHERE h.as_of = ? AND (? IS NULL OR i.asset_class = ?) AND (? IS NULL OR a.platform = ?) AND (? IS NULL OR h.instrument_id = ?)
       ORDER BY valueInrPaise DESC`,
    )
    .bind(
      ...(filter.personId ? [filter.personId, filter.personId, filter.personId] : []),
      asOf,
      filter.assetClass ?? null,
      filter.assetClass ?? null,
      filter.platform ?? null,
      filter.platform ?? null,
      filter.instrumentId ?? null,
      filter.instrumentId ?? null,
    )
    .all<HoldingRow>();
  return results.filter((r) => r.valueInrPaise !== 0 || !filter.personId);
}

export interface ReturnRow {
  scope: string;
  key: string;
  label: string;
  /** Cost of what is held now. */
  investedInrPaise: number;
  valueInrPaise: number;
  /** Gain already booked on sales. */
  realisedInrPaise: number;
  xirr: number | null;
  firstFlowDate: string | null;
}

/** Asset classes and platforms that hold investments on `asOf`: their breakdown rows lead to the Investments page. */
export async function investmentKeys(db: D1Database, asOf: string): Promise<{ classes: string[]; platforms: string[] }> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT i.asset_class AS assetClass, a.platform FROM holdings_daily h
       JOIN accounts a ON a.id = h.account_id JOIN instruments i ON i.id = h.instrument_id WHERE h.as_of = ?`,
    )
    .bind(asOf)
    .all<{ assetClass: string; platform: string }>();
  return { classes: [...new Set(results.map((r) => r.assetClass))], platforms: [...new Set(results.map((r) => r.platform))] };
}

export interface InstrumentInfo {
  id: number;
  symbol: string;
  name: string | null;
  kind: string;
  assetClass: string;
  currency: string;
  isin: string | null;
}

export interface TradeRow {
  id: number;
  source: string;
  /** 1 when typed or pasted in here: it can be taken off again. */
  typed: number;
  date: string;
  kind: string;
  quantity: number;
  price: number | null;
  amountMinor: number;
  currency: string;
  accountLabel: string;
  platform: string;
}

/** Every buy and sale in a person's accounts (all of them for the family), newest first, with what was traded. */
export async function listTrades(db: D1Database, personId: string | null, limit = 500): Promise<(TradeRow & { instrumentId: number; name: string })[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.source, t.source = 'typed' AS typed, t.trade_date AS date, t.kind, t.quantity, t.price, t.amount_minor AS amountMinor, t.currency, a.label AS accountLabel, a.platform,
              t.instrument_id AS instrumentId, COALESCE(i.name, i.symbol) AS name
       FROM inv_txns t JOIN accounts a ON a.id = t.account_id JOIN instruments i ON i.id = t.instrument_id
       WHERE t.kind IN ('buy', 'sell') AND (?1 IS NULL OR a.id IN (SELECT account_id FROM account_owners WHERE person_id = ?1))
       ORDER BY t.trade_date DESC, t.id DESC LIMIT ?2`,
    )
    .bind(personId, limit)
    .all<TradeRow & { instrumentId: number; name: string }>();
  return results;
}

export interface LotRow {
  acquiredOn: string;
  quantity: number;
  costPerUnit: number;
  currency: string;
  accountLabel: string;
}

export interface HoldingDetail {
  instrument: InstrumentInfo;
  trades: TradeRow[];
  lots: LotRow[];
  /** Holdings a platform reports as units and cost only (INDmoney US stocks), with a buy date when one is known. */
  reportedOnly: { quantity: number; costMinor: number | null; currency: string; accountLabel: string; acquiredOn: string | null }[];
  /** Whether anyone in the family holds or has traded it; false for a price series such as the derived gold gram. */
  held: boolean;
}

/** One holding: every trade and open lot, in the accounts of `personId` when given. Units are whole, not owner shares. */
export async function holdingDetail(
  db: D1Database,
  instrumentId: number,
  personId?: string,
): Promise<HoldingDetail | null> {
  const mine = "(? IS NULL OR a.id IN (SELECT account_id FROM account_owners WHERE person_id = ?))";
  const [instrument, trades, lots, fixed, held] = await db.batch<unknown>([
    db.prepare("SELECT id, symbol, name, kind, asset_class AS assetClass, currency, isin FROM instruments WHERE id = ?").bind(instrumentId),
    db
      .prepare(
        `SELECT t.id, t.source, t.source = 'typed' AS typed, t.trade_date AS date, t.kind, t.quantity, t.price, t.amount_minor AS amountMinor, t.currency, a.label AS accountLabel, a.platform
         FROM inv_txns t JOIN accounts a ON a.id = t.account_id
         WHERE t.instrument_id = ? AND t.kind IN ('buy', 'sell', 'bonus', 'split', 'dividend') AND ${mine}
         ORDER BY t.trade_date DESC, t.id DESC`,
      )
      .bind(instrumentId, personId ?? null, personId ?? null),
    db
      .prepare(
        `SELECT l.acquired_on AS acquiredOn, l.quantity_open AS quantity, l.cost_per_unit AS costPerUnit, l.currency, a.label AS accountLabel
         FROM lots l JOIN accounts a ON a.id = l.account_id
         WHERE l.instrument_id = ? AND l.quantity_open > 0 AND ${mine} ORDER BY l.acquired_on`,
      )
      .bind(instrumentId, personId ?? null, personId ?? null),
    db
      .prepare(
        `SELECT m.quantity, m.cost_minor AS costMinor, m.currency, a.label AS accountLabel, m.acquired_on AS acquiredOn
         FROM manual_assets m JOIN accounts a ON a.id = m.account_id
         WHERE m.kind = 'fixed_holding' AND m.status = 'active' AND m.instrument_id = ? AND (? IS NULL OR m.person_id = ?)`,
      )
      .bind(instrumentId, personId ?? null, personId ?? null),
    // The whole family, whoever is chosen: one person's view of a family holding still has a page.
    db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM inv_txns WHERE instrument_id = ?)
             OR EXISTS (SELECT 1 FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active' AND instrument_id = ?)
             OR EXISTS (SELECT 1 FROM holdings_daily WHERE as_of = (SELECT MAX(as_of) FROM holdings_daily) AND instrument_id = ?) AS held`,
      )
      .bind(instrumentId, instrumentId, instrumentId),
  ]);
  const info = (instrument?.results[0] as InstrumentInfo | undefined) ?? null;
  if (!info) return null;
  return {
    instrument: info,
    trades: (trades?.results ?? []) as TradeRow[],
    lots: (lots?.results ?? []) as LotRow[],
    reportedOnly: (fixed?.results ?? []) as HoldingDetail["reportedOnly"],
    held: (held?.results[0] as { held: number } | undefined)?.held === 1,
  };
}

/** Returns for one scope (or all); per-person scopes are keyed `<person>:<key>` and labelled by the part after the colon. */
export async function returnsOn(db: D1Database, asOf: string, scope?: string, labels: PersonLabels = "roles"): Promise<ReturnRow[]> {
  const { results } = await db
    .prepare(
      `SELECT r.scope, r.scope_key AS key, r.invested_inr_paise AS investedInrPaise, r.value_inr_paise AS valueInrPaise,
              r.realised_inr_paise AS realisedInrPaise, r.xirr,
              CASE
                WHEN r.scope IN ('instrument', 'person_instrument') THEN COALESCE(i.name, i.symbol)
                WHEN r.scope = 'account' THEN a.label
                WHEN r.scope = 'person' THEN ${personLabelSql(labels, "p.")}
                ELSE NULL END AS label,
              r.first_flow_date AS firstFlowDate
       FROM returns r
       LEFT JOIN instruments i ON i.id = CAST(CASE r.scope WHEN 'instrument' THEN r.scope_key WHEN 'person_instrument' THEN substr(r.scope_key, instr(r.scope_key, ':') + 1) END AS INTEGER)
       LEFT JOIN accounts a ON r.scope = 'account' AND a.id = r.scope_key
       LEFT JOIN people p ON r.scope = 'person' AND p.id = r.scope_key
       WHERE r.as_of = ? AND (? IS NULL OR r.scope = ?)
       ORDER BY r.scope, r.value_inr_paise DESC`,
    )
    .bind(asOf, scope ?? null, scope ?? null)
    .all<Omit<ReturnRow, "label"> & { label: string | null }>();
  return results.map((r) => {
    const part = r.scope.startsWith("person_") ? r.key.slice(r.key.indexOf(":") + 1) : r.key;
    const classLabel = r.scope === "asset_class" || r.scope === "person_asset_class" ? ASSET_CLASS_LABELS[part] : undefined;
    return { ...r, label: classLabel ?? r.label ?? part };
  });
}

// What a bank row is for the family's money. Own-account moves are neither in nor out;
// money coming back (refunds, redemptions, loans taken) is not earned; investing is saving, not spending.
// Category names are the tags in src/db/tags.ts; 'transfer' is for legs the app paired.
const TRANSFER_CATEGORIES = ["transfer", "Self Transfer"];
const NOT_EARNED_CATEGORIES = ["Refund", "Return", "Redemption", "Borrowed"];
const INVESTED_CATEGORIES = ["Investment", "Savings"];
// Money going out that is a loan, not a spend: lending it, or paying back what was borrowed (an outgoing
// "Return").
const LOAN_OUT_CATEGORIES = ["Lent", "Return"];
/** Every tag that says money was lent, borrowed or paid back. */
export const LOAN_CATEGORIES = ["Lent", "Borrowed", "Return"];
/**
 * Rows whose payee is read off the bank text, not the source's name: there is none, or the text may say interest or a charge,
 * which wins (payee() in dashboard/payee.ts decides; this only has to catch every row it could).
 */
export const TEXT_NAMES_SQL = "(t.merchant IS NULL OR t.narration LIKE '%INT%' OR t.narration LIKE '%CHARGE%' OR t.narration LIKE '%FEE%' OR t.narration LIKE '%GST%')";
/** Money back from investments, however it is tagged: set against what was invested, so selling one to buy another is not new money. */
export const INVESTMENT_BACK = [...INVESTED_CATEGORIES, "Redemption"];
export type Flow = "transfer" | "returned" | "earned" | "spent" | "invested";
/** Constant category names as a SQL list; never user input. */
export const sqlList = (names: readonly string[]) => names.map((n) => `'${n}'`).join(", ");
// Category names match whatever their case and spacing: imported rows may not be
// capitalised. Money coming in under an investing category is an investment paid back (a redemption, a sale), not earned.
const FLOW_SQL = `CASE
  WHEN t.transfer_group IS NOT NULL OR t.excluded_from_cash_flow = 1 OR COALESCE(TRIM(t.category), '') COLLATE NOCASE IN (${sqlList(TRANSFER_CATEGORIES)}) THEN 'transfer'
  WHEN t.amount_minor > 0 THEN CASE WHEN TRIM(t.category) COLLATE NOCASE IN (${sqlList([...NOT_EARNED_CATEGORIES, ...INVESTED_CATEGORIES])}) THEN 'returned' ELSE 'earned' END
  WHEN TRIM(t.category) COLLATE NOCASE IN (${sqlList(LOAN_OUT_CATEGORIES)}) THEN 'returned'
  WHEN TRIM(t.category) COLLATE NOCASE IN (${sqlList(INVESTED_CATEGORIES)}) THEN 'invested' ELSE 'spent' END`;
// In one person's view (the person id bound at `p`), a leg paired with an account that isn't theirs is money given
// to or received from family: out and in for them, while the family's own view still nets the pair out.
const familyLegSql = (p: string) =>
  `(${p} IS NOT NULL AND t.transfer_group IS NOT NULL AND EXISTS (SELECT 1 FROM bank_txns x WHERE x.transfer_group = t.transfer_group AND x.id <> t.id
     AND x.account_id NOT IN (SELECT account_id FROM account_owners WHERE person_id = ${p})))`;
export const flowSql = (p: string) => `CASE WHEN ${familyLegSql(p)} THEN CASE WHEN t.amount_minor > 0 THEN 'earned' ELSE 'spent' END ELSE ${FLOW_SQL} END`;
const categorySql = (p: string) =>
  `CASE WHEN ${familyLegSql(p)} THEN CASE WHEN t.amount_minor > 0 THEN 'From family' ELSE 'To family' END ELSE COALESCE(TRIM(t.category), 'uncategorised') END`;
/** The month a row counts in: the one it was moved to, else its own. */
const FLOW_MONTH_SQL = "COALESCE(t.flow_month, substr(t.txn_date, 1, 7))";

export interface TxnFilter {
  accountId?: string;
  personId?: string;
  from?: string;
  to?: string;
  /** As the monthly totals name it: "uncategorised", and "To family" or "From family" in one person's view. */
  category?: string;
  /** YYYY-MM, as the monthly totals count it. */
  month?: string;
  direction?: "debit" | "credit";
  /** Only rows of this kind; overrides includeTransfers. */
  flow?: Flow;
  minAmountInrPaise?: number;
  maxAmountInrPaise?: number;
  search?: string;
  /** Rows that may be this payee's, for payee() to tell apart; `byKind` when the name is how it was paid ("Cash withdrawal"). */
  payee?: { name: string; byKind: boolean };
  includeTransfers?: boolean;
  limit?: number;
}

export interface TxnRow {
  id: number;
  txnDate: string;
  accountId: string;
  accountLabel: string;
  platform: string;
  amountMinor: number;
  currency: string;
  narration: string | null;
  /** The source's payee name and the user's note; dashboard only, never sent to the MCP. */
  merchant: string | null;
  note: string | null;
  category: string | null;
  transferGroup: string | null;
  flow: Flow;
  /** What the monthly totals count of it, always positive: after linked refunds, at the chosen person's share. */
  countedMinor: number;
  /** The category the monthly totals file it under. */
  countedAs: string;
}

const DEFAULT_TXN_LIMIT = 100;
const MAX_TXN_LIMIT = 500;
/** One payee's rows come with others that are told apart after reading, so more are read. */
const MAX_PAYEE_ROWS = 2000;

export async function listTransactions(db: D1Database, f: TxnFilter = {}): Promise<TxnRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (clause: string, ...values: unknown[]) => {
    where.push(clause);
    params.push(...values);
  };
  if (f.accountId) add("t.account_id = ?", f.accountId);
  // The SELECT's flow comes first in the statement, so its person id is the first bound value.
  const person = f.personId ?? null;
  if (f.personId) add("t.account_id IN (SELECT account_id FROM account_owners WHERE person_id = ?)", f.personId);
  if (f.from) add("t.txn_date >= ?", f.from);
  if (f.to) add("t.txn_date <= ?", f.to);
  if (f.category) add(`${categorySql("?")} = ?`, person, person, f.category);
  if (f.month) add(`${FLOW_MONTH_SQL} = ?`, f.month);
  if (f.direction) add(f.direction === "debit" ? "t.amount_minor < 0" : "t.amount_minor > 0");
  if (f.minAmountInrPaise !== undefined) add("ABS(t.amount_minor) >= ?", f.minAmountInrPaise);
  if (f.maxAmountInrPaise !== undefined) add("ABS(t.amount_minor) <= ?", f.maxAmountInrPaise);
  if (f.search) add("t.narration LIKE ? ESCAPE '\\'", `%${f.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  if (f.payee) {
    // The source's name as kept, spaces tidied; else the name's first word has to be in the bank text.
    const named = "REPLACE(REPLACE(t.merchant, '  ', ' '), '  ', ' ') = ? COLLATE NOCASE";
    if (f.payee.byKind) add(`(${named} OR ${TEXT_NAMES_SQL})`, f.payee.name);
    else add(`(${named} OR (t.merchant IS NULL AND instr(lower(t.narration), lower(?)) > 0))`, f.payee.name, f.payee.name.split(" ")[0]);
  }
  if (f.flow) add(`${flowSql("?")} = ?`, person, person, f.flow);
  else if (!f.includeTransfers) add(`${flowSql("?")} <> 'transfer'`, person, person);
  const limit = f.payee ? MAX_PAYEE_ROWS : Math.min(f.limit ?? DEFAULT_TXN_LIMIT, MAX_TXN_LIMIT);
  const { results } = await db
    .prepare(
      `SELECT t.id, t.txn_date AS txnDate, t.account_id AS accountId, a.label AS accountLabel, a.platform, t.amount_minor AS amountMinor, a.currency,
              t.narration, t.merchant, t.note, t.category, t.transfer_group AS transferGroup, ${flowSql("?")} AS flow, ${categorySql("?")} AS countedAs,
              ABS(COALESCE(t.flow_minor, t.amount_minor)) * COALESCE((SELECT o.share FROM account_owners o WHERE o.account_id = t.account_id AND o.person_id = ?), 1) AS countedMinor
       FROM bank_txns t JOIN accounts a ON a.id = t.account_id
       ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY t.txn_date DESC, t.id DESC LIMIT ?`,
    )
    .bind(person, person, person, person, person, ...params, limit)
    .all<TxnRow>();
  return results;
}

/** Payment rail from a narration: safe to share where the narration itself is not (it carries names and ids). */
export function narrationRail(narration: string | null): string {
  const text = (narration ?? "").toUpperCase();
  const rails: [RegExp, string][] = [
    [/\bUPI\b/, "UPI"], [/\bIMPS\b/, "IMPS"], [/\bNEFT\b/, "NEFT"], [/\bRTGS\b/, "RTGS"], [/\bATM\b|CASH WDL|\bWDL\b/, "ATM"],
    [/\bPOS\b|\bCARD\b|\bECOM\b/, "Card"], [/\bCHQ\b|CHEQUE|CLEARING/, "Cheque"], [/INT\.?\s?PD|INTEREST|\bINT\b/, "Interest"],
    [/CHARGE|\bFEE\b|\bGST\b/, "Charges"], [/\bACH\b|\bNACH\b|ECS|MANDATE/, "Mandate"],
  ];
  return rails.find(([pattern]) => pattern.test(text))?.[1] ?? "Other";
}

export interface MonthlyFlow {
  month: string;
  flow: Flow;
  category: string;
  /** Positive: money in for earned, money out for spent and invested. */
  totalMinor: number;
  /** The part of it dated up to today's day of the month, to hold a month under way against. */
  byTodayMinor: number;
  /** With its sign: in is plus, out is minus. */
  netMinor: number;
  count: number;
}

/**
 * Earned, spent, invested and money coming back by month and category; own-account transfers left out.
 * Amounts are the effective ones (refunds netted) and months follow any move to another month. `today` is the IST date,
 * so month boundaries follow the family's calendar, not UTC.
 */
export async function flowsByMonth(db: D1Database, today: string, months = 12, personId?: string, flows: Flow[] = ["earned", "spent", "invested", "returned"]): Promise<MonthlyFlow[]> {
  const since = addMonths(`${today.slice(0, 7)}-01`, 1 - months);
  const { results } = await db
    .prepare(
      `SELECT month, flow, category, SUM(amount) AS totalMinor, SUM(CASE WHEN day <= ?5 THEN amount ELSE 0 END) AS byTodayMinor, SUM(amount * sign) AS netMinor, COUNT(*) AS count FROM (
         SELECT ${FLOW_MONTH_SQL} AS month, substr(t.txn_date, 9, 2) AS day, CASE WHEN t.amount_minor < 0 THEN -1 ELSE 1 END AS sign, ${flowSql("?2")} AS flow, ${categorySql("?2")} AS category,
                ABS(COALESCE(t.flow_minor, t.amount_minor)) * COALESCE(o.share, 1) AS amount
         FROM bank_txns t LEFT JOIN account_owners o ON o.account_id = t.account_id AND o.person_id = ?2
         -- A row moved into the window from the month before still counts.
         WHERE t.txn_date >= ?1 AND (?2 IS NULL OR o.person_id IS NOT NULL)
       )
       WHERE month >= ?3 AND flow IN (SELECT value FROM json_each(?4)) AND amount > 0
       GROUP BY month, flow, category ORDER BY month DESC, totalMinor DESC`,
    )
    .bind(addMonths(since, -1), personId ?? null, since.slice(0, 7), JSON.stringify(flows), today.slice(8, 10))
    .all<MonthlyFlow>();
  return results;
}

/** Spending by month and day of the month, for the pace of a month beside a usual one. Paise. */
export async function spentByDay(db: D1Database, today: string, months: number, personId?: string): Promise<{ month: string; day: number; minor: number }[]> {
  const since = addMonths(`${today.slice(0, 7)}-01`, 1 - months);
  const { results } = await db
    .prepare(
      `SELECT month, day, SUM(amount) AS minor FROM (
         SELECT ${FLOW_MONTH_SQL} AS month, CAST(substr(t.txn_date, 9, 2) AS INTEGER) AS day, ${flowSql("?2")} AS flow, ABS(COALESCE(t.flow_minor, t.amount_minor)) * COALESCE(o.share, 1) AS amount
         FROM bank_txns t LEFT JOIN account_owners o ON o.account_id = t.account_id AND o.person_id = ?2
         WHERE t.txn_date >= ?1 AND (?2 IS NULL OR o.person_id IS NOT NULL))
       WHERE month >= ?3 AND flow = 'spent' GROUP BY month, day ORDER BY month, day`,
    )
    .bind(addMonths(since, -1), personId ?? null, since.slice(0, 7))
    .all<{ month: string; day: number; minor: number }>();
  return results;
}

/** Rows older than this many days when they arrive are history arriving late (an account linked, an old statement), not the night's news. */
const ARRIVAL_DAYS = 7;

/** The nearest night read on or before a date, for one scope: what it was worth, and up to when bank rows were in it. */
export const seenNightSql = (scope: string, date: string, column: "value_inr_paise" | "read_at" | "as_of") =>
  `(SELECT ${column} FROM seen_nights WHERE scope_key = ${scope} AND as_of <= ${date} ORDER BY as_of DESC LIMIT 1)`;

/**
 * What the bank rows that arrived between two nights did, for one person's accounts or all; minor units. Counted by when
 * a row was saved, since a night's balance holds exactly the rows that had come by then. `invested`, `loans` and `own` are
 * what came in less what went out: investing and its money back; loans, repayments and refunds; own accounts whose other
 * side isn't here (a move between two that are here comes to nothing). Together the parts are what the rows did to the
 * bank: where a spend counts as less than was paid, because of a refund or a split, the difference is among the refunds.
 */
export function arrivedStatement(db: D1Database, from: string, to: string, personId: string | null): D1PreparedStatement {
  const back = sqlList(INVESTMENT_BACK);
  return db
    .prepare(
      `SELECT SUM(CASE WHEN flow = 'earned' THEN amount ELSE 0 END) AS earned, SUM(CASE WHEN flow = 'spent' THEN amount ELSE 0 END) AS spent,
              SUM(CASE WHEN flow = 'earned' AND category COLLATE NOCASE = 'Dividends' THEN amount ELSE 0 END) AS dividends,
              SUM(CASE WHEN flow = 'invested' OR (flow = 'returned' AND category COLLATE NOCASE IN (${back})) THEN amount * sign ELSE 0 END) AS invested,
              SUM(CASE WHEN flow = 'transfer' THEN CASE WHEN COALESCE(category, '') COLLATE NOCASE = 'Refund' THEN paid ELSE 0 END
                       WHEN flow = 'returned' AND COALESCE(category, '') COLLATE NOCASE NOT IN (${back}) THEN paid
                       WHEN flow = 'earned' THEN paid - amount WHEN flow = 'spent' THEN paid + amount ELSE paid - amount * sign END) AS loans,
              SUM(CASE WHEN flow = 'transfer' AND COALESCE(category, '') COLLATE NOCASE <> 'Refund' THEN paid ELSE 0 END) AS own
       FROM (SELECT ${flowSql("?3")} AS flow, TRIM(t.category) AS category, CASE WHEN t.amount_minor < 0 THEN -1 ELSE 1 END AS sign,
                    t.amount_minor * COALESCE(o.share, 1) AS paid,
                    ABS(COALESCE(t.flow_minor, t.amount_minor)) * COALESCE(o.share, 1) AS amount
             FROM bank_txns t LEFT JOIN account_owners o ON o.account_id = t.account_id AND o.person_id = ?3
             WHERE t.txn_date BETWEEN date(?1, '-${ARRIVAL_DAYS} days') AND ?2 AND (?3 IS NULL OR o.person_id IS NOT NULL)
               AND t.created_at > ${seenNightSql("COALESCE(?3, 'family')", "?1", "read_at")} AND t.created_at <= ${seenNightSql("COALESCE(?3, 'family')", "?2", "read_at")})`,
    )
    .bind(from, to, personId);
}

export interface SourceHealth {
  source: string;
  status: string;
  rows: number;
  detail: string | null;
  runDate: string;
  finishedAt: string;
}

export interface DataHealth {
  sources: SourceHealth[];
  imports: { kind: string; accountId: string | null; periodFrom: string | null; periodTo: string | null; parsed: number; inserted: number; duplicates: number; warnings: string | null; createdAt: string }[];
  statementAccounts: { accountId: string; label: string; lastTxnDate: string | null }[];
  openReviewItems: { id: number; kind: string; subject: string; detail: string | null; createdAt: string }[];
  stalePrices: { symbol: string; priceDate: string }[];
  /** Tools a connector has added since it was first read. */
  newTools: { source: string; name: string; since: string }[];
  latestValuation: string | null;
}

// A price older than this many days on the valuation date counts as stale (weekends and holidays fit inside it).
/** A price older than this many days, behind the valuation date, is shown as stale. */
export const STALE_PRICE_DAYS = 4;

/** `latestValuation` saves a round trip when the caller has it already. */
export async function dataHealth(db: D1Database, known?: string | null): Promise<DataHealth> {
  const latestValuation = known === undefined ? await latestValuationDate(db) : known;
  const [sources, imports, statementAccounts, review, stale, newTools] = await Promise.all([
    db
      .prepare(
        // Latest run per source: hop from one source to the next on the (source, id) index and take each one's
        // highest id, a few rows per source. GROUP BY read every run ever recorded, about 9 more each night.
        `WITH RECURSIVE s(source) AS (
           SELECT MIN(source) FROM source_runs
           UNION ALL SELECT (SELECT MIN(source) FROM source_runs WHERE source > s.source) FROM s WHERE s.source IS NOT NULL)
         SELECT r.source, r.status, r.rows, r.detail, r.run_date AS runDate, r.finished_at AS finishedAt
         FROM s CROSS JOIN source_runs r ON r.id = (SELECT MAX(id) FROM source_runs WHERE source = s.source) ORDER BY r.source`,
      )
      .all<SourceHealth>(),
    db
      .prepare(
        `SELECT kind, account_id AS accountId, period_from AS periodFrom, period_to AS periodTo, rows_parsed AS parsed, rows_inserted AS inserted,
                rows_duplicate AS duplicates, error AS warnings, created_at AS createdAt FROM imports ORDER BY id DESC LIMIT 20`,
      )
      .all<DataHealth["imports"][number]>(),
    db
      .prepare(
        `SELECT a.id AS accountId, a.label, (SELECT MAX(txn_date) FROM bank_txns t WHERE t.account_id = a.id) AS lastTxnDate
         FROM accounts a WHERE a.source = 'statement' ORDER BY a.label`,
      )
      .all<DataHealth["statementAccounts"][number]>(),
    db
      .prepare("SELECT id, kind, subject, detail, created_at AS createdAt FROM review_queue WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 50")
      .all<DataHealth["openReviewItems"][number]>(),
    latestValuation
      ? db
          .prepare("SELECT i.symbol, h.price_date AS priceDate FROM holdings_daily h JOIN instruments i ON i.id = h.instrument_id WHERE h.as_of = ? AND h.price_date < ? ORDER BY h.price_date")
          .bind(latestValuation, addDays(latestValuation, -STALE_PRICE_DAYS))
          .all<{ symbol: string; priceDate: string }>()
      : Promise.resolve({ results: [] as { symbol: string; priceDate: string }[] }),
    db
      .prepare("SELECT substr(s.key, 7) AS source, t.key AS name, t.value AS since FROM settings s, json_each(s.value) t WHERE s.key GLOB 'tools_*' AND t.value <> '' ORDER BY t.value DESC, t.key")
      .all<{ source: string; name: string; since: string }>(),
  ]);
  return {
    sources: sources.results,
    imports: imports.results,
    statementAccounts: statementAccounts.results,
    openReviewItems: review.results,
    stalePrices: stale.results,
    newTools: newTools.results,
    latestValuation,
  };
}

export const peopleStatement = (db: D1Database, labels: PersonLabels = "roles") => db.prepare(`SELECT id, ${personLabelSql(labels)} AS displayName FROM people ORDER BY created_at, id`);
export async function listPeople(db: D1Database, labels: PersonLabels = "roles"): Promise<{ id: string; displayName: string }[]> {
  const { results } = await peopleStatement(db, labels).all<{ id: string; displayName: string }>();
  return results;
}

export interface AssetsView {
  manual: { id: number; personId: string; kind: string; label: string; currency: string; amountMinor: number | null; weightG: number | null; purity: number | null; goldValueMinor: number | null; makingMinor: number | null; gstMinor: number | null; quantity: number | null; acquiredOn: string | null; notes: string | null }[];
  deposits: { id: number; personId: string; kind: string; institution: string; maskedNumber: string | null; principalMinor: number | null; installmentMinor: number | null; ratePct: number; compounding: string; startDate: string; maturityDate: string; status: string; paysOut?: number; autoRenews?: number; source?: string }[];
  ious: { id: number; personId: string; counterparty: string; direction: string; principalMinor: number; currency: string; outstandingMinor: number; startDate: string; dueDate: string | null; status: string }[];
  policies: { id: number; insurer: string; kind: string; planName: string | null; coverMinor: number | null; premiumMinor: number | null; premiumFrequency: string | null; renewalDate: string | null; insured: string | null; source?: string; maskedNumber?: string | null }[];
  /** PPF, EPF, NPS, cash and other entries a linked source reports, card dues and loans (debts negative). */
  reported: { personId: string; kind: string; label: string; assetClass: string; valueMinor: number; valueDate: string }[];
  /** Balances typed here (EPF, a home, a loan), as of the day they were typed. */
  own: OwnReading[];
}

/** A premium past its due date still counts as due within the insurer's grace period. */
export const POLICY_GRACE_DAYS = 30;
const PREMIUM_EVERY_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };

/** A typed policy's next premium: once a due date's grace is over, the next one in its rhythm. A linked source keeps its own dates. */
export function nextPremium(p: Pick<AssetsView["policies"][number], "renewalDate" | "premiumFrequency" | "source">, today: string): string | null {
  const every = PREMIUM_EVERY_MONTHS[p.premiumFrequency ?? ""];
  if (!p.renewalDate || !every || p.source === "linked") return p.renewalDate;
  const earliest = addDays(today, -POLICY_GRACE_DAYS);
  let date = p.renewalDate;
  // Counted from the first date each time, so a 31st stays a 31st where the month has one.
  for (let n = 1; date < earliest; n++) date = addMonths(p.renewalDate, n * every);
  return date;
}

export async function assetsView(db: D1Database): Promise<AssetsView> {
  const today = istDate(new Date());
  const [manual, deposits, ious, policies, reported, own] = await Promise.all([
    db
      .prepare(
        `SELECT id, person_id AS personId, kind, label, currency, amount_minor AS amountMinor, weight_g AS weightG, purity, gold_value_minor AS goldValueMinor,
                making_minor AS makingMinor, gst_minor AS gstMinor, quantity, acquired_on AS acquiredOn, notes FROM manual_assets WHERE status = 'active' ORDER BY kind, label`,
      )
      .all<AssetsView["manual"][number]>(),
    db
      .prepare(
        `SELECT id, person_id AS personId, kind, institution, masked_number AS maskedNumber, principal_minor AS principalMinor, installment_minor AS installmentMinor,
                rate_pct AS ratePct, compounding, start_date AS startDate, maturity_date AS maturityDate, status, pays_out AS paysOut,
                auto_renews AS autoRenews, source FROM deposits WHERE status <> 'closed' ORDER BY maturity_date`,
      )
      .all<AssetsView["deposits"][number]>(),
    db
      .prepare(
        `SELECT i.id, i.person_id AS personId, i.counterparty, i.direction, i.principal_minor AS principalMinor, i.currency,
                i.principal_minor - COALESCE((SELECT SUM(amount_minor) FROM iou_payments p WHERE p.iou_id = i.id), 0) AS outstandingMinor,
                i.start_date AS startDate, i.due_date AS dueDate, i.status FROM ious i ORDER BY i.status, i.due_date`,
      )
      .all<AssetsView["ious"][number]>(),
    db
      .prepare(
        `SELECT p.id, p.insurer, p.kind, p.plan_name AS planName, p.cover_minor AS coverMinor, p.premium_minor AS premiumMinor, p.premium_frequency AS premiumFrequency,
                p.renewal_date AS renewalDate, p.source, p.masked_number AS maskedNumber, (SELECT GROUP_CONCAT(person_id) FROM policy_insured pi WHERE pi.policy_id = p.id) AS insured
         FROM policies p WHERE p.status = 'active' ORDER BY p.renewal_date`,
      )
      .all<AssetsView["policies"][number]>(),
    db
      .prepare(
        `SELECT person_id AS personId, kind, label, asset_class AS assetClass, value_minor AS valueMinor, value_date AS valueDate
         FROM reported_values WHERE status = 'active' ORDER BY value_minor < 0, asset_class, label`,
      )
      .all<AssetsView["reported"][number]>(),
    ownReadingsStatement(db).all<OwnReading>(),
  ]);
  const datedPolicies = policies.results.map((p) => ({ ...p, renewalDate: nextPremium(p, today) })).sort((a, b) => (a.renewalDate ?? "9999").localeCompare(b.renewalDate ?? "9999"));
  return { manual: manual.results, deposits: deposits.results, ious: ious.results, policies: datedPolicies, reported: reported.results, own: readingsOn(own.results, today) };
}

export interface AccountView {
  id: string;
  label: string;
  platform: string;
  kind: string;
  source: string;
  maskedNumber: string | null;
  currency: string;
  owners: { personId: string; share: number }[];
  balanceInrPaise: number | null;
  balanceDate: string | null;
}

export async function accountsWithBalances(db: D1Database, asOf: string | null): Promise<AccountView[]> {
  const [accounts, owners, balances] = await Promise.all([
    db
      .prepare("SELECT id, label, platform, kind, source, masked_number AS maskedNumber, currency FROM accounts WHERE closed_on IS NULL ORDER BY platform, label")
      .all<Omit<AccountView, "owners" | "balanceInrPaise" | "balanceDate">>(),
    db.prepare("SELECT account_id AS accountId, person_id AS personId, share FROM account_owners").all<{ accountId: string; personId: string; share: number }>(),
    db
      .prepare(
        // Valuation carries every open account's latest balance forward to its as_of date.
        "SELECT account_id AS accountId, value_inr_paise AS valueInrPaise, balance_date AS balanceDate FROM balances_daily WHERE as_of = ?",
      )
      .bind(asOf)
      .all<{ accountId: string; valueInrPaise: number; balanceDate: string }>(),
  ]);
  const balanceById = new Map(balances.results.map((b) => [b.accountId, b]));
  return accounts.results.map((a) => ({
    ...a,
    owners: owners.results.filter((o) => o.accountId === a.id).map(({ personId, share }) => ({ personId, share })),
    balanceInrPaise: balanceById.get(a.id)?.valueInrPaise ?? null,
    balanceDate: balanceById.get(a.id)?.balanceDate ?? null,
  }));
}

export interface AccountTxn {
  id: number;
  txnDate: string;
  amountMinor: number;
  narration: string | null;
  merchant: string | null;
  note: string | null;
  category: string | null;
  flow: Flow;
}

export interface AccountMonth {
  month: string;
  /** Money in and out (out is positive). */
  inMinor: number;
  outMinor: number;
  /** Balance at the month's end (today for this month); null when unknown. */
  savingsMinor: number | null;
}

export interface AccountDetail {
  /** Every row, newest first. */
  txns: AccountTxn[];
  /** Newest first. */
  months: AccountMonth[];
}

/**
 * One account's rows with each month's totals and balances. Savings balances come from the statement's
 * running balance, or are rolled back from the latest balance through the rows (linked accounts).
 */
export async function accountDetail(db: D1Database, accountId: string, today: string): Promise<AccountDetail> {
  const [txnsResult, latestResult] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT t.id, t.txn_date AS txnDate, t.amount_minor AS amountMinor, t.balance_minor AS balanceMinor, t.source, t.narration, t.merchant, t.note, t.category,
                ${FLOW_SQL} AS flow
         FROM bank_txns t WHERE t.account_id = ? ORDER BY t.txn_date, t.id`,
      )
      .bind(accountId),
    db
      .prepare("SELECT balance_minor AS balanceMinor, balance_date AS balanceDate FROM balances_daily WHERE account_id = ? ORDER BY as_of DESC LIMIT 1")
      .bind(accountId),
  ]);
  const rows = (txnsResult?.results ?? []) as (AccountTxn & { balanceMinor: number | null; source: string })[];
  const latest = (latestResult?.results ?? [])[0] as { balanceMinor: number; balanceDate: string } | undefined;
  const moves = rows.map((r) => ({ date: r.txnDate, amountMinor: r.amountMinor, balanceMinor: r.balanceMinor }));
  const statement = rows.filter((r) => r.source !== "linked" && r.balanceMinor !== null);
  const savings =
    statement.length > 0 ? statementBalances(accountId, statement.map((r) => ({ date: r.txnDate, amountMinor: r.amountMinor, balanceMinor: r.balanceMinor! })))
    : latest ? backRolledBalances(accountId, { date: latest.balanceDate, balanceMinor: latest.balanceMinor }, moves)
    : undefined;

  const months = new Map<string, AccountMonth>();
  for (const r of rows) {
    const month = r.txnDate.slice(0, 7);
    const m = months.get(month) ?? { month, inMinor: 0, outMinor: 0, savingsMinor: null };
    months.set(month, m);
    if (r.amountMinor > 0) m.inMinor += r.amountMinor;
    else m.outMinor -= r.amountMinor;
  }
  for (const m of months.values()) {
    const end = addDays(addMonths(`${m.month}-01`, 1), -1);
    const at = end < today ? end : today;
    m.savingsMinor = savings ? balanceOn(savings, at) : null;
  }
  return {
    txns: rows.reverse().map(({ id, txnDate, amountMinor, narration, merchant, note, category, flow }) => ({ id, txnDate, amountMinor, narration, merchant, note, category, flow })),
    months: [...months.values()].reverse(),
  };
}

/** Latest derived gold rate (INR per gram of pure gold) on or before a date. */
export async function goldInrPerGram(db: D1Database, onOrBefore: string, symbol: string): Promise<number | null> {
  return db
    .prepare("SELECT p.price FROM prices_daily p JOIN instruments i ON i.id = p.instrument_id WHERE i.symbol = ? AND i.kind = 'commodity' AND p.price_date <= ? ORDER BY p.price_date DESC LIMIT 1")
    .bind(symbol, onOrBefore)
    .first<number>("price");
}

export async function countActiveClaims(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM manual_assets WHERE kind = 'claim' AND status = 'active'").first<number>("n")) ?? 0;
}

/** A CSV field in SQL: quoted, with a leading ' where a spreadsheet would read the text as a formula. */
const csvText = (column: string) =>
  `'"' || CASE WHEN substr(COALESCE(${column}, ''), 1, 1) IN ('=', '+', '-', '@') THEN '''' ELSE '' END || REPLACE(COALESCE(${column}, ''), '"', '""') || '"'`;

/** Every bank row between two dates as CSV, a block per month. The database builds the text, so a whole year stays
 * inside the Worker's CPU limit. */
export async function paymentsCsv(db: D1Database, from: string, to: string, personId: string | null): Promise<string> {
  const { results } = await db
    .prepare(
      `SELECT group_concat(line, char(10)) AS lines FROM (
         SELECT substr(t.txn_date, 1, 7) AS month,
                t.txn_date || ',' || ${csvText("a.label")} || ',' || ${csvText("COALESCE(t.merchant, t.narration)")} || ',' || printf('%.2f', t.amount_minor / 100.0) || ',' || a.currency || ',' ||
                ${csvText("t.category")} || ',' || ${csvText("t.note")} || ',' ||
                CASE WHEN t.transfer_group IS NOT NULL THEN 'own transfer' WHEN t.excluded_from_cash_flow = 1 THEN 'left out' ELSE '' END AS line
         FROM bank_txns t JOIN accounts a ON a.id = t.account_id
         WHERE t.txn_date BETWEEN ?1 AND ?2 AND (?3 IS NULL OR EXISTS (SELECT 1 FROM account_owners o WHERE o.account_id = t.account_id AND o.person_id = ?3))
         ORDER BY t.txn_date, t.id)
       GROUP BY month ORDER BY month`,
    )
    .bind(from, to, personId)
    .all<{ lines: string }>();
  return ["Date,Account,Payee,Amount,Currency,Tag,Note,Not counted", ...results.map((r) => r.lines)].join("\n");
}
