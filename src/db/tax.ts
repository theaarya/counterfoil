import { z } from "zod";
import {
  advanceTaxPlan,
  incomeTotal,
  ageAtYearEnd,
  DEDUCTION_KINDS,
  INCOME_KINDS,
  gainClass,
  lossesOf,
  longTermAfter,
  minorInYear,
  NO_INCOME,
  oldRegimeDeductions,
  payerKey,
  PAYMENT_KINDS,
  payMonthsFrom,
  RULES,
  roomFor,
  setOffLosses,
  slabIncome,
  slabsFor,
  stillToCome,
  taxFor,
  taxIfSold,
  taxYearOf,
  type AdvanceTaxPlan,
  type DeductionKind,
  type EntryKind,
  type Gains,
  type GrossIncome,
  type Income,
  type Regime,
  type Room,
  type SaleTax,
  type SlabIncome,
  type TaxBreakdown,
  type TaxGroup,
  type TaxYear,
} from "../analysis/tax";
import { interestBetweenMinor, type DepositTerms } from "../valuation/deposits";
import { payee } from "../dashboard/payee";
import { addMonths, istDate, nowIso } from "../lib/dates";
import { minorToMajor } from "../lib/money";
import { categoryLabel, inr } from "../dashboard/format";
import { flowSql, personLabelSql, sqlList, type PersonLabels } from "./queries";

// Each person's tax position for the Tax page, Home's harvest card and the MCP. Income runs from 1 April to 31 March: what
// came in so far plus what the rest of the year may bring. It comes from the data (credits tagged Earnings or Salary from payers
// confirmed as work, credits tagged Interest and Dividends, gains booked from realised_gains) plus what each person types
// in on the Tax page (income no source reports, old-regime deductions, tax already paid). A minor's income, other than from
// their own work, is clubbed with the parent who has more. Only the rules in src/analysis/tax.ts are fixed.

/** Tags for money earned (pay, but also rewards, refunds and friends) and for other slab income. */
const RECEIPT_CATEGORIES = ["Earnings", "Salary"];
const OTHER_INCOME_CATEGORIES = ["Interest", "Dividends"];

export type IncomeBasis = "presumptive_professional" | "salary" | "none";

export interface LotGain {
  instrumentId: number;
  name: string;
  /** Listed equity gets the ₹1.25 lakh allowance; gold ETFs don't. */
  group: "equity" | "gold";
  acquiredOn: string;
  quantity: number;
  gain: number;
  longTerm: boolean;
  /** When a short-term lot turns long-term. */
  longTermFrom: string;
}

/** Units held, with what selling them today would gain. */
export interface HeldGain extends Omit<LotGain, "group" | "longTermFrom"> {
  group: TaxGroup;
  /** Null when time held changes nothing. */
  longTermFrom: string | null;
}

/** Someone whose payments are tagged Earnings: their pay counts as income only once confirmed as work. */
export interface Payer {
  key: string;
  name: string;
  /** Rupees since 1 April. */
  amount: number;
  count: number;
  work: boolean | null;
}

export interface TaxEntryView {
  id: number;
  kind: EntryKind;
  label: string | null;
  amount: number;
  /** Business receipts taken digitally, 0–1. */
  digitalShare: number | null;
  paidOn: string | null;
}

export interface PersonTax {
  id: string;
  name: string;
  birthYear: number | null;
  birthMonth: number | null;
  /** Age on 31 March of the tax year. */
  age: number | null;
  isParent: boolean;
  /** A minor at some point in the year: income other than from their own work is clubbed with a parent's. */
  minor: boolean;
  /** The parent this minor's income is taxed with, or null. */
  clubbedInto: string | null;
  /** Minors' income added to this person's (after ₹1,500 each in the old regime). */
  clubbedFrom: { id: string; name: string; amount: number }[];
  regime: Regime;
  regimeSet: boolean;
  basis: IncomeBasis;
  /** Pay since 1 April from payers confirmed as work, and what the rest of the year may bring: an average month, over how many. */
  receiptsYtd: number;
  receiptsAhead: number;
  perMonth: number;
  averagedMonths: number;
  payers: Payer[];
  /** Whether to ask who pays them for work: never without a kind of income to count it under, and not again once someone is named. */
  asksPayers: boolean;
  /** Interest and dividends since 1 April, and what the same months brought last year for the rest of this one. */
  otherYtd: number;
  otherAhead: number;
  /** Interest building up in their FDs and RDs over the year (taxed as it builds, though no bank shows it until they mature). */
  depositInterest: number;
  /** Over a presumptive limit: presumptive income no longer applies. */
  overPresumptiveLimit: boolean;
  /** Gross income by head for the year (own, before clubbing). */
  gross: GrossIncome;
  /** Slab income by head under the person's regime. */
  slab: SlabIncome;
  /** Old-regime deductions after caps (counted only under the old regime). */
  deductions: number;
  /** Gains booked since 1 April, before losses are set off. */
  booked: Income & { crypto: number };
  /** The year's income as estimated under the person's regime, minors' income included. */
  income: Income;
  /** Tax under the person's regime, and under each regime. */
  tax: TaxBreakdown;
  taxNew: TaxBreakdown;
  taxOld: TaxBreakdown;
  lower: Regime;
  paid: { tds: number; advance: number };
  /** Tax still to pay this year under the person's regime. */
  due: number;
  advance: AdvanceTaxPlan;
  entries: TaxEntryView[];
  rooms: Record<"normal" | "ltcgEquity" | "stcgEquity", Room>;
  lots: LotGain[];
  /** Every dated holding in rupees, shares and funds to crypto. */
  held: HeldGain[];
  /** Holds something abroad: a return is then due whatever the income. */
  abroad: boolean;
  /** Money in this year that these figures don't count, most first. */
  otherIn: OtherIn[];
  /** What these figures leave out, one line each. */
  leftOut: string[];
  /** Long-term equity gain that could be booked this year without tax, from the lots held. */
  harvestable: number;
  /** Losses that could be booked to offset gains. */
  unrealisedLosses: number;
  /** In suggestions: adults, and anyone whose birth year isn't set (never assumed a minor). */
  eligible: boolean;
}

