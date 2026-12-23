// Indian income tax for a resident individual, Income-tax Act 2025, with tax year 2026-27's rules (1 Apr 2026 – 31 Mar 2027).
// The year itself rolls over each 1 April (taxYearOf); RULES stay 2026-27's until a Budget changes them.
// Budget 2026 changed no rates. Checked in December 2026 against the Act's sections and the Finance Bill 2026:
// slabs 202(1) · rebate 156 (new regime: slab tax only, 156(3); old regime: not against equity LTCG, 198(7)) ·
// equity STCG 196 · equity LTCG 198 (₹1.25 lakh a year
// tax-free; unused basic exemption reduces both, in either regime) · other LTCG 197 · presumptive income for
// professionals 58(2) (was 44ADA): 50% of receipts, up to ₹75 lakh of receipts when cash is at most 5%;
// advance tax in one instalment by 15 March (408) · clubbing 99: a gift from an adult child to a parent is not
// clubbed and is exempt for them; a gift between spouses is clubbed with the giver.
// ⚠ Old-regime slabs are from the Finance Bill as introduced. Not advice: the Tax page says to confirm with a CA.
// Amounts are rupees.

import { addMonths } from "../lib/dates";

export type Regime = "new" | "old";
type Slabs = readonly (readonly [upTo: number, rate: number])[];

export interface TaxYear {
  label: string;
  start: string;
  end: string;
}

/** The tax year a date falls in: 1 April to 31 March. */
export function taxYearOf(date: string): TaxYear {
  const year = Number(date.slice(0, 4)) - (date.slice(5, 7) < "04" ? 1 : 0);
  return { label: `${year}-${String((year + 1) % 100).padStart(2, "0")}`, start: `${year}-04-01`, end: `${year + 1}-03-31` };
}

export const RULES = {
  newSlabs: [
    [400_000, 0],
    [800_000, 0.05],
    [1_200_000, 0.1],
    [1_600_000, 0.15],
    [2_000_000, 0.2],
    [2_400_000, 0.25],
    [Number.POSITIVE_INFINITY, 0.3],
  ] as Slabs,
  newRebate: { incomeUpTo: 1_200_000, max: 60_000 },
  oldSlabs: {
    under60: [
      [250_000, 0],
      [500_000, 0.05],
      [1_000_000, 0.2],
      [Number.POSITIVE_INFINITY, 0.3],
    ] as Slabs,
    from60: [
      [300_000, 0],
      [500_000, 0.05],
      [1_000_000, 0.2],
      [Number.POSITIVE_INFINITY, 0.3],
    ] as Slabs,
    from80: [
      [500_000, 0],
      [1_000_000, 0.2],
      [Number.POSITIVE_INFINITY, 0.3],
    ] as Slabs,
  },
  oldRebate: { incomeUpTo: 500_000, max: 12_500 },
  cess: 0.04,
  /** Surcharge by total income; on special-rate gains it stops at 15%. */
  surcharge: [
    [5_000_000, 0.1],
    [10_000_000, 0.15],
    [20_000_000, 0.25],
  ] as Slabs,
  specialSurchargeCap: 0.15,
  equityStcgRate: 0.2,
  ltcgRate: 0.125,
  equityLtcgExempt: 125_000,
  /** Listed shares, equity funds and listed gold ETFs turn long-term after 12 months; US stocks and fund units that
   * aren't equity-oriented (overseas and multi-asset FoFs, gold FoFs) after 24. */
  longTermMonths: { listed: 12, unlisted: 24 },
  /** Debt fund units bought before this day keep the older rule: long-term after 24 months, at 12.5%. Later ones are taxed by slab. */
  debtBySlabFrom: "2023-04-01",
  presumptiveShare: 0.5,
  presumptiveReceiptsLimit: 7_500_000,
  /** Presumptive business income (58(2) Sl.1, was 44AD): 6% of receipts taken digitally, 8% of the rest, up to ₹2 crore of
   * turnover (₹3 crore when cash is at most 5%). Work outside the specified professions (small freelance
   * or teaching income, say) is often shown as other income ⚠ (a CA's call). */
  business: { digitalRate: 0.06, otherRate: 0.08, turnoverLimit: 20_000_000, turnoverLimitLowCash: 30_000_000, lowCashShare: 0.05 },
  salaryStandardDeduction: { new: 75_000, old: 50_000 },
  /** Rent: 30% of the annual value is deducted for repairs. */
  rentStandardDeduction: 0.3,
  /** Old regime only: yearly caps (seniors: 60 and over). HRA is typed as the exempt part, so it has none. */
  oldDeductionCaps: { ded_80c: 150_000, ded_nps: 50_000, ded_health: 25_000, ded_health_senior: 50_000, ded_interest: 10_000, ded_interest_senior: 50_000, ded_home_loan: 200_000 },
  /** Crypto and other virtual digital assets: a flat rate on gains, nothing else deducted, losses set off against nothing. */
  vdaRate: 0.3,
  /** A minor child's income clubbed with a parent's (99(1)(c)): this much per child is exempt, in the old regime only. */
  minorExemption: 1_500,
  adultAge: 18,
  seniorAge: 60,
  /** Advance tax is due once the year's tax after TDS reaches this (residents 60 and over with no business income: never). */
  advanceTaxThreshold: 10_000,
  /** Cumulative share due by each date (month-day); presumptive income pays it all by 15 March. */
  advanceTaxSchedule: [
    ["06-15", 0.15],
    ["09-15", 0.45],
    ["12-15", 0.75],
    ["03-15", 1],
  ] as readonly (readonly [string, number])[],
} as const;

