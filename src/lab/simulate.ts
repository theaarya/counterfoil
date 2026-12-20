// Monthly portfolio simulator for the rule lab: a fixed SIP each month, lot-level FIFO sells, capital gains tax
// per financial year paid out of the next SIPs (so every strategy puts in the same cash), and trading costs.

import { emptyGains, fyOf, gainClass, isFyEnd, SLEEVES, yearTax, type Carried, type Gains, type Sleeve, type TaxRules } from "./tax";

export type Weights = Record<Sleeve, number>;

/** Month-end levels per sleeve in rupees, aligned on `months` ("YYYY-MM"). */
export interface Market {
  months: string[];
  prices: Record<Sleeve, number[]>;
}

export interface Costs {
  /** Fraction of the amount lost on a buy and on a sell (stamp duty, FX spread). */
  buy: Weights;
  sell: Weights;
}

export interface Decision {
  /** Target weights; new money goes to the sleeves below them, in proportion to how far below. */
  target: Weights;
  /** When set, sell back to target this month if any sleeve is this far (in weight) off it. */
  rebalanceBand?: number;
}

export interface Strategy {
  id: string;
  label: string;
  decide(market: Market, t: number, values: Weights): Decision;
}

export interface SimOptions {
  monthly: number;
  tax: TaxRules;
  costs: Costs;
  /** Each March, sell and rebuy listed equity to use the year's long-term exemption. */
  harvest?: boolean;
  /** First and last month index (inclusive); defaults to the whole market. */
  from?: number;
  to?: number;
}

export interface SimResult {
  id: string;
  /** Everything sold on the last month, after its tax and any tax still owed. */
  afterTax: number;
  /** Market value on the last month, before selling. */
  held: number;
  contributed: number;
  /** Tax paid during the run, not counting the final sale. */
  taxPaid: number;
  /** Months in which something was sold. */
  sellMonths: number;
  /** Time-weighted monthly returns, one per month after the first. */
  returns: number[];
  /** Each sleeve's share of the portfolio, averaged over the months. */
  averageWeights: Weights;
}

interface Lot {
  units: number;
  cost: number;
  month: number;
}

export const zeroWeights = (): Weights => ({ india: 0, us: 0, gold: 0, debt: 0 });
export const weights = (w: Partial<Weights>): Weights => ({ ...zeroWeights(), ...w });
const sum = (w: Weights) => w.india + w.us + w.gold + w.debt;

/** Split `cash` across sleeves below target, in proportion to their shortfall after the cash goes in. */
export function flowsToward(target: Weights, values: Weights, cash: number): Weights {
  const total = sum(values) + cash;
  const gaps = zeroWeights();
  for (const s of SLEEVES) gaps[s] = Math.max(0, target[s] * total - values[s]);
  const gapTotal = sum(gaps);
  const out = zeroWeights();
  if (gapTotal <= 0) return out;
  for (const s of SLEEVES) out[s] = (cash * gaps[s]) / gapTotal;
  return out;
}

class Book {
  private readonly lots: Record<Sleeve, Lot[]> = { india: [], us: [], gold: [], debt: [] };
  private readonly head: Record<Sleeve, number> = { india: 0, us: 0, gold: 0, debt: 0 };
  private readonly units: Weights = zeroWeights();
  gains: Gains = emptyGains();

  constructor(private readonly opts: SimOptions) {}

  values(prices: Weights): Weights {
    const v = zeroWeights();
    for (const s of SLEEVES) v[s] = this.units[s] * prices[s];
    return v;
  }

  buy(sleeve: Sleeve, amount: number, price: number, month: number): void {
    if (amount <= 0) return;
    const units = (amount * (1 - this.opts.costs.buy[sleeve])) / price;
    this.lots[sleeve].push({ units, cost: amount, month });
    this.units[sleeve] += units;
  }

  /** Sell `amount` of market value first in, first out; returns the cash after costs. */
  sell(sleeve: Sleeve, amount: number, price: number, month: number): number {
    let unitsLeft = Math.min(amount / price, this.units[sleeve]);
    let cash = 0;
    const lots = this.lots[sleeve];
    while (unitsLeft > 1e-12 && this.head[sleeve] < lots.length) {
      const lot = lots[this.head[sleeve]] as Lot;
      const take = Math.min(unitsLeft, lot.units);
      cash += this.realise(sleeve, lot, take, price, month);
      unitsLeft -= take;
      if (lot.units <= 1e-12) this.head[sleeve]++;
    }
    return cash;
  }

  private realise(sleeve: Sleeve, lot: Lot, units: number, price: number, month: number): number {
    const proceeds = units * price * (1 - this.opts.costs.sell[sleeve]);
    const cost = (lot.cost * units) / lot.units;
    this.gains[gainClass(this.opts.tax, sleeve, month - lot.month)] += proceeds - cost;
    lot.cost -= cost;
    lot.units -= units;
    this.units[sleeve] -= units;
    return proceeds;
  }