export interface TaxPosition {
  year: TaxYear;
  today: string;
  people: PersonTax[];
}

interface PersonRow {
  id: string;
  name: string;
  birthYear: number | null;
  birthMonth: number | null;
  regime: Regime | null;
  basis: IncomeBasis | null;
  isParent: number;
}

const rupees = minorToMajor;

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

/** "equity" (listed, 12 months, ₹1.25 lakh allowance), "gold" (listed, 12 months), "foreign" and "other" (fund units that
 * aren't equity-oriented, gold FoFs: 24 months), "crypto", "debt" (slab). */
function taxGroup(i: { kind: string; assetClass: string; currency: string; taxClass: string | null }): TaxGroup {
  if (i.kind === "crypto") return "crypto";
  if (i.currency !== "INR") return "foreign";
  if (i.taxClass === "debt" || i.assetClass === "debt") return "debt";
  if (i.kind === "mf" && (i.assetClass === "gold" || i.taxClass === "other")) return "other";
  if (i.assetClass === "gold") return "gold";
  return "equity";
}

const addIncome = (a: Income, b: Income): Income => ({ normal: a.normal + b.normal, stcgEquity: a.stcgEquity + b.stcgEquity, ltcgEquity: a.ltcgEquity + b.ltcgEquity, ltcgOther: a.ltcgOther + b.ltcgOther, vda: a.vda + b.vda });

/** Takes up to `exempt` off the parts of an income, slab income first. */
function lessExemption(i: Income, exempt: number): Income {
  let left = exempt;
  const take = (x: number) => {
    const used = Math.min(left, Math.max(0, x));
    left -= used;
    return Math.max(0, x) - used;
  };
  return { normal: take(i.normal), stcgEquity: take(i.stcgEquity), ltcgEquity: take(i.ltcgEquity), ltcgOther: take(i.ltcgOther), vda: take(i.vda) };
}

/** Above this income a surcharge starts, and the cut just past it that the law gives isn't worked out here. */
const SURCHARGE_FROM = RULES.surcharge[0]![0];

/** Money in that no figure here counts, by its tag. */
export interface OtherIn {
  category: string | null;
  amount: number;
}
/** "₹5,000 tagged Earnings or Salary from 1 payer" */
export const earningsFrom = (payers: readonly Payer[]) =>
  `${inr(Math.round(payers.reduce((s, p) => s + p.amount, 0)) * 100)} tagged Earnings or Salary from ${payers.length} payer${payers.length === 1 ? "" : "s"}`;
const OTHER_IN_SHOWN = 4;
export const otherInText = (rows: readonly OtherIn[]) => {
  const said = rows.slice(0, OTHER_IN_SHOWN).map((r) => `${inr(Math.round(r.amount) * 100)} ${r.category ? `tagged ${categoryLabel(r.category)}` : "without a tag"}`);
  const rest = rows.slice(OTHER_IN_SHOWN).reduce((s, r) => s + r.amount, 0);
  return [...said, ...(rest > 0 ? [`${inr(Math.round(rest) * 100)} under other tags`] : [])].join(", ");
};

/** What a person's figures leave out, so a low tax is never read as the whole story. */
function leftOutOf(p: { name: string; otherIn: readonly OtherIn[]; basis: IncomeBasis; payers: readonly Payer[]; foreignSales: number; abroad: boolean; income: number }): string[] {
  const asked = p.payers.filter((x) => x.work === null);
  const no = p.payers.filter((x) => x.work === false);
  const confirmed = p.payers.some((x) => x.work);
  return [
    asked.length > 0 ? `${earningsFrom(asked)} not yet said to be work or not` : null,
    no.length > 0 ? `${earningsFrom(no)} you said ${no.length === 1 ? "is" : "are"} not work` : null,
    p.otherIn.length > 0 ? `Money in since 1 April: ${otherInText(p.otherIn)}. What of it is income goes under Typed in` : null,
    p.basis === "none" && confirmed ? "Work pay, as no kind of income is set under Profiles" : null,
    p.abroad ? "Dividends on funds and shares abroad, and the tax taken on them there" : null,
    p.foreignSales > 0 ? `${p.foreignSales} sale${p.foreignSales === 1 ? "" : "s"} in another currency` : null,
    p.income > SURCHARGE_FROM ? "The relief just past ₹50 lakh of income, so tax can read a little high" : null,
    "Losses brought forward from earlier years",
  ].filter((x) => x !== null);
}

