// Which holdings moved far more than they usually do in a day. Pure: prices in, moves out; Home lists them.

import { adjustUnitChanges } from "../lab/series";
import { daysBetween } from "../lib/dates";

/** A day's move counts as unusual past this many standard deviations of the holding's own daily moves. */
export const MOVE_SIGMAS = 3;
/** ...and only past this size, so a calm debt fund's 0.1% day never counts. */
export const MOVE_MIN = 0.02;
/** Daily moves the usual size is measured over (about a year of trading days), and the fewest that will do. */
export const MOVE_WINDOW = 250;
export const MOVE_MIN_DAYS = 120;
/** The newest price must be this recent, and the day before it this close, or the move spans a gap in the data. */
export const MOVE_FRESH_DAYS = 5;
/** A move this close to a whole ratio (1:2, 1:5, 2:1…) is taken as a split or bonus, not a price move. */
const SPLIT_TOLERANCE = 0.01;
/** Wider for days already past: a split day also carries that day's own move, and it only has to stay out of the usual size. */
const PAST_SPLIT_TOLERANCE = 0.05;

export interface PricePoint {
  date: string;
  price: number;
}

export interface Move {
  instrumentId: number;
  name: string;
  date: string;
  /** The day's move, 0.05 for +5%. */
  move: number;
  /** One standard deviation of the past year's daily moves. */
  usual: number;
}

const looksLikeSplit = (ratio: number, tolerance = SPLIT_TOLERANCE) => {
  const r = ratio >= 1 ? ratio : 1 / ratio;
  return Math.round(r) >= 2 && Math.abs(r / Math.round(r) - 1) <= tolerance;
};

/** The newest day's move, when it is unusual for that holding. Points oldest first. */
export function unusualMove(instrumentId: number, name: string, points: readonly PricePoint[], today: string): Move | null {
  if (points.length < MOVE_MIN_DAYS + 2) return null;
  const last = points.at(-1) as PricePoint;
  const prev = points.at(-2) as PricePoint;
  if (daysBetween(last.date, today) > MOVE_FRESH_DAYS || daysBetween(prev.date, last.date) > MOVE_FRESH_DAYS) return null;
  if (looksLikeSplit(last.price / prev.price)) return null;
  const adjusted = adjustUnitChanges(points.map((p) => ({ date: p.date, value: p.price }))).points;
  const returns: number[] = [];
  for (let i = Math.max(1, adjusted.length - MOVE_WINDOW - 1); i < adjusted.length; i++) {
    const ratio = (adjusted[i] as { value: number }).value / (adjusted[i - 1] as { value: number }).value;
    // An earlier split or bonus stays in stored prices as a halving; left in, it would swamp the usual move for a year.
    if (i < adjusted.length - 1 && looksLikeSplit(ratio, PAST_SPLIT_TOLERANCE)) continue;
    returns.push(ratio - 1);
  }
  const move = returns.pop() as number;
  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const usual = Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1));
  if (!(usual > 0) || Math.abs(move) < MOVE_MIN || Math.abs(move) < MOVE_SIGMAS * usual) return null;
  return { instrumentId, name, date: last.date, move, usual };
}