export interface Income {
  /** Taxed at slab rates: presumptive or salary income, interest, dividends, debt-fund and short-term non-equity gains. */
  normal: number;
  /** Short-term gains on listed equity (20%). */
  stcgEquity: number;
  /** Long-term gains on listed equity before the ₹1.25 lakh exemption (12.5% above it). */
  ltcgEquity: number;
  /** Other long-term gains: gold ETFs, US stocks (12.5%, no exemption). */
  ltcgOther: number;
  /** Crypto gains (30% flat; losses count as nothing). */
  vda: number;
}

export const NO_INCOME: Income = { normal: 0, stcgEquity: 0, ltcgEquity: 0, ltcgOther: 0, vda: 0 };

export interface Person {
  regime: Regime;
  /** Age on 31 March of the tax year; only the old regime's slabs use it. */
  age: number | null;
}

export interface TaxBreakdown {
  slabTax: number;
  stcgTax: number;
  ltcgTax: number;
  vdaTax: number;
  rebate: number;
  surcharge: number;
  cess: number;
  total: number;
}

function slabTax(income: number, slabs: Slabs): number {
  let tax = 0;
  let from = 0;
  for (const [upTo, rate] of slabs) {
    if (income <= from) break;
    tax += (Math.min(income, upTo) - from) * rate;
    from = upTo;
  }
  return tax;
}

/** All of an income, whatever its rate. */
export const incomeTotal = (i: Income) => i.normal + i.stcgEquity + i.ltcgEquity + i.ltcgOther + i.vda;

export function slabsFor(person: Person): Slabs {
  if (person.regime === "new") return RULES.newSlabs;
  const age = person.age ?? 0;
  return age >= 80 ? RULES.oldSlabs.from80 : age >= 60 ? RULES.oldSlabs.from60 : RULES.oldSlabs.under60;
}

/** Income below which slab tax is nil: the first slab's top. */
export const basicExemption = (person: Person) => (slabsFor(person)[0] as readonly [number, number])[0];