export const PAYERS = "work_payers";
const payerAnswers = z.record(z.string(), z.record(z.string(), z.boolean())).catch({});
export const answersOf = (row: unknown): Record<string, Record<string, boolean>> => {
  const value = (row as { value?: string } | undefined)?.value;
  return value ? payerAnswers.parse(JSON.parse(value)) : {};
};

/** A credit tagged as money earned, at one owner's share. */
export interface EarnedRow {
  id: number;
  personId: string;
  date: string;
  merchant: string | null;
  narration: string | null;
  minor: number;
}
/** Between two days. */
export const EARNED_SQL = `SELECT t.id, o.person_id AS personId, t.txn_date AS date, t.merchant, t.narration, t.amount_minor * o.share AS minor
         FROM bank_txns t JOIN account_owners o ON o.account_id = t.account_id
         WHERE t.amount_minor > 0 AND t.transfer_group IS NULL AND t.excluded_from_cash_flow = 0 AND t.txn_date BETWEEN ? AND ?
           AND t.category COLLATE NOCASE IN (${sqlList(RECEIPT_CATEGORIES)})`;
/** `labels`: how people are named. Give 31 March of a year that has ended for that whole year. */
export async function taxPosition(db: D1Database, today: string, labels: PersonLabels = "names"): Promise<TaxPosition> {
  const year = taxYearOf(today);
  const payFrom = payMonthsFrom(today);
  // What the months still ahead brought last year, for interest and dividends.
  const since = addMonths(today, -12);
  // One round trip for everything.
  const [profile, earned, flows, gains, lots, entryRows, depositRows, abroadRows, answerRow, otherRows] = (await db.batch([
    db.prepare(
      `SELECT id, ${personLabelSql(labels)} AS name, birth_year AS birthYear, birth_month AS birthMonth, tax_regime AS regime, income_basis AS basis, is_parent AS isParent
       FROM people ORDER BY created_at, id`,
    ),
    db.prepare(EARNED_SQL).bind(payFrom, today),
    db
      .prepare(
        `SELECT o.person_id AS personId, SUM(CASE WHEN t.txn_date >= ?2 THEN t.amount_minor * o.share ELSE 0 END) AS otherYtd,
                SUM(CASE WHEN t.txn_date < ?2 THEN t.amount_minor * o.share ELSE 0 END) AS otherAhead
         FROM bank_txns t JOIN account_owners o ON o.account_id = t.account_id
         WHERE t.amount_minor > 0 AND t.transfer_group IS NULL AND t.excluded_from_cash_flow = 0 AND t.txn_date > ?1 AND t.txn_date <= ?3
           AND t.category COLLATE NOCASE IN (${sqlList(OTHER_INCOME_CATEGORIES)})
         GROUP BY o.person_id`,
      )
      .bind(since, year.start, today),
    db
      .prepare(
        `SELECT o.person_id AS personId, g.sell_txn_id AS sellTxnId, g.acquired_on AS acquiredOn, g.sold_on AS soldOn, (g.proceeds_minor - g.cost_minor) * o.share AS gainMinor, g.currency,
                i.kind, i.asset_class AS assetClass, i.currency AS instrumentCurrency, i.tax_class AS taxClass
         FROM realised_gains g JOIN account_owners o ON o.account_id = g.account_id JOIN instruments i ON i.id = g.instrument_id
         WHERE g.sold_on >= ? AND g.sold_on <= ?`,
      )
      .bind(year.start, year.end),
    db.prepare(
      `WITH latest AS (SELECT MAX(as_of) AS d FROM holdings_daily)
       SELECT o.person_id AS personId, l.instrument_id AS instrumentId, COALESCE(i.name, i.symbol) AS name, l.acquired_on AS acquiredOn,
              l.quantity_open * o.share AS quantity, l.cost_per_unit AS costPerUnit, -- paise per unit
              l.currency, h.price, h.fx_to_inr AS fx,
              i.kind, i.asset_class AS assetClass, i.currency AS instrumentCurrency, i.tax_class AS taxClass
       FROM lots l JOIN account_owners o ON o.account_id = l.account_id JOIN instruments i ON i.id = l.instrument_id
       JOIN holdings_daily h ON h.account_id = l.account_id AND h.instrument_id = l.instrument_id AND h.as_of = (SELECT d FROM latest)
       WHERE l.quantity_open > 0`,
    ),
    db
      .prepare(
        `SELECT id, person_id AS personId, kind, label, amount_minor AS amountMinor, digital_share AS digitalShare, paid_on AS paidOn
         FROM tax_entries WHERE tax_year = ? AND status = 'active' ORDER BY created_at, id`,
      )
      .bind(year.label),
    db
      .prepare(
        `SELECT person_id AS personId, kind, principal_minor AS principalMinor, installment_minor AS installmentMinor, rate_pct AS ratePct, compounding,
                start_date AS startDate, maturity_date AS maturityDate, pays_out AS paysOut
         FROM deposits WHERE status <> 'closed' AND start_date <= ? AND maturity_date > ?`,
      )
      .bind(year.end, year.start),
    db.prepare(
      `SELECT o.person_id AS personId, SUM(i.currency <> 'INR' AND i.kind <> 'crypto') AS abroad
       FROM holdings_daily h JOIN account_owners o ON o.account_id = h.account_id JOIN instruments i ON i.id = h.instrument_id
       WHERE h.as_of = (SELECT MAX(as_of) FROM holdings_daily) GROUP BY o.person_id`,
    ),
    db.prepare("SELECT value FROM settings WHERE key = ?").bind(PAYERS),
    // The rest of what Spending counts as money earned, so nothing that came in goes unsaid.
    db
      .prepare(
        `SELECT o.person_id AS personId, NULLIF(TRIM(t.category), '') AS category, SUM(t.amount_minor * o.share) AS minor
         FROM bank_txns t JOIN account_owners o ON o.account_id = t.account_id
         WHERE t.amount_minor > 0 AND t.txn_date BETWEEN ? AND ? AND (${flowSql("NULL")}) = 'earned'
           AND COALESCE(TRIM(t.category), '') COLLATE NOCASE NOT IN (${sqlList([...RECEIPT_CATEGORIES, ...OTHER_INCOME_CATEGORIES])})
         GROUP BY 1, 2 COLLATE NOCASE ORDER BY minor DESC`,
      )
      .bind(year.start, today),
  ])) as [
    D1Result<PersonRow>,
    D1Result<EarnedRow>,
    D1Result<{ personId: string; otherYtd: number; otherAhead: number }>,
    D1Result<{ personId: string; sellTxnId: number; acquiredOn: string; soldOn: string; gainMinor: number; currency: string; kind: string; assetClass: string; instrumentCurrency: string; taxClass: string | null }>,
    D1Result<{ personId: string; instrumentId: number; name: string; acquiredOn: string; quantity: number; costPerUnit: number; currency: string; price: number; fx: number; kind: string; assetClass: string; instrumentCurrency: string; taxClass: string | null }>,
    D1Result<{ id: number; personId: string; kind: EntryKind; label: string | null; amountMinor: number; digitalShare: number | null; paidOn: string | null }>,
    D1Result<DepositTerms & { personId: string }>,
    D1Result<{ personId: string; abroad: number }>,
    D1Result<{ value: string }>,
    D1Result<{ personId: string; category: string | null; minor: number }>,
  ];
  const otherInOf = groupBy(otherRows.results, (r) => r.personId);
  const answers = answersOf(answerRow.results[0]);
  const earnedOf = groupBy(earned.results, (e) => e.personId);
  const abroad = new Set(abroadRows.results.filter((a) => a.abroad > 0).map((a) => a.personId));

  const interestOf = new Map<string, number>();
  for (const d of depositRows.results) interestOf.set(d.personId, (interestOf.get(d.personId) ?? 0) + rupees(interestBetweenMinor(d, year.start, year.end)));
  const flowOf = new Map(flows.results.map((f) => [f.personId, f]));
  const entriesOf = groupBy(entryRows.results, (e) => e.personId);
  const gainsOf = groupBy(gains.results, (g) => g.personId);
  const lotsOf = groupBy(
    lots.results.filter((l) => l.currency === "INR"),
    (l) => l.personId,
  );
  const ages = new Map(profile.results.map((p) => [p.id, ageAtYearEnd(p.birthYear, p.birthMonth, year)]));
  const parentSenior = profile.results.some((p) => p.isParent === 1 && (ages.get(p.id) ?? 0) >= RULES.seniorAge);

  // Each person's own figures, before clubbing.
  const own = profile.results.map((p) => {
    const regime: Regime = p.regime ?? "new";
    const basis: IncomeBasis = p.basis ?? "none";
    const age = ages.get(p.id) ?? null;
    const f = flowOf.get(p.id);
    const payers = new Map<string, Payer>();
    const byMonth = new Map<string, number>();
    for (const e of earnedOf.get(p.id) ?? []) {
      const name = payee(e);
      const key = payerKey(name);
      const work = answers[p.id]?.[key] ?? null;
      const known = payers.get(key) ?? { key, name, amount: 0, count: 0, work };
      if (e.date >= year.start) payers.set(key, { ...known, amount: known.amount + rupees(e.minor), count: known.count + 1 });
      if (work) byMonth.set(e.date.slice(0, 7), (byMonth.get(e.date.slice(0, 7)) ?? 0) + rupees(e.minor));
    }
    const receiptsYtd = [...payers.values()].reduce((s, x) => s + (x.work ? x.amount : 0), 0);
    const coming = stillToCome(byMonth, today);
    const pay = receiptsYtd + coming.amount;
    const otherYtd = rupees(f?.otherYtd);
    const otherAhead = today < year.end ? rupees(f?.otherAhead) : 0;
    const depositInterest = interestOf.get(p.id) ?? 0;
    const entries: TaxEntryView[] = (entriesOf.get(p.id) ?? []).map((e) => ({ id: e.id, kind: e.kind, label: e.label, amount: rupees(e.amountMinor), digitalShare: e.digitalShare, paidOn: e.paidOn }));
    const total = (kind: EntryKind) => entries.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount, 0);
    const business = entries.filter((e) => e.kind === "business");

    // Income from their own work (salary, profession, business: never clubbed) and the rest (rent, interest,
    // dividends, other): two disjoint heads, so slab income adds up across them.
    const work: GrossIncome = {
      salary: total("salary") + (basis === "salary" ? pay : 0),
      professional: total("professional") + (basis === "presumptive_professional" ? pay : 0),
      businessDigital: business.reduce((s, e) => s + e.amount * (e.digitalShare ?? 0), 0),
      businessOther: business.reduce((s, e) => s + e.amount * (1 - (e.digitalShare ?? 0)), 0),
      rent: 0,
      other: 0,
    };
    const passive: GrossIncome = { salary: 0, professional: 0, businessDigital: 0, businessOther: 0, rent: total("rent"), other: total("other") + otherYtd + otherAhead + depositInterest };
    const gross: GrossIncome = { ...work, rent: passive.rent, other: passive.other };

    const deductions = oldRegimeDeductions(Object.fromEntries(DEDUCTION_KINDS.map((k) => [k, total(k)])) as Record<DeductionKind, number>, age, parentSenior);

    const gains: Gains = { slab: 0, equityShort: 0, long: 0, longExempt: 0 };
    let crypto = 0;
    const cryptoBySale = new Map<number, number>();
    let foreignSales = 0;
    for (const g of gainsOf.get(p.id) ?? []) {
      // Not converted here, so it is said on the page instead of counted at a guess.
      if (g.currency !== "INR") {
        foreignSales += 1;
        continue;
      }
      const gain = rupees(g.gainMinor);
      const cls = gainClass(taxGroup({ kind: g.kind, assetClass: g.assetClass, currency: g.instrumentCurrency, taxClass: g.taxClass }), g.acquiredOn, g.soldOn);
      if (cls === "crypto") {
        crypto += gain;
        cryptoBySale.set(g.sellTxnId, (cryptoBySale.get(g.sellTxnId) ?? 0) + gain);
      } else gains[cls] += gain;
    }
    // A crypto sale's loss offsets nothing, not even another coin's gain.
    const vda = [...cryptoBySale.values()].reduce((s, v) => s + Math.max(0, v), 0);
    const booked = { normal: gains.slab, stcgEquity: gains.equityShort, ltcgEquity: gains.longExempt, ltcgOther: gains.long, vda, crypto };
    // Losses go against gains only, short-term ones where the rate is highest: the person's slab rate at their income.
    const slabRate = slabsFor({ regime, age }).find(([upTo]) => slabIncome(gross, regime).total - (regime === "old" ? deductions : 0) < upTo)?.[1] ?? 0;
    const losses = lossesOf(gains);
    const left = setOffLosses(gains, { slab: slabRate, equityShort: RULES.equityStcgRate, long: RULES.ltcgRate, longExempt: RULES.ltcgRate }, [{ fy: 0, amount: losses.short }], [{ fy: 0, amount: losses.long }]);
    const net: Income = { normal: left.slab, stcgEquity: left.equityShort, ltcgEquity: left.longExempt, ltcgOther: left.long, vda };

    // Old-regime deductions come off all slab income, a minor's clubbed in included, so they are taken last.
    const lessDeductions = (i: Income, r: Regime): Income => ({ ...i, normal: Math.max(0, i.normal - (r === "old" ? deductions : 0)) });
    /** Income from their own work under a regime. */
    const workIncome = (r: Regime): Income => ({ ...NO_INCOME, normal: slabIncome(work, r).total });
    /** Everything else: what a minor's clubbing moves to a parent. */
    const passiveIncome = (r: Regime): Income => ({ ...net, normal: slabIncome(passive, r).total + net.normal });
    /** The two together. */
    const allIncome = (r: Regime): Income => ({ ...net, normal: slabIncome(gross, r).total + net.normal });
    const presumptive = work.professional > 0 || business.length > 0;
    // Residents 60 and over pay no advance tax unless they have business or professional income (salary and pension don't count).
    const hasBusinessIncome = work.professional + work.businessDigital + work.businessOther > 0;
    return {
      p,
      regime,
      basis,
      age,
      minor: minorInYear(p.birthYear, p.birthMonth, year),
      receiptsYtd,
      receiptsAhead: basis === "none" ? 0 : coming.amount,
      perMonth: coming.perMonth,
      averagedMonths: coming.months,
      payers: [...payers.values()].sort((a, b) => b.amount - a.amount),
      asksPayers: basis !== "none" && [...payers.values()].some((x) => x.work === null) && !Object.values(answers[p.id] ?? {}).some(Boolean),
      otherYtd,
      otherAhead,
      depositInterest,
      foreignSales,
      entries,
      gross,
      booked,
      deductions,
      lessDeductions,
      workIncome,
      passiveIncome,
      allIncome,
      presumptive,
      hasBusinessIncome,
      tds: total("tds"),
      advancePaid: total("advance"),
    };
  });

  // Clubbing: each minor's income other than from their own work goes to the parent with more income. Rent and other
  // income come to the same slab figure in either regime; the ₹1,500 exemption applies in the old regime only.
  const parents = own.filter((o) => o.p.isParent === 1 && !o.minor);
  const clubbedInto = new Map<string, string>();
  const clubbedFrom = new Map<string, { id: string; name: string; income: Income }[]>();
  for (const m of own.filter((o) => o.minor)) {
    const totalOf = (o: (typeof parents)[number]) => incomeTotal(o.lessDeductions(o.allIncome(o.regime), o.regime));
    const target = [...parents].sort((a, b) => totalOf(b) - totalOf(a))[0];
    if (!target) continue;
    const income = m.passiveIncome("new");
    clubbedInto.set(m.p.id, target.p.id);
    if (incomeTotal(income) > 0) clubbedFrom.set(target.p.id, [...(clubbedFrom.get(target.p.id) ?? []), { id: m.p.id, name: m.p.name, income }]);
  }
  const clubbed = (id: string, r: Regime) => (clubbedFrom.get(id) ?? []).map((c) => ({ ...c, income: r === "old" ? lessExemption(c.income, RULES.minorExemption) : c.income }));

  const otherInFor = (id: string): OtherIn[] => (otherInOf.get(id) ?? []).map((r) => ({ category: r.category, amount: rupees(r.minor) })).filter((r) => r.amount >= 1);
  const people: PersonTax[] = own.map((o) => {
    const { p, regime, age } = o;
    const under = (r: Regime) => o.lessDeductions(addIncome(clubbedInto.has(p.id) ? o.workIncome(r) : o.allIncome(r), clubbed(p.id, r).reduce((acc, c) => addIncome(acc, c.income), NO_INCOME)), r);
    const incomeNew = under("new");
    const incomeOld = under("old");
    const taxNew = taxFor(incomeNew, { regime: "new", age });
    const taxOld = taxFor(incomeOld, { regime: "old", age });
    const income = regime === "new" ? incomeNew : incomeOld;
    const tax = regime === "new" ? taxNew : taxOld;
    const person = { regime, age };
    const rooms = {
      normal: roomFor("normal", income, person),
      ltcgEquity: roomFor("ltcgEquity", income, person),
      stcgEquity: roomFor("stcgEquity", income, person),
    };

    const held: HeldGain[] = (lotsOf.get(p.id) ?? []).map((l) => {
      const group = taxGroup({ kind: l.kind, assetClass: l.assetClass, currency: l.instrumentCurrency, taxClass: l.taxClass });
      const longTermFrom = longTermAfter(group, l.acquiredOn);
      return { instrumentId: l.instrumentId, name: l.name, group, acquiredOn: l.acquiredOn, quantity: l.quantity, gain: (l.price * l.fx - l.costPerUnit / 100) * l.quantity, longTerm: longTermFrom !== null && today > longTermFrom, longTermFrom };
    });
    const personLots = held.filter((l): l is HeldGain & LotGain => l.group === "equity" || l.group === "gold");
    let harvestRoom = rooms.ltcgEquity.taxFree;
    let harvestable = 0;
    for (const lot of personLots.filter((l) => l.group === "equity" && l.longTerm && l.gain > 0).sort((a, b) => b.gain - a.gain)) {
      const take = Math.min(lot.gain, harvestRoom);
      harvestable += take;
      harvestRoom -= take;
    }

    const slab = slabIncome(o.gross, regime);
    return {
      id: p.id,
      name: p.name,
      birthYear: p.birthYear,
      birthMonth: p.birthMonth,
      age,
      isParent: p.isParent === 1,
      minor: o.minor,
      clubbedInto: clubbedInto.get(p.id) ?? null,
      clubbedFrom: clubbed(p.id, regime).map((c) => ({ id: c.id, name: c.name, amount: incomeTotal(c.income) })),
      regime,
      regimeSet: p.regime !== null,
      basis: o.basis,
      receiptsYtd: o.receiptsYtd,
      receiptsAhead: o.receiptsAhead,
      perMonth: o.perMonth,
      averagedMonths: o.averagedMonths,
      payers: o.payers,
      asksPayers: o.asksPayers,
      otherYtd: o.otherYtd,
      otherAhead: o.otherAhead,
      depositInterest: o.depositInterest,
      overPresumptiveLimit: slab.booksNeeded,
      gross: o.gross,
      slab,
      deductions: o.deductions,
      booked: o.booked,
      income,
      tax,
      taxNew,
      taxOld,
      lower: taxOld.total < taxNew.total ? "old" : "new",
      paid: { tds: o.tds, advance: o.advancePaid },
      due: Math.max(0, tax.total - o.tds - o.advancePaid),
      advance: advanceTaxPlan(tax.total - o.tds, o.advancePaid, o.presumptive, today, (age ?? 0) >= RULES.seniorAge && !o.hasBusinessIncome),
      entries: o.entries,
      rooms,
      lots: [...personLots].sort((a, b) => b.gain - a.gain),
      held,
      abroad: abroad.has(p.id),
      otherIn: otherInFor(p.id),
      leftOut: leftOutOf({ name: p.name, otherIn: otherInFor(p.id), basis: o.basis, payers: o.payers, foreignSales: o.foreignSales, abroad: abroad.has(p.id), income: incomeTotal(income) }),
      harvestable,
      unrealisedLosses: personLots.filter((l) => l.gain < 0).reduce((s, l) => s + l.gain, 0),
      eligible: !o.minor,
    };
  });
  return { year, today, people };
}

