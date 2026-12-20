import { addDays } from "../lib/dates";

// Technical indicators over a daily close series (oldest first). Pure functions; the collector stores what
// they return in signals_daily and pages only read it. Zones carry hysteresis so a close that wobbles on a
// boundary doesn't raise an alert every day.

export interface Point {
  date: string;
  close: number;
}

/** How close to the 200-day EMA counts as "near" it: ±2%. */
export const NEAR_EMA_BAND = 0.02;
/** A zone is left only once the value is this far past its boundary. */
export const ZONE_HYSTERESIS = 0.005;
export const RSI_PERIOD = 14;
export const RSI_OVERSOLD = 30;
export const RSI_OVERBOUGHT = 70;
/** RSI leaves oversold above 35 and overbought below 65. */
export const RSI_HYSTERESIS = 5;
/** Fall from the 52-week high: a dip past 5%, a correction past 10%, a bear market past 20%. */
export const DRAWDOWN_LEVELS = { dip: -0.05, correction: -0.1, bear: -0.2 } as const;
const YEAR_DAYS = 365;

export type TrendZone = "above" | "near" | "below";
export type RsiZone = "oversold" | "neutral" | "overbought";
export type DrawdownZone = "near_high" | "dip" | "correction" | "bear";
export type CrossZone = "golden" | "death";

export interface Zones {
  trend: TrendZone | null;
  rsi: RsiZone | null;
  drawdown: DrawdownZone | null;
  cross: CrossZone | null;
}

export interface Signal extends Zones {
  date: string;
  close: number;
  sma50: number | null;
  sma200: number | null;
  ema200: number | null;
  /** close ÷ 200-day EMA − 1 */
  distEma200: number | null;
  rsi14: number | null;
  high52w: number;
  low52w: number;
  /** close ÷ 52-week high − 1 (zero or negative) */
  fromHigh: number;
  ret1m: number | null;
  ret3m: number | null;
  ret6m: number | null;
  ret1y: number | null;
}

export function sma(closes: readonly number[], period: number): number | null {
  if (closes.length < period || period <= 0) return null;
  let sum = 0;
  for (let i = closes.length - period; i < closes.length; i++) sum += closes[i] as number;
  return sum / period;
}

/** EMA at every close, seeded with the SMA of the first `period` closes; null before that. */
export function emaSeries(closes: readonly number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length < period || period <= 0) return out;
  const k = 2 / (period + 1);
  let value = 0;
  for (let i = 0; i < period; i++) value += closes[i] as number;
  value /= period;
  out[period - 1] = value;
  for (let i = period; i < closes.length; i++) out[i] = value = (closes[i] as number) * k + value * (1 - k);
  return out;
}

/** Last value of an EMA seeded with the SMA of its first `period` closes; null with fewer closes. */
export function ema(closes: readonly number[], period: number): number | null {
  return emaSeries(closes, period).at(-1) ?? null;
}

