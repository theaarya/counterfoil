// What counterfoil suggests: To do cards, the checkup, the week in figures, and one word per holding. Pure functions
// over facts the routes read. Every threshold below is a named constant with the evidence behind it; rules the
// rule lab rejected (rules/README.md) are not here: no market timing, no moving-average or rotation rules, and a
// fund trailing its index is shown, not acted on. counterfoil describes; the person decides.

import { RULES, taxYearOf } from "./tax";

/** Gains booked tax-free up to each person's room are worth about this much tax later (long-term rate, cess included). */
const LTCG_RATE = RULES.ltcgRate * (1 + RULES.cess);
/** Below this the harvest saves too little to be worth a sale and a buy (13% of ₹10,000 is ₹1,300). */
export const HARVEST_MIN = 10_000;
/** The harvest card shows from 1 January to 31 March: the lab harvested each March; January gives time to act. */
const HARVEST_FROM_MONTH = 1;
const HARVEST_TO_MONTH = 3;
export const DUES_DAYS = 90;
/** Idle cash is shown only past this amount and when a deposit pays at least this much more a year. */
export const IDLE_MIN = 50_000;
export const IDLE_MIN_GAP = 0.01;
/** One stock above this share of investments counts as concentrated. */
export const SINGLE_STOCK_MAX = 0.1;
/** An index fund trailing its index by more than its fee plus this (a year) is tracking poorly. */
export const TRACKING_SLACK = 0.005;
/** When a fund's fee isn't known, an index fund trailing by more than this a year is tracking poorly. */
export const TRACKING_GAP_NO_FEE = 0.01;
/** Active funds: beating the index in at least this share of 3-year windows reads as "usually beats". */
export const BEAT_SHARE = 0.5;
/** Target mix: new money goes to the sleeve furthest below target once one is this far off (points of the mix). */
export const STEER_GAP = 0.02;
/** Target mix: selling back is suggested only past this drift, checked once a year in April (lab: Vanguard's 5% band). */
export const SELL_BACK_GAP = 0.05;
const SELL_BACK_MONTH = 4;

export type Word = "continue" | "watch" | "review" | "pause_sip" | "exit" | "none";

export const WORDS: Record<Word, { label: string; meaning: string }> = {
  continue: { label: "Continue", meaning: "every check passes" },
  watch: { label: "Watch", meaning: "one check is weak; nothing to do yet" },
  review: { label: "Review", meaning: "a check fails; open it for the step and its tax" },
  pause_sip: { label: "Pause SIP", meaning: "stop new money, keep the units" },
  exit: { label: "Exit", meaning: "sell, once tax and exit load allow" },
  none: { label: "No verdict", meaning: "too little history, or no tested rule" },
};

export type CardKind = "Tax" | "Cash" | "Fund" | "Mix";

export interface Card {
  /** Stable for one occurrence: done, snoozed and dismissed are kept against it. */
  id: string;
  kind: CardKind;
  /** Whose card it is; empty for the whole family. */
  personIds: string[];
  /** Rupees a year (or once, for tax), for ranking; null when the gain can't be put in rupees. */
  impact: number | null;
  impactLabel: string | null;
  title: string;
  because: string;
  rule: string;
  cost: string;
  changes: string;
  evidence: string;
  data: string;
  /** Where the step is taken, when it needs a page of its own. */
  href: string | null;
}

export interface Check {
  key: string;
  label: string;
  /** null: not known yet. */
  pass: boolean | null;
  value: string;
  target: string;
  href: string;
}

export interface Verdict {
  word: Word;
  reason: string;
}

// ── inputs ──────────────────────────────────────────────────────────────────────────────────────────────

export interface PersonFact {
  id: string;
  name: string;
  /** 18 or over with a birth year: a minor's gains are a parent's income. */
  eligible: boolean;
  /** Long-term equity gain that could be booked this tax year without tax (rupees). */
  harvestable: number;
}

export interface HoldingFact {
  instrumentId: number;
  name: string;
  kind: string;
  assetClass: string;
  currency: string;
  /** Rupees, at the chosen person's share. */
  value: number;
  /** What it cost, the same way. */
  cost?: number;
  /** From the fund scorecard; null when there is none. */
  fund: FundFact | null;
}

export interface FundFact {
  plan: "direct" | "regular" | null;
  category: string | null;
  expenseRatio: number | null;
  return1y: number | null;
  /** The index's 1-year total return (INDmoney's TRI), else an index fund on the same index. */
  index1y: number | null;
  indexName: string | null;
  beatShare: number | null;
  windows: number | null;
}