// ── the sheet for a CA ──────────────────────────────────────────────────────────────────────────────────

export interface Sale {
  name: string;
  /** How the gain is taxed: the sheet groups and totals by this. */
  head: "Equity, held over 1 year" | "Equity, held under 1 year" | "Other, long-term" | "At slab rates" | "Crypto";
  acquiredOn: string;
  soldOn: string;
  quantity: number;
  proceeds: number;
  cost: number;
}

export interface TaxSheet {
  person: PersonTax;
  year: TaxYear;
  today: string;
  sales: Sale[];
  /** Bank credits since 1 April by month (rupees). */
  receipts: { month: string; earnings: number; interest: number; dividends: number }[];
  /** Holdings priced in another currency, for the return's foreign-asset part; value in rupees today. */
  foreign: { name: string; quantity: number; value: number }[];
}

function saleHead(g: { kind: string; assetClass: string; instrumentCurrency: string; taxClass: string | null; acquiredOn: string; soldOn: string }): Sale["head"] {
  const heads = { crypto: "Crypto", slab: "At slab rates", equityShort: "Equity, held under 1 year", longExempt: "Equity, held over 1 year", long: "Other, long-term" } as const;
  return heads[gainClass(taxGroup({ kind: g.kind, assetClass: g.assetClass, currency: g.instrumentCurrency, taxClass: g.taxClass }), g.acquiredOn, g.soldOn)];
}