  /** Sell oldest long-term equity lots until this year's exemption is used, and buy the same back. */
  harvest(price: number, month: number): boolean {
    let room = this.opts.tax.longExemption - Math.max(0, this.gains.longExempt);
    let cash = 0;
    const lots = this.lots.india;
    for (let i = this.head.india; i < lots.length && room > 1; i++) {
      const lot = lots[i] as Lot;
      if (gainClass(this.opts.tax, "india", month - lot.month) !== "longExempt") break;
      const gainPerUnit = price * (1 - this.opts.costs.sell.india) - lot.cost / lot.units;
      if (gainPerUnit <= 0) break;
      const take = Math.min(lot.units, room / gainPerUnit);
      room -= take * gainPerUnit;
      cash += this.realise("india", lot, take, price, month);
      if (lot.units <= 1e-12) this.head.india = i + 1;
      else break;
    }
    this.buy("india", cash, price, month);
    return cash > 0;
  }
}

const pricesAt = (market: Market, t: number): Weights => ({
  india: market.prices.india[t] as number,
  us: market.prices.us[t] as number,
  gold: market.prices.gold[t] as number,
  debt: market.prices.debt[t] as number,
});

export function simulate(market: Market, strategy: Strategy, opts: SimOptions): SimResult {
  const from = opts.from ?? 0;
  const to = opts.to ?? market.months.length - 1;
  const book = new Book(opts);
  let carried: Carried = { short: [], long: [] };
  let owed = 0;
  let taxPaid = 0;
  let sellMonths = 0;
  let previousValue = 0;
  const returns: number[] = [];
  const weightTotals = zeroWeights();

  for (let t = from; t <= to; t++) {
    const month = market.months[t] as string;
    const prices = pricesAt(market, t);
    const paid = Math.min(owed, opts.monthly);
    owed -= paid;
    taxPaid += paid;
    const cash = opts.monthly - paid;

    let values = book.values(prices);
    const decision = strategy.decide(market, t, values);
    const flows = flowsToward(decision.target, values, cash);
    for (const s of SLEEVES) book.buy(s, flows[s], prices[s], t);

    let sold = false;
    if (decision.rebalanceBand != null) {
      values = book.values(prices);
      const total = sum(values);
      if (total > 0 && SLEEVES.some((s) => Math.abs(values[s] / total - decision.target[s]) >= (decision.rebalanceBand as number))) {
        let proceeds = 0;
        for (const s of SLEEVES) {
          const excess = values[s] - decision.target[s] * total;
          if (excess > 0) proceeds += book.sell(s, excess, prices[s], t);
        }
        const after = book.values(prices);
        const buys = flowsToward(decision.target, after, proceeds);
        for (const s of SLEEVES) book.buy(s, buys[s], prices[s], t);
        sold = proceeds > 0;
      }
    }
    if (opts.harvest && isFyEnd(month)) sold = book.harvest(prices.india, t) || sold;
    if (sold) sellMonths++;

    // The last month's gains are taxed with the final sale below, in one year.
    if (isFyEnd(month) && t < to) {
      const year = yearTax(book.gains, carried, fyOf(month), opts.tax);
      owed += year.tax;
      carried = year.carried;
      book.gains = emptyGains();
    }

    const closing = book.values(prices);
    const value = sum(closing);
    if (value > 0) for (const s of SLEEVES) weightTotals[s] += closing[s] / value;
    if (t > from) returns.push(previousValue > 0 ? (value - cash) / previousValue - 1 : 0);
    previousValue = value;
  }
  const months = to - from + 1;
  const averageWeights = zeroWeights();
  for (const s of SLEEVES) averageWeights[s] = weightTotals[s] / months;

  const prices = pricesAt(market, to);
  const held = sum(book.values(prices));
  let proceeds = 0;
  for (const s of SLEEVES) proceeds += book.sell(s, Infinity, prices[s], to);
  const final = yearTax(book.gains, carried, fyOf(market.months[to] as string), opts.tax);
  return {
    id: strategy.id,
    afterTax: proceeds - final.tax - owed,
    held,
    contributed: opts.monthly * months,
    taxPaid,
    sellMonths,
    returns,
    averageWeights,
  };
}

/** A market of the same length built from 12-month blocks of the real one's joint monthly returns. */
export function resampleMarket(market: Market, random: () => number, block = 12): Market {
  const n = market.months.length;
  const prices = { india: [100], us: [100], gold: [100], debt: [100] } as Record<Sleeve, number[]>;
  let start = 0;
  for (let t = 1; t < n; t++) {
    if ((t - 1) % block === 0) start = 1 + Math.floor(random() * (n - block));
    const src = start + ((t - 1) % block);
    for (const s of SLEEVES) {
      const p = market.prices[s];
      const series = prices[s];
      series.push((series[t - 1] as number) * ((p[src] as number) / (p[src - 1] as number)));
    }
  }
  return { months: market.months, prices };
}

/** Small seeded generator so bootstrap runs repeat exactly. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