/** Wilder's RSI over the whole series (smoothing starts from the first `period` changes). */
export function rsi(closes: readonly number[], period = RSI_PERIOD): number | null {
  if (closes.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = (closes[i] as number) - (closes[i - 1] as number);
    if (change > 0) gain += change;
    else loss -= change;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const change = (closes[i] as number) - (closes[i - 1] as number);
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

/** Index of the last point dated on or before `date`, or -1. Points are sorted by date. */
export function indexOnOrBefore(points: readonly Point[], date: string): number {
  let lo = 0;
  let hi = points.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((points[mid] as Point).date <= date) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Price change from the close on or before `days` calendar days ago; null when the series doesn't reach back. */
export function returnOver(points: readonly Point[], days: number): number | null {
  const last = points.at(-1);
  if (!last || (points[0] as Point).date > addDays(last.date, -days)) return null;
  const base = points[indexOnOrBefore(points, addDays(last.date, -days))];
  return base && base.close > 0 ? last.close / base.close - 1 : null;
}

function trendZone(dist: number, previous: TrendZone | null): TrendZone {
  const edge = NEAR_EMA_BAND;
  const h = ZONE_HYSTERESIS;
  if (previous === "above" && dist > edge - h) return "above";
  if (previous === "below" && dist < -edge + h) return "below";
  if (previous === "near" && Math.abs(dist) <= edge + h) return "near";
  return dist > edge ? "above" : dist < -edge ? "below" : "near";
}

function rsiZone(value: number, previous: RsiZone | null): RsiZone {
  if (previous === "oversold" && value < RSI_OVERSOLD + RSI_HYSTERESIS) return "oversold";
  if (previous === "overbought" && value > RSI_OVERBOUGHT - RSI_HYSTERESIS) return "overbought";
  return value < RSI_OVERSOLD ? "oversold" : value > RSI_OVERBOUGHT ? "overbought" : "neutral";
}

const DRAWDOWN_ORDER: DrawdownZone[] = ["near_high", "dip", "correction", "bear"];
const drawdownFloor: Record<DrawdownZone, number> = { near_high: 0, dip: DRAWDOWN_LEVELS.dip, correction: DRAWDOWN_LEVELS.correction, bear: DRAWDOWN_LEVELS.bear };

function drawdownZone(fromHigh: number, previous: DrawdownZone | null): DrawdownZone {
  const plain: DrawdownZone = fromHigh <= DRAWDOWN_LEVELS.bear ? "bear" : fromHigh <= DRAWDOWN_LEVELS.correction ? "correction" : fromHigh <= DRAWDOWN_LEVELS.dip ? "dip" : "near_high";
  if (!previous || plain === previous) return plain;
  // Moving to a milder zone needs the fall to recover past the old zone's floor by the hysteresis.
  if (DRAWDOWN_ORDER.indexOf(plain) < DRAWDOWN_ORDER.indexOf(previous)) {
    return fromHigh > drawdownFloor[previous] + ZONE_HYSTERESIS * 2 ? plain : previous;
  }
  return plain;
}

/**
 * Indicators for the last point of a series, with zones that remember yesterday's (`previous`).
 * Needs at least one point; indicators needing a longer series come back null.
 */
export function computeSignal(points: readonly Point[], previous: Partial<Zones> = {}): Signal {
  const last = points.at(-1);
  if (!last) throw new Error("computeSignal: empty series");
  const closes = points.map((p) => p.close);
  const yearAgo = addDays(last.date, -YEAR_DAYS);
  let high52w = last.close;
  let low52w = last.close;
  for (let i = points.length - 1; i >= 0 && (points[i] as Point).date >= yearAgo; i--) {
    const c = (points[i] as Point).close;
    if (c > high52w) high52w = c;
    if (c < low52w) low52w = c;
  }
  const ema200 = ema(closes, 200);
  const sma50 = sma(closes, 50);
  const sma200 = sma(closes, 200);
  const rsi14 = rsi(closes);
  const distEma200 = ema200 ? last.close / ema200 - 1 : null;
  const fromHigh = last.close / high52w - 1;
  return {
    date: last.date,
    close: last.close,
    sma50,
    sma200,
    ema200,
    distEma200,
    rsi14,
    high52w,
    low52w,
    fromHigh,
    ret1m: returnOver(points, 30),
    ret3m: returnOver(points, 91),
    ret6m: returnOver(points, 182),
    ret1y: returnOver(points, YEAR_DAYS),
    trend: distEma200 === null ? null : trendZone(distEma200, previous.trend ?? null),
    rsi: rsi14 === null ? null : rsiZone(rsi14, previous.rsi ?? null),
    drawdown: drawdownZone(fromHigh, previous.drawdown ?? null),
    cross: sma50 === null || sma200 === null ? null : sma50 >= sma200 ? "golden" : "death",
  };
}

export type ZoneKind = keyof Zones;

/** Zones that changed since yesterday; nothing on a series' first day (no `previous`). */
export function zoneChanges(previous: Partial<Zones> | null, now: Zones): { kind: ZoneKind; from: string | null; to: string }[] {
  if (!previous) return [];
  const kinds: ZoneKind[] = ["trend", "rsi", "drawdown", "cross"];
  return kinds.flatMap((kind) => {
    const from = previous[kind] ?? null;
    const to = now[kind];
    return to !== null && from !== null && from !== to ? [{ kind, from, to }] : [];
  });
}