/** One person's year on a page for their CA: the Tax page's figures with the rows behind them. `on` is today, or 31 March of
 * a year that has ended. Null for an unknown person. */
export async function taxSheet(db: D1Database, personId: string, on: string): Promise<TaxSheet | null> {
  const today = on;
  const year = taxYearOf(today);
  const [position, [sales, receipts, foreign]] = await Promise.all([
    taxPosition(db, today),
    db.batch([
      // Part fills of one day's order read as one sale.
      db
        .prepare(
          `SELECT COALESCE(i.name, i.symbol) AS name, g.acquired_on AS acquiredOn, g.sold_on AS soldOn, SUM(g.quantity * o.share) AS quantity,
                  SUM(g.proceeds_minor * o.share) AS proceedsMinor, SUM(g.cost_minor * o.share) AS costMinor,
                  i.kind, i.asset_class AS assetClass, i.currency AS instrumentCurrency, i.tax_class AS taxClass
           FROM realised_gains g JOIN account_owners o ON o.account_id = g.account_id JOIN instruments i ON i.id = g.instrument_id
           WHERE o.person_id = ? AND g.currency = 'INR' AND g.sold_on BETWEEN ? AND ?
           GROUP BY g.instrument_id, g.acquired_on, g.sold_on ORDER BY g.sold_on, name, g.acquired_on`,
        )
        .bind(personId, year.start, year.end),
      db
        .prepare(
          `SELECT substr(t.txn_date, 1, 7) AS month,
                  SUM(CASE WHEN t.category COLLATE NOCASE IN (${sqlList(RECEIPT_CATEGORIES)}) THEN t.amount_minor * o.share ELSE 0 END) AS earnings,
                  SUM(CASE WHEN t.category COLLATE NOCASE = 'Interest' THEN t.amount_minor * o.share ELSE 0 END) AS interest,
                  SUM(CASE WHEN t.category COLLATE NOCASE = 'Dividends' THEN t.amount_minor * o.share ELSE 0 END) AS dividends
           FROM bank_txns t JOIN account_owners o ON o.account_id = t.account_id
           WHERE o.person_id = ? AND t.amount_minor > 0 AND t.transfer_group IS NULL AND t.excluded_from_cash_flow = 0 AND t.txn_date BETWEEN ? AND ?
             AND t.category COLLATE NOCASE IN (${sqlList([...RECEIPT_CATEGORIES, ...OTHER_INCOME_CATEGORIES])})
           GROUP BY month ORDER BY month`,
        )
        .bind(personId, year.start, today),
      db
        .prepare(
          `SELECT COALESCE(i.name, i.symbol) AS name, SUM(h.quantity * o.share) AS quantity, SUM(h.value_inr_paise * o.share) AS valuePaise
           FROM holdings_daily h JOIN account_owners o ON o.account_id = h.account_id JOIN instruments i ON i.id = h.instrument_id
           WHERE o.person_id = ? AND h.as_of = (SELECT MAX(as_of) FROM holdings_daily WHERE as_of <= ?) AND i.currency <> 'INR' AND i.kind <> 'crypto'
           GROUP BY h.instrument_id ORDER BY valuePaise DESC`,
        )
        .bind(personId, today),
    ]) as unknown as Promise<
      [
        D1Result<{ name: string; acquiredOn: string; soldOn: string; quantity: number; proceedsMinor: number; costMinor: number; kind: string; assetClass: string; instrumentCurrency: string; taxClass: string | null }>,
        D1Result<{ month: string; earnings: number; interest: number; dividends: number }>,
        D1Result<{ name: string; quantity: number; valuePaise: number }>,
      ]
    >,
  ]);
  const person = position.people.find((p) => p.id === personId);
  if (!person) return null;
  return {
    person,
    year,
    today,
    sales: sales.results.map((g) => ({ name: g.name, head: saleHead(g), acquiredOn: g.acquiredOn, soldOn: g.soldOn, quantity: g.quantity, proceeds: rupees(g.proceedsMinor), cost: rupees(g.costMinor) })),
    receipts: receipts.results.map((r) => ({ month: r.month, earnings: rupees(r.earnings), interest: rupees(r.interest), dividends: rupees(r.dividends) })),
    foreign: foreign.results.map((f) => ({ name: f.name, quantity: f.quantity, value: rupees(f.valuePaise) })),
  };
}