export function taxFor(income: Income, person: Person): TaxBreakdown {
  const slabs = slabsFor(person);
  const normal = Math.max(0, income.normal);
  // A resident's unused basic exemption reduces special-rate gains; used on the 20% ones first.
  let shortfall = Math.max(0, basicExemption(person) - normal);
  const take = (amount: number) => {
    const used = Math.min(shortfall, Math.max(0, amount));
    shortfall -= used;
    return Math.max(0, amount) - used;
  };
  const stcg = take(income.stcgEquity);
  const ltcgEquityTaxable = take(Math.max(0, income.ltcgEquity - RULES.equityLtcgExempt));
  const ltcgOther = take(income.ltcgOther);

  const slab = slabTax(normal, slabs);
  const stcgTax = stcg * RULES.equityStcgRate;
  const ltcgTax = (ltcgEquityTaxable + ltcgOther) * RULES.ltcgRate;
  // Crypto gains: no basic exemption, no rebate, flat rate.
  const vda = Math.max(0, income.vda);
  const vdaTax = vda * RULES.vdaRate;
  const totalIncome = normal + Math.max(0, income.stcgEquity) + Math.max(0, income.ltcgEquity) + Math.max(0, income.ltcgOther) + vda;

  // New regime (156(2)): up to ₹12 lakh the slab tax goes; just over it, all tax on total income is cut to the excess,
  // but the cut never exceeds the slab tax (156(3)). Old regime (156(1)): up to ₹5 lakh, ₹12,500 off the tax on total
  // income other than equity LTCG (198(7)). ⚠ Crypto tax and other LTCG (197) are left out of the old rebate: unconfirmed.
  let rebate = 0;
  if (person.regime === "new") {
    const excess = totalIncome - RULES.newRebate.incomeUpTo;
    rebate = excess <= 0 ? Math.min(slab, RULES.newRebate.max) : Math.min(slab, Math.max(0, slab + stcgTax + ltcgTax + vdaTax - excess));
  } else if (totalIncome <= RULES.oldRebate.incomeUpTo) rebate = Math.min(slab + stcgTax, RULES.oldRebate.max);

  // No rebate past ₹12 lakh, so none where a surcharge starts.
  const rate = RULES.surcharge.reduce((r, [over, s]) => (totalIncome > over ? s : r), 0);
  const surcharge = (slab + vdaTax) * rate + (stcgTax + ltcgTax) * Math.min(rate, RULES.specialSurchargeCap);
  const beforeCess = slab + stcgTax + ltcgTax + vdaTax - rebate + surcharge;
  const cess = beforeCess * RULES.cess;
  return { slabTax: slab, stcgTax, ltcgTax, vdaTax, rebate, surcharge, cess, total: beforeCess + cess };
}

export type IncomeKind = keyof Income;

export interface Room {
  /** Extra income of this kind that adds no tax this year (capped at `cap`). */
  taxFree: number;
  /** Tax on each further rupee just past that room, cess included. */
  rateAfter: number;
  /** Just past the room a rebate is being lost, so tax jumps (old regime) or takes every further rupee (new). */
  cliff: boolean;
}

const ROOM_CAP = 10_000_000;
const STEP = 1_000;
/** Extra tax under this counts as none, so a one-off (a small short-term gain losing the basic exemption) doesn't end the room. */
const ROOM_TOLERANCE = 1_000;
/** Income over which such a one-off phases in (the gain is taxed as the exemption runs out). */
const JUMP_SETTLE = 10_000;
/** Over the first JUMP_SETTLE past the room, tax at this rate or more is a rebate being lost, not a slab rate. */
const CLIFF_RATE = 0.5;