export type Sleeve = "india" | "us" | "gold" | "debt";
export const SLEEVES: Record<Sleeve, string> = { india: "India equity", us: "US equity", gold: "Gold", debt: "Debt" };
export type Mix = Record<Sleeve, number>;

export interface AdviceFacts {
  today: string;
  asOf: string;
  /** One person's view, or null for the family's. */
  personId: string | null;
  people: PersonFact[];
  /** INR savings balances in the view (rupees). */
  savings: number;
  /** A usual month's living costs (rupees), null without history. */
  monthlySpend: number | null;
  /** Bills due within DUES_DAYS (rupees). */
  duesSoon: number;
  /** Months of spending to keep in savings before the rest counts as idle (Settings). */
  keepMonths: number;
  /** The most one share may be of all investments (Settings); SINGLE_STOCK_MAX when not given. */
  maxShare?: number;
  /** RBI's savings deposit rate and the low end of banks' 1-year deposit rates, as fractions. */
  savingsRate: number | null;
  depositRate: number | null;
  ratesAsOf: string | null;
  /** Cash and deposits that can be reached in days (rupees). */
  liquid: number;
  holdings: HoldingFact[];
  policies: { kind: string }[];
  target: Mix | null;
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────

const rs = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const pts = (x: number) => `${(x * 100).toFixed(1)}%`;
const monthOf = (d: string) => Number(d.slice(5, 7));
const shortName = (name: string) => name.replace(/\s*[-–]\s*(direct|regular)\b.*$/i, "").replace(/\s+(direct|regular)\s+(plan\s+)?(growth|idcw).*$/i, "");

/** Index funds and ETFs: judged on how closely they track their index, not on beating it. */
export const isIndexFund = (kind: string, name: string, category: string | null) => kind === "etf" || /\bindex\b/i.test(category ?? "") || /\b(index|nifty|sensex|etf)\b/i.test(name);

/** How far an index fund's return falls short of its index before it counts as tracking poorly (a fraction). */
export const trackingAllowance = (expenseRatio: number | null) => (expenseRatio === null ? TRACKING_GAP_NO_FEE : expenseRatio / 100 + TRACKING_SLACK);

/** The sleeve a holding counts in for the target mix; null for crypto and anything outside the mix. */
export function sleeveOf(h: Pick<HoldingFact, "kind" | "assetClass" | "currency">): Sleeve | null {
  if (h.kind === "crypto" || h.assetClass === "crypto") return null;
  if (h.assetClass === "gold") return "gold";
  if (h.assetClass === "debt") return "debt";
  if (h.assetClass === "equity") return h.currency === "INR" ? "india" : "us";
  return null;
}

export function currentMix(holdings: readonly HoldingFact[]): { mix: Mix; total: number } {
  const mix: Mix = { india: 0, us: 0, gold: 0, debt: 0 };
  for (const h of holdings) {
    const s = sleeveOf(h);
    if (s) mix[s] += h.value;
  }
  const total = mix.india + mix.us + mix.gold + mix.debt;
  if (total > 0) for (const k of Object.keys(mix) as Sleeve[]) mix[k] /= total;
  return { mix, total };
}

const investedTotal = (holdings: readonly HoldingFact[]) => holdings.reduce((s, h) => s + Math.max(0, h.value), 0);

/** Savings above the months set to be kept there and the bills due soon: what could earn a deposit's rate instead. Null without enough months to tell. */
export const idleCash = (f: Pick<AdviceFacts, "savings" | "monthlySpend" | "duesSoon" | "keepMonths">): number | null =>
  f.monthlySpend === null ? null : Math.max(0, f.savings - f.keepMonths * f.monthlySpend - f.duesSoon);

// ── one word per holding ────────────────────────────────────────────────────────────────────────────────

/** A fund's plan: its record's, else what its own name says. */
export const planOf = (h: Pick<HoldingFact, "kind" | "name" | "fund">): "direct" | "regular" | null =>
  h.fund?.plan ?? (h.kind !== "mf" ? null : /\bdirect\b/i.test(h.name) ? "direct" : /\bregular\b/i.test(h.name) ? "regular" : null);

export function verdictFor(h: HoldingFact, investments: number, maxShare = SINGLE_STOCK_MAX): Verdict {
  const share = investments > 0 ? h.value / investments : 0;
  if (h.kind === "mf" || h.kind === "etf") {
    const f = h.fund;
    if (planOf(h) === "regular") return { word: "review", reason: "regular plan: a distributor fee every year; the direct plan of the same fund costs less" };
    // Two causes, said apart: an ETF can have years of prices and still no scorecard row.
    if (!f) return { word: "none", reason: "no fund figures to check yet" };
    if (f.return1y === null) return { word: "none", reason: "under a year of prices" };
    if (isIndexFund(h.kind, h.name, f.category)) {
      if (f.index1y === null) return { word: "none", reason: "no index figures to compare with" };
      const gap = f.return1y - f.index1y;
      const allowed = trackingAllowance(f.expenseRatio);
      if (gap < -allowed) return { word: "watch", reason: `trails its index by ${pts(-gap)} over a year, more than its fee explains` };
      return { word: "continue", reason: `tracks its index: ${gap >= 0 ? "+" : "−"}${pts(Math.abs(gap))} over a year${f.expenseRatio === null ? "" : `, fee ${f.expenseRatio.toFixed(2)}%`}` };
    }
    if (f.beatShare === null || !f.windows) return { word: "none", reason: "under 3 years of history against its index" };
    // A share, not "X of N": the share is of the windows the index fund covers, which can be fewer than `windows`.
    const beat = `${Math.round(f.beatShare * 100)}%`;
    if (f.beatShare < BEAT_SHARE) return { word: "watch", reason: `beat its index in ${beat} of 3-year periods; past trailing didn't predict future trailing, so nothing to do yet` };
    return { word: "continue", reason: `beat its index in ${beat} of 3-year periods` };
  }
  if (h.kind === "crypto" || h.assetClass === "crypto") return { word: "none", reason: "no tested rule for crypto" };
  if (share > maxShare) return { word: "watch", reason: `${pts(share)} of investments in one stock` };
  return { word: "none", reason: "no tested rule for single stocks" };
}

// ── To do cards ─────────────────────────────────────────────────────────────────────────────────────────

export function cards(f: AdviceFacts): Card[] {
  const out: Card[] = [];
  const month = monthOf(f.today);

  if (month >= HARVEST_FROM_MONTH && month <= HARVEST_TO_MONTH) {
    for (const p of f.people.filter((x) => x.eligible && x.harvestable >= HARVEST_MIN)) {
      out.push({
        id: `harvest:${p.id}:${taxYearOf(f.today).label}`,
        kind: "Tax",
        personIds: [p.id],
        impact: p.harvestable * LTCG_RATE,
        impactLabel: `${rs(p.harvestable * LTCG_RATE)} less tax later`,
        title: `${p.name}: book ${rs(p.harvestable)} of gains tax-free before 31 March`,
        because: `${p.name} has ${rs(p.harvestable)} of long-term equity gains that fit in this year's tax-free room.`,
        rule: "Gains harvest: sell and buy back equity lots held over 12 months, up to the year's unused tax-free room",
        cost: `Brokerage and STT only. The buy price resets higher, so future tax falls by 12.5% plus cess of ${rs(p.harvestable)}`,
        changes: "Other gains this year use up the room first",
        evidence: "Rule lab: +1.4% to +1.6% after tax over 2007–2026 (rules/reports/harvest.md); Income-tax Act's yearly ₹1.25 lakh long-term equity exemption",
        data: `Lots and prices of ${f.asOf}`,
        href: "/tax",
      });
    }
  }

  const idle = idleCash(f);
  if (idle !== null && f.savingsRate !== null && f.depositRate !== null) {
    const gap = f.depositRate - f.savingsRate;
    if (idle >= IDLE_MIN && gap >= IDLE_MIN_GAP) {
      out.push({
        id: f.personId ? `idle:${f.personId}:${f.today.slice(0, 7)}` : `idle:${f.today.slice(0, 7)}`,
        kind: "Cash",
        personIds: [],
        impact: idle * gap,
        impactLabel: `+${rs(idle * gap)} a year`,
        title: `${rs(idle)} is sitting idle in savings`,
        because: `Savings earn about ${pts(f.savingsRate)}; a bank deposit pays ${pts(f.depositRate)} or more today.`,
        rule: `Idle cash: savings above ${f.keepMonths} months of spending plus bills due in the next ${DUES_DAYS} days`,
        cost: "Nothing to move it. Interest is taxed at each holder's slab rate; Tax shows whose name keeps most",
        changes: `Spending or bills go up, or the rate gap falls below ${pts(IDLE_MIN_GAP)}`,
        evidence: "Arithmetic: amount × rate gap; rates from RBI's current rates",
        data: `Balances of ${f.asOf}${f.ratesAsOf ? ` · RBI rates ${f.ratesAsOf}` : ""}`,
        href: "/markets#rates",
      });
    }
  }

  for (const h of f.holdings) {
    if (planOf(h) === "regular") {
      out.push({
        id: `regular:${h.instrumentId}`,
        kind: "Fund",
        personIds: [],
        impact: null,
        impactLabel: "lower fee every year",
        title: `${shortName(h.name)}: send new money to its direct plan`,
        because: "The regular plan pays a distributor fee out of the fund every year; the direct plan holds the same shares for less.",
        rule: "Fees: a regular plan when a direct plan of the same fund exists",
        cost: "₹0 to redirect new money. Switching the units held is a sale: wait until they are long-term and inside the tax-free room",
        changes: "Never: the fee gap stays as long as the units stay in the regular plan",
        evidence: "Morningstar: lower fees are the most reliable predictor of better fund returns; SEBI requires a direct plan for every scheme",
        data: `Scheme name from AMFI · value of ${f.asOf}`,
        href: `/wealth/${h.instrumentId}`,
      });
    }
  }

  // The target mix is the family's: one person's holdings alone are not measured against it.
  if (f.target && f.personId === null) {
    const { mix, total } = currentMix(f.holdings);
    if (total > 0) {
      const gaps = (Object.keys(SLEEVES) as Sleeve[]).map((s) => ({ s, gap: f.target![s] - mix[s] })).sort((a, b) => b.gap - a.gap);
      const under = gaps[0]!;
      const over = gaps[gaps.length - 1]!;
      if (month === SELL_BACK_MONTH && -over.gap >= SELL_BACK_GAP) {
        out.push({
          id: `sellback:${taxYearOf(f.today).label}`,
          kind: "Mix",
          personIds: [],
          impact: null,
          impactLabel: "back to your mix",
          title: `${SLEEVES[over.s]} is ${pts(-over.gap)} over your target: move the extra to ${SLEEVES[under.s]}`,
          because: `Your mix has drifted past ${pts(SELL_BACK_GAP)}, the yearly sell-back band.`,
          rule: `Target mix: once a year in April, sell back a sleeve more than ${pts(SELL_BACK_GAP)} over target`,
          cost: "A sale: sell lots inside the tax-free room first; Tax shows each person's room",
          changes: "New money brings the mix back inside the band first",
          evidence: "Rule lab: +1.7%, sold only 3 times in 19 years (rules/reports/allocation.md); Vanguard: annual check with a 5% band",
          data: `Holdings of ${f.asOf}`,
          href: "/wealth/mix",
        });
      } else if (under.gap >= STEER_GAP) {
        out.push({
          id: `steer:${f.today.slice(0, 7)}`,
          kind: "Mix",
          personIds: [],
          impact: null,
          impactLabel: "keeps your mix",
          title: `Put this month's new money into ${SLEEVES[under.s]}`,
          because: `${SLEEVES[under.s]} is ${pts(under.gap)} below your target mix.`,
          rule: `Target mix: new money goes to the sleeve furthest below target once one is ${pts(STEER_GAP)} off`,
          cost: "₹0: nothing is sold",
          changes: "The sleeve is back within its band",
          evidence: "Rule lab: steering new money to a fixed mix is the base the other rules failed to beat (rules/reports/allocation.md)",
          data: `Holdings of ${f.asOf}`,
          href: "/wealth/mix",
        });
      }
    }
  }

  return out.sort((a, b) => (b.impact ?? -1) - (a.impact ?? -1));
}

// ── checkup ─────────────────────────────────────────────────────────────────────────────────────────────

export function checkup(f: AdviceFacts): Check[] {
  const investments = investedTotal(f.holdings);
  const months = f.monthlySpend && f.monthlySpend > 0 ? f.liquid / f.monthlySpend : null;
  const idle = idleCash(f);
  const maxShare = f.maxShare ?? SINGLE_STOCK_MAX;
  const regular = f.holdings.filter((h) => planOf(h) === "regular").length;
  const stocks = f.holdings.filter((h) => h.kind === "stock");
  const top = stocks.reduce<HoldingFact | null>((m, h) => (m && m.value >= h.value ? m : h), null);
  const topShare = top && investments > 0 ? top.value / investments : 0;
  const has = (re: RegExp) => f.policies.some((p) => re.test(p.kind));
  const { mix, total } = currentMix(f.holdings);
  const drift = f.target && f.personId === null && total > 0 ? Math.max(...(Object.keys(SLEEVES) as Sleeve[]).map((s) => Math.abs(f.target![s] - mix[s]))) : null;
  return [
    { key: "emergency", label: "Emergency fund", pass: months === null ? null : months >= f.keepMonths, value: months === null ? "no spending history" : `${months.toFixed(1)} months`, target: f.monthlySpend ? `${f.keepMonths} months of ${rs(f.monthlySpend)}` : `${f.keepMonths} months`, href: "/cash/bank" },
    { key: "idle", label: "Idle cash", pass: idle === null ? null : idle < IDLE_MIN, value: idle === null ? "no spending history" : idle < IDLE_MIN ? "none" : rs(idle), target: `under ${rs(IDLE_MIN)} past ${f.keepMonths} months of spending`, href: "/cash/bank" },
    { key: "fees", label: "Fees", pass: regular === 0, value: regular === 0 ? "all direct plans" : `${regular} regular plan${regular === 1 ? "" : "s"}`, target: "direct plans", href: "/wealth#holdings" },
    { key: "spread", label: "Spread", pass: top ? topShare <= maxShare : true, value: top ? `top stock ${pts(topShare)}` : "no single stocks", target: `under ${pts(maxShare)}`, href: "/wealth#holdings" },
    { key: "health", label: "Health cover", pass: has(/health|medical|floater/i), value: has(/health|medical|floater/i) ? "recorded" : "none recorded", target: "a policy", href: "/wealth/insurance" },
    { key: "life", label: "Life cover", pass: has(/life|term/i), value: has(/life|term/i) ? "recorded" : "none recorded", target: "a policy", href: "/wealth/insurance" },
    { key: "mix", label: "Target mix", pass: drift === null ? null : drift < SELL_BACK_GAP, value: drift === null ? (f.personId !== null ? "family-wide" : f.target ? "no holdings" : "not set") : `drift ${pts(drift)}`, target: f.target ? `within ${pts(SELL_BACK_GAP)}` : "set one", href: "/wealth/mix" },
  ];
}

// ── what changed: since last night, and over the week ───────────────────────────────────────────────────

export interface PeriodFacts {
  /** The valuation dates compared; `from` is the nearest one stored on or before the date asked for. */
  from: string;
  to: string;
  /** Net worth now and then (rupees); null without a row that old. */
  netWorth: number | null;
  netWorthBefore: number | null;
  earned: number;
  spent: number;
  /** Loans, a flat, PPF and the like first recorded in this time: new to Counterfoil, not a gain or a loss. */
  added: number;
  /** Market move of what was held then, and its value then (rupees). */
  marketMove: number;
  heldBefore: number;
  /** Units that came or went, less the money for them: below zero while money is on its way, above it when units arrive that were paid for before. */
  settling: number;
  /** Lent, borrowed, paid back and refunded, in less out. */
  loans: number;
  /** To (−) or from (+) an own account that isn't here, such as the bank's sweep deposit. */
  own: number;
  nifty: number | null;
  niftyBefore: number | null;
  moves: { name: string; move: number }[];
  dividends: number;
}

export interface Period {
  from: string;
  to: string;
  change: number | null;
  /** How far the prices of what was held moved. */
  prices: number;
  earned: number;
  spent: number;
  added: number;
  settling: number;
  loans: number;
  own: number;
  /** What the lines above don't explain (gold at home, deposit interest, old rows that came late, an account added); null without a change. */
  other: number | null;
  investments: number | null;
  nifty: number | null;
  moves: { name: string; move: number }[];
}

export function periodOf(w: PeriodFacts): Period {
  const change = w.netWorth !== null && w.netWorthBefore !== null ? w.netWorth - w.netWorthBefore : null;
  return {
    from: w.from,
    to: w.to,
    change,
    prices: w.marketMove,
    earned: w.earned,
    spent: w.spent,
    added: w.added,
    settling: w.settling,
    loans: w.loans,
    own: w.own,
    other: change === null ? null : change - w.marketMove - w.earned + w.spent - w.added - w.settling - w.loans - w.own,
    investments: w.heldBefore > 0 ? w.marketMove / w.heldBefore : null,
    nifty: w.nifty !== null && w.niftyBefore ? w.nifty / w.niftyBefore - 1 : null,
    moves: [...w.moves].sort((a, b) => Math.abs(b.move) - Math.abs(a.move)).slice(0, 2),
  };
}

/** Lines for "Also this week": facts worth knowing that need no step. */
export function weekNotes(f: AdviceFacts, w: PeriodFacts): string[] {
  const notes: string[] = [];
  if (w.dividends > 0) notes.push(`Dividends of ${rs(w.dividends)} came in.`);
  if (monthOf(f.today) === 12) {
    const room = f.people.filter((p) => p.eligible && p.harvestable >= HARVEST_MIN);
    if (room.length > 0) notes.push(`The gains harvest opens on 1 January: ${room.map((p) => `${p.name} ${rs(p.harvestable)}`).join(", ")} can be booked tax-free by 31 March.`);
  }
  return notes;
}