// ── writes ──────────────────────────────────────────────────────────────────────────────────────────────

const taxProfileInput = z.object({
  personId: z.string().min(1).max(40),
  birthYear: z.number().int().min(1900).max(2100).optional(),
  birthMonth: z.number().int().min(1).max(12).optional(),
  regime: z.enum(["new", "old"]),
  basis: z.enum(["presumptive_professional", "salary", "none"]),
  /** A checkbox: present only when ticked. */
  isParent: z.literal("1").optional(),
});

/** The Tax page's profile form: birth year and month, regime, income from bank credits, parent. Returns rows changed. */
export async function saveTaxProfile(db: D1Database, input: unknown): Promise<number> {
  const p = taxProfileInput.parse(input);
  const result = await db
    .prepare("UPDATE people SET birth_year = ?, birth_month = ?, tax_regime = ?, income_basis = ?, is_parent = ? WHERE id = ?")
    .bind(p.birthYear ?? null, p.birthMonth ?? null, p.regime, p.basis, p.isParent ? 1 : 0, p.personId)
    .run();
  if (result.meta.changes === 0) throw new z.ZodError([{ code: "custom", path: ["personId"], message: "no such person", input: p.personId }]);
  return result.meta.changes;
}

export const ENTRY_KINDS = [...INCOME_KINDS, ...DEDUCTION_KINDS, ...PAYMENT_KINDS] as const;

