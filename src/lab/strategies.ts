// The allocation strategies the rule lab compares (rules/README.md says which ones the app may use and why).

import { weights, type Market, type Strategy, type Weights } from "./simulate";
import type { Sleeve } from "./tax";

/** Starting mix: India equity 60, US equity 15 (a fifth of equity), gold 10, debt 15. */
export const CORE: Weights = weights({ india: 0.6, us: 0.15, gold: 0.1, debt: 0.15 });

export const REBALANCE_BAND = 0.05;
/** Bands are checked once a year, in April, the first month of the financial year. */
const BAND_CHECK_MONTH = "-04";
export const SMA_MONTHS = 10;
export const MOMENTUM_MONTHS = 12;

/** Change over `lookback` months ending `lag` months before t; null without enough history. */
export function momentum(prices: readonly number[], t: number, lookback: number, lag: number): number | null {
  const end = t - lag;
  const start = end - lookback;
  return start < 0 ? null : (prices[end] as number) / (prices[start] as number) - 1;
}

/** Whether the price `lag` months before t is at or above its `months`-month average; null without history. */
export function aboveSma(prices: readonly number[], t: number, months: number, lag: number): boolean | null {
  const end = t - lag;
  if (end - months + 1 < 0) return null;
  let total = 0;
  for (let i = end - months + 1; i <= end; i++) total += prices[i] as number;
  return (prices[end] as number) >= total / months;
}

/** Equity split between India and the US with `usShare` of equity in the US, other sleeves as in `core`. */
function splitEquity(core: Weights, usShare: number): Weights {
  const equity = core.india + core.us;
  const share = Math.min(1, Math.max(0, usShare));
  return { ...core, india: equity * (1 - share), us: equity * share };
}

const pct = (x: number) => Math.round(x * 100);

export function fixedFlows(target: Weights, id = "fixed-flows", label = "Fixed mix, new money only"): Strategy {
  return { id, label, decide: () => ({ target }) };
}

export function fixedBands(target: Weights, band = REBALANCE_BAND): Strategy {
  return {
    id: "fixed-bands",
    label: `Fixed mix, new money + yearly sell back if ${pct(band)} points off`,
    decide: (m: Market, t: number) => (m.months[t]?.endsWith(BAND_CHECK_MONTH) ? { target, rebalanceBand: band } : { target }),
  };
}

/** More of new money to whichever of India and the US rose more over `lookback` months; never sells. */
export function usTilt(core: Weights, tilt: number, lookback = MOMENTUM_MONTHS, lag = 0): Strategy {
  const base = core.us / (core.india + core.us);
  return {
    id: `tilt-${pct(tilt)}-${lookback}m${lag ? "-lag" : ""}`,
    label: `US share of new equity ${pct(base)}% ± ${pct(tilt)} by ${lookback}-month lead${lag ? ", one month late" : ""}`,
    decide: (m: Market, t: number) => {
      const us = momentum(m.prices.us, t, lookback, lag);
      const india = momentum(m.prices.india, t, lookback, lag);
      if (us == null || india == null) return { target: core };
      return { target: splitEquity(core, base + (us > india ? tilt : -tilt)) };
    },
  };
}

const RISKY: readonly Sleeve[] = ["india", "us", "gold"];

/** Risky sleeves below their moving average get no target (their share goes to debt). */
function trendTarget(core: Weights, m: Market, t: number, months: number, lag: number): Weights {
  const target = { ...core };
  for (const s of RISKY) {
    if (aboveSma(m.prices[s], t, months, lag) === false) {
      target.debt += target[s];
      target[s] = 0;
    }
  }
  return target;
}

export function smaNewMoney(core: Weights, months = SMA_MONTHS, lag = 0): Strategy {
  return {
    id: `sma-flows-${months}m${lag ? "-lag" : ""}`,
    label: `New money skips a sleeve below its ${months}-month average${lag ? ", one month late" : ""}`,
    decide: (m: Market, t: number) => ({ target: trendTarget(core, m, t, months, lag) }),
  };
}

/** Faber's timing rule per sleeve, with selling: out to debt below the average, back in above it. */
export function faberSell(core: Weights, months = SMA_MONTHS, lag = 0, band = REBALANCE_BAND): Strategy {
  return {
    id: `faber-sell-${months}m${lag ? "-lag" : ""}`,
    label: `Sell a sleeve to debt below its ${months}-month average, buy back above${lag ? ", one month late" : ""}`,
    decide: (m: Market, t: number) => ({ target: trendTarget(core, m, t, months, lag), rebalanceBand: band }),
  };
}

/** All equity in whichever of India and the US rose more over `lookback` months, selling to switch. */
export function rotation(core: Weights, lookback = MOMENTUM_MONTHS, lag = 0, band = REBALANCE_BAND): Strategy {
  return {
    id: `rotation-${lookback}m${lag ? "-lag" : ""}`,
    label: `All equity in the ${lookback}-month leader, selling to switch${lag ? ", one month late" : ""}`,
    decide: (m: Market, t: number) => {
      const us = momentum(m.prices.us, t, lookback, lag);
      const india = momentum(m.prices.india, t, lookback, lag);
      if (us == null || india == null) return { target: core };
      return { target: splitEquity(core, us > india ? 1 : 0), rebalanceBand: band };
    },
  };
}

export function allIn(sleeve: Sleeve, label: string): Strategy {
  return { id: `all-${sleeve}`, label, decide: () => ({ target: weights({ [sleeve]: 1 }) }) };
}