/** How much more of one kind of income a person can have this year tax-free, and the rate after that. */
export function roomFor(kind: IncomeKind, base: Income, person: Person, cap = ROOM_CAP): Room {
  const baseTax = taxFor(base, person).total;
  const extraTax = (extra: number) => taxFor({ ...base, [kind]: base[kind] + extra }, person).total - baseTax;
  const probe = 100_000;
  // Tax never falls as income rises, so the room is the last point adding no more than `allowed` tax.
  const lastUnder = (allowed: number) => {
    if (extraTax(cap) <= allowed) return cap;
    let lo = 0;
    let hi = cap;
    while (hi - lo > STEP) {
      const mid = Math.floor((lo + hi) / 2);
      if (extraTax(mid) <= allowed) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  let room = lastUnder(0.5);
  // A small one-off with no rate after it (a short-term gain losing the basic exemption) doesn't end the room.
  const jump = extraTax(room + JUMP_SETTLE);
  if (room < cap && jump < ROOM_TOLERANCE && extraTax(room + JUMP_SETTLE + probe) - jump < 0.5) room = lastUnder(jump + 0.5);
  if (room >= cap) return { taxFree: cap, rateAfter: 0, cliff: false };
  const atRoom = extraTax(room);
  return { taxFree: room, rateAfter: (extraTax(room + probe) - atRoom) / probe, cliff: (extraTax(room + JUMP_SETTLE) - atRoom) / JUMP_SETTLE >= CLIFF_RATE };
}


/** Presumptive income for a professional: half the receipts; null once receipts pass the limit. */
export const presumptiveIncome = (receipts: number) => (receipts > RULES.presumptiveReceiptsLimit ? null : receipts * RULES.presumptiveShare);

// ── income typed in, deductions, tax paid ────────────────────────────────────────────────────────────────

export const INCOME_KINDS = ["salary", "professional", "business", "rent", "other"] as const;
export const DEDUCTION_KINDS = ["ded_80c", "ded_nps", "ded_health", "ded_health_parents", "ded_interest", "ded_hra", "ded_home_loan"] as const;
export const PAYMENT_KINDS = ["tds", "advance"] as const;
export type IncomeLineKind = (typeof INCOME_KINDS)[number];
export type DeductionKind = (typeof DEDUCTION_KINDS)[number];
export type EntryKind = IncomeLineKind | DeductionKind | (typeof PAYMENT_KINDS)[number];

/** A person's gross income for the year by head, in rupees. */
export interface GrossIncome {
  salary: number;
  /** Professional receipts: bank credits from payers confirmed as work, for a presumptive professional, plus any typed in. */
  professional: number;
  businessDigital: number;
  businessOther: number;
  /** Rent received in the year. */
  rent: number;
  /** Other sources at slab rates: interest, dividends, small side income, debt-fund gains. */
  other: number;
}

export const NO_GROSS: GrossIncome = { salary: 0, professional: 0, businessDigital: 0, businessOther: 0, rent: 0, other: 0 };

export interface SlabIncome {
  salary: number;
  professional: number;
  business: number;
  rent: number;
  other: number;
  total: number;
  /** Over a presumptive limit: income is what the books show, so this figure is an upper bound. */
  booksNeeded: boolean;
}

/** Taxable slab income from gross income, by head, under a regime (before old-regime deductions). */
export function slabIncome(g: GrossIncome, regime: Regime): SlabIncome {
  const salary = g.salary > 0 ? Math.max(0, g.salary - RULES.salaryStandardDeduction[regime]) : 0;
  const presumptive = presumptiveIncome(g.professional);
  const professional = presumptive ?? g.professional;
  const turnover = g.businessDigital + g.businessOther;
  const lowCash = turnover > 0 && g.businessOther / turnover <= RULES.business.lowCashShare;
  const businessPresumptive = turnover <= (lowCash ? RULES.business.turnoverLimitLowCash : RULES.business.turnoverLimit);
  const business = businessPresumptive ? g.businessDigital * RULES.business.digitalRate + g.businessOther * RULES.business.otherRate : turnover;
  const rent = g.rent * (1 - RULES.rentStandardDeduction);
  const other = Math.max(0, g.other);
  return { salary, professional, business, rent, other, total: salary + professional + business + rent + other, booksNeeded: presumptive === null || !businessPresumptive };
}

/** Old-regime deductions after each cap; `parentSenior` lifts the parents' health cover cap. */
export function oldRegimeDeductions(amounts: Partial<Record<DeductionKind, number>>, age: number | null, parentSenior: boolean): number {
  const caps = RULES.oldDeductionCaps;
  const senior = (age ?? 0) >= RULES.seniorAge;
  const capOf: Record<DeductionKind, number> = {
    ded_80c: caps.ded_80c,
    ded_nps: caps.ded_nps,
    ded_health: senior ? caps.ded_health_senior : caps.ded_health,
    ded_health_parents: parentSenior ? caps.ded_health_senior : caps.ded_health,
    ded_interest: senior ? caps.ded_interest_senior : caps.ded_interest,
    ded_hra: Number.POSITIVE_INFINITY,
    ded_home_loan: caps.ded_home_loan,
  };
  return DEDUCTION_KINDS.reduce((sum, k) => sum + Math.min(Math.max(0, amounts[k] ?? 0), capOf[k]), 0);
}

export interface AdvanceTaxPlan {
  /** Tax after TDS reaches the threshold. */
  required: boolean;
  /** The next instalment date in the year and what should be paid by then in all; null once 15 March has passed. */
  next: { date: string; byThen: number } | null;
}

/** When advance tax is due: one instalment by 15 March for presumptive income, otherwise four. `exempt`: a resident 60 or
 * over with no business income. */
export function advanceTaxPlan(taxAfterTds: number, advancePaid: number, presumptive: boolean, today: string, exempt = false): AdvanceTaxPlan {
  const required = !exempt && taxAfterTds >= RULES.advanceTaxThreshold;
  if (!required) return { required, next: null };
  const year = taxYearOf(today);
  const startYear = year.start.slice(0, 4);
  const endYear = year.end.slice(0, 4);
  const schedule = presumptive ? RULES.advanceTaxSchedule.filter(([, share]) => share === 1) : RULES.advanceTaxSchedule;
  for (const [monthDay, share] of schedule) {
    const date = `${monthDay.startsWith("03") ? endYear : startYear}-${monthDay}`;
    if (date >= today) return { required, next: { date, byThen: Math.max(0, taxAfterTds * share - advancePaid) } };
  }
  return { required, next: null };
}

/** Age on 31 March of the tax year from a birth year and month (month unknown: counted as born in January). */
export function ageAtYearEnd(birthYear: number | null, birthMonth: number | null, year: TaxYear): number | null {
  if (!birthYear) return null;
  const [y, m] = year.end.split("-").map(Number) as [number, number];
  return y - birthYear - ((birthMonth ?? 1) > m ? 1 : 0);
}

/** Whether a person is a minor at any point in the tax year (their income is then clubbed with a parent's). */
export function minorInYear(birthYear: number | null, birthMonth: number | null, year: TaxYear): boolean {
  if (!birthYear) return false;
  const eighteenth = `${birthYear + RULES.adultAge}-${String(birthMonth ?? 1).padStart(2, "0")}-01`;
  return eighteenth > year.start;
}

// ── capital losses ──────────────────────────────────────────────────────────────────────────────────────

/** A year's capital gains by how they are taxed (losses negative): at slab rates, listed-equity short-term, long-term,
 * and long-term with the yearly listed-equity exemption. */
export type GainClass = "slab" | "equityShort" | "long" | "longExempt";
export type Gains = Record<GainClass, number>;

export interface CarriedLoss {
  fy: number;
  amount: number;
}

/** A year's losses by term, as positive amounts. */
export const lossesOf = (g: Gains) => ({ short: Math.max(0, -g.slab) + Math.max(0, -g.equityShort), long: Math.max(0, -g.long) + Math.max(0, -g.longExempt) });

/** Use losses (in pool order) against `gain`; returns what is left of the gain. */
function setOff(gain: number, pool: CarriedLoss[]): number {
  for (const loss of pool) {
    if (gain <= 0) break;
    const used = Math.min(gain, loss.amount);
    loss.amount -= used;
    gain -= used;
  }
  return gain;
}

/** What is left of each gain once losses are set off: long-term losses against long-term gains only, short-term losses
 * against any gain, highest `rate` first (never against other income). The pools keep what is left of the losses. */
export function setOffLosses(gains: Gains, rate: Gains, shortPool: CarriedLoss[], longPool: CarriedLoss[]): Gains {
  const left: Gains = { slab: Math.max(0, gains.slab), equityShort: Math.max(0, gains.equityShort), long: Math.max(0, gains.long), longExempt: Math.max(0, gains.longExempt) };
  left.long = setOff(left.long, longPool);
  left.longExempt = setOff(left.longExempt, longPool);
  const byRate = (["slab", "equityShort", "long", "longExempt"] as const).slice().sort((a, b) => rate[b] - rate[a] || (a === "longExempt" ? 1 : b === "longExempt" ? -1 : 0));
  for (const cls of byRate) left[cls] = setOff(left[cls], shortPool);
  return left;
}

// ── work pay: who pays, and what the rest of the year may bring ─────────────────────────────────────────

/** A payer, whatever its bank text looks like that day: its words, without numbers, masks and short codes, each cut to
 * the length banks cut them to ("ybp-XX803-ACMECORPOR" and "ACMECORPORATION H" are one payer). */
export const payerKey = (text: string): string => (text.toLowerCase().match(/[a-z]{4,}/g) ?? [text.toLowerCase().trim()]).map((w) => w.slice(0, 8)).join(" ");

/** At least this many full months are averaged for what is still to come. */
const PAY_MONTHS = 3;

/** The first of the months averaged: those of this tax year, or the last few when it has only begun. */
export const payMonthsFrom = (today: string): string => {
  const recent = addMonths(`${today.slice(0, 7)}-01`, -PAY_MONTHS);
  const start = taxYearOf(today).start;
  return recent < start ? recent : start;
};

/** What may still come in by 31 March: the average full month, for the months left and what is missing of this one. */
export function stillToCome(byMonth: ReadonlyMap<string, number>, today: string): { amount: number; perMonth: number; months: number } {
  const year = taxYearOf(today);
  const now = today.slice(0, 7);
  const full: string[] = [];
  for (let d = payMonthsFrom(today); d.slice(0, 7) < now; d = addMonths(d, 1)) full.push(d.slice(0, 7));
  const perMonth = full.reduce((s, m) => s + (byMonth.get(m) ?? 0), 0) / full.length;
  if (today >= year.end) return { amount: 0, perMonth, months: full.length };
  const left = (Number(year.end.slice(0, 4)) - Number(now.slice(0, 4))) * 12 + 3 - Number(now.slice(5, 7));
  return { amount: perMonth * left + Math.max(0, perMonth - (byMonth.get(now) ?? 0)), perMonth, months: full.length };
}

// ── selling a holding ───────────────────────────────────────────────────────────────────────────────────

export type TaxGroup = "equity" | "gold" | "foreign" | "other" | "crypto" | "debt";

export const longTermAfter = (group: TaxGroup, acquiredOn: string): string | null => {
  if (group === "crypto" || (group === "debt" && acquiredOn >= RULES.debtBySlabFrom)) return null;
  return addMonths(acquiredOn, group === "equity" || group === "gold" ? RULES.longTermMonths.listed : RULES.longTermMonths.unlisted);
};

/** How a gain is taxed: by what it is and how long it was held. */
export function gainClass(group: TaxGroup, acquiredOn: string, soldOn: string): GainClass | "crypto" {
  if (group === "crypto") return "crypto";
  const turns = longTermAfter(group, acquiredOn);
  if (turns === null || soldOn <= turns) return group === "equity" ? "equityShort" : "slab";
  return group === "equity" ? "longExempt" : "long";
}

export interface SaleTax {
  gain: number;
  tax: number;
  /** Gain on units past the long-term line, and the day the next ones reach it. */
  longGain: number;
  nextLong: string | null;
}

/** The extra tax this year if these units were sold today, on top of everything else the person has. */
export function taxIfSold(lots: readonly { gain: number; group: TaxGroup; acquiredOn: string }[], income: Income, person: Person, today: string): SaleTax {
  const gains: Gains = { slab: 0, equityShort: 0, long: 0, longExempt: 0 };
  let vda = 0;
  for (const l of lots) {
    const cls = gainClass(l.group, l.acquiredOn, today);
    if (cls === "crypto") vda += Math.max(0, l.gain);
    else gains[cls] += l.gain;
  }
  const losses = lossesOf(gains);
  const left = setOffLosses(gains, { slab: RULES.newSlabs.at(-1)![1], equityShort: RULES.equityStcgRate, long: RULES.ltcgRate, longExempt: RULES.ltcgRate }, [{ fy: 0, amount: losses.short }], [{ fy: 0, amount: losses.long }]);
  const after: Income = { normal: income.normal + left.slab, stcgEquity: income.stcgEquity + left.equityShort, ltcgEquity: income.ltcgEquity + left.longExempt, ltcgOther: income.ltcgOther + left.long, vda: income.vda + vda };
  const turns = lots.flatMap((l) => longTermAfter(l.group, l.acquiredOn) ?? []).filter((d) => d >= today).sort();
  return { gain: lots.reduce((s, l) => s + l.gain, 0), tax: Math.max(0, taxFor(after, person).total - taxFor(income, person).total), longGain: gains.long + gains.longExempt, nextLong: turns[0] ?? null };
}