export const taxEntryInput = z.object({
  personId: z.string().min(1).max(40),
  kind: z.enum(ENTRY_KINDS),
  /** Rupees for the year (income, deduction) or paid (TDS, advance tax). */
  amount: z.number().positive().max(1e10),
  label: z.string().trim().max(60).optional(),
  /** Business only: percent of receipts taken digitally. */
  digitalShare: z.number().min(0).max(100).optional(),
  paidOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

/** One line of income, deduction or tax paid for the tax year `today` is in. Returns its id. */
export async function addTaxEntry(db: D1Database, input: unknown, today = istDate(new Date())): Promise<number> {
  const e = taxEntryInput.parse(input);
  const row = await db
    .prepare("INSERT INTO tax_entries (person_id, tax_year, kind, label, amount_minor, digital_share, paid_on) SELECT id, ?, ?, ?, ?, ?, ? FROM people WHERE id = ? RETURNING id")
    .bind(taxYearOf(today).label, e.kind, e.label ?? null, Math.round(e.amount * 100), e.kind === "business" ? (e.digitalShare ?? 0) / 100 : null, e.paidOn ?? null, e.personId)
    .first<{ id: number }>();
  if (!row) throw new z.ZodError([{ code: "custom", path: ["personId"], message: "no such person", input: e.personId }]);
  return row.id;
}

/** Takes a line off the year (kept, marked removed). Returns whether one was removed. */
export async function removeTaxEntry(db: D1Database, id: number): Promise<boolean> {
  const row = await db.prepare("UPDATE tax_entries SET status = 'removed' WHERE id = ? AND status = 'active' RETURNING id").bind(id).first<{ id: number }>();
  return row !== null;
}

const MOST_PAYERS = 200;
const payerInput = z.object({ personId: z.string().min(1).max(40), payer: z.array(z.string().min(1).max(200)).min(1).max(MOST_PAYERS), work: z.array(z.string().max(200)).max(MOST_PAYERS) });

/** Says which of the payers listed are pay for work; only pay counts as income. */
export async function savePayers(db: D1Database, input: unknown): Promise<void> {
  const p = payerInput.parse(input);
  const now = answersOf(await db.prepare("SELECT value FROM settings WHERE key = ?").bind(PAYERS).first());
  const next = { ...now, [p.personId]: { ...now[p.personId], ...Object.fromEntries(p.payer.map((key) => [key, p.work.includes(key)])) } };
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(PAYERS, JSON.stringify(next), nowIso())
    .run();
}

/** Extra tax this year if all of one holding were sold today, over the people who hold it (one person, or everyone). A
 * minor's gain is worked out on the parent it is taxed with. Null when no units have a buy date. */
export function saleOf(position: TaxPosition, instrumentId: number, personId: string | null): SaleTax | null {
  const sales = position.people.flatMap((p) => {
    const lots = personId === null || p.id === personId ? p.held.filter((l) => l.instrumentId === instrumentId) : [];
    if (lots.length === 0) return [];
    const taxed = position.people.find((x) => x.id === p.clubbedInto) ?? p;
    return [taxIfSold(lots, taxed.income, taxed, position.today)];
  });
  if (sales.length === 0) return null;
  return sales.reduce((a, b) => ({ gain: a.gain + b.gain, tax: a.tax + b.tax, longGain: a.longGain + b.longGain, nextLong: [a.nextLong, b.nextLong].filter((d) => d !== null).sort()[0] ?? null }));
}
