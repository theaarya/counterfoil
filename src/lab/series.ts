// Monthly series for the rule lab (rules/README.md). Pure: parsing and reshaping only, no I/O.

export interface DailyPoint {
  date: string;
  value: number;
}

/** One value per calendar month, `month` as "YYYY-MM", oldest first. */
export interface MonthPoint {
  month: string;
  value: number;
}

export interface UnitChange {
  date: string;
  /** Old units per new unit: 10 for a 1:10 split, 0.01 when ₹10 units became ₹1,000 units. */
  factor: number;
}

/** A day-on-day move this large is a change of unit (a split, or a new face value), not a price move. */
const UNIT_CHANGE_RATIO = 5;
/** Largest month-on-month move accepted once unit changes are undone. */
export const MAX_MONTHLY_MOVE = 0.6;

/**
 * Undo unit changes: gold ETFs split 1:10 in 2015 and 2021; HDFC Liquid moved from ₹10 to ₹1,000 units in 2015.
 * Every value before a change is divided by its factor, rounded to a whole ratio.
 */
export function adjustUnitChanges(points: readonly DailyPoint[]): { points: DailyPoint[]; changes: UnitChange[] } {
  const changes: UnitChange[] = [];
  for (let i = 1; i < points.length; i++) {
    const ratio = (points[i - 1] as DailyPoint).value / (points[i] as DailyPoint).value;
    if (ratio >= UNIT_CHANGE_RATIO) changes.push({ date: (points[i] as DailyPoint).date, factor: Math.round(ratio) });
    else if (ratio <= 1 / UNIT_CHANGE_RATIO) changes.push({ date: (points[i] as DailyPoint).date, factor: 1 / Math.round(1 / ratio) });
  }
  if (!changes.length) return { points: [...points], changes };
  const adjusted = points.map((p) => {
    const factor = changes.filter((c) => p.date < c.date).reduce((f, c) => f * c.factor, 1);
    return { date: p.date, value: p.value / factor };
  });
  return { points: adjusted, changes };
}

/** Throws if any month-on-month move is larger than `MAX_MONTHLY_MOVE`: a data error, not a market move. */
export function assertNoJumps(name: string, points: readonly MonthPoint[]): void {
  for (let i = 1; i < points.length; i++) {
    const move = (points[i] as MonthPoint).value / (points[i - 1] as MonthPoint).value - 1;
    if (Math.abs(move) > MAX_MONTHLY_MOVE) throw new Error(`${name}: ${(move * 100).toFixed(0)}% in ${(points[i] as MonthPoint).month}`);
  }
}

/** The last value of each calendar month. */
export function monthEnds(points: readonly DailyPoint[]): MonthPoint[] {
  const out: MonthPoint[] = [];
  for (const p of points) {
    const month = p.date.slice(0, 7);
    const last = out.at(-1);
    if (last?.month === month) last.value = p.value;
    else out.push({ month, value: p.value });
  }
  return out;
}

/** Ken French's "F-F_Research_Data_Factors.csv": US market total return per month = Mkt-RF + RF, in percent. */
export function parseFamaFrenchMarket(csv: string): { month: string; ret: number }[] {
  const out: { month: string; ret: number }[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const m = /^\s*(\d{4})(\d{2})\s*,\s*(-?[\d.]+)\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*(-?[\d.]+)\s*$/.exec(line);
    if (m) out.push({ month: `${m[1]}-${m[2]}`, ret: (Number(m[3]) + Number(m[4])) / 100 });
  }
  if (out.length === 0) throw new Error("Fama-French: no monthly rows");
  return out;
}

/** FRED's fredgraph.csv: "date,value", "." for missing days. */
export function parseFredCsv(csv: string): DailyPoint[] {
  const out: DailyPoint[] = [];
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const [date, raw] = line.split(",");
    const value = Number(raw);
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && raw !== "." && Number.isFinite(value) && value > 0) out.push({ date, value });
  }
  if (out.length === 0) throw new Error("FRED: no rows");
  return out;
}

/** Chain monthly returns into levels, starting at 100 in the month before the first return. */
export function levelsFromReturns(returns: readonly { month: string; ret: number }[], previousMonth: string): MonthPoint[] {
  const out: MonthPoint[] = [{ month: previousMonth, value: 100 }];
  for (const r of returns) out.push({ month: r.month, value: (out.at(-1) as MonthPoint).value * (1 + r.ret) });
  return out;
}

/** "YYYY-MM" moved by `by` months. */
export function shiftMonth(month: string, by: number): string {
  const [y = 0, m = 1] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Keep only months present in every series, aligned by month; throws if a month inside the range is missing. */
export function alignMonthly<K extends string>(series: Record<K, readonly MonthPoint[]>): { months: string[]; levels: Record<K, number[]> } {
  const keys = Object.keys(series) as K[];
  const maps = keys.map((k) => new Map(series[k].map((p) => [p.month, p.value])));
  const first = keys.map((k) => (series[k][0] as MonthPoint).month).sort().at(-1) as string;
  const last = keys.map((k) => (series[k].at(-1) as MonthPoint).month).sort()[0] as string;
  const months: string[] = [];
  for (let m = first; m <= last; m = shiftMonth(m, 1)) months.push(m);
  const levels = {} as Record<K, number[]>;
  keys.forEach((k, i) => {
    levels[k] = months.map((m) => {
      const v = (maps[i] as Map<string, number>).get(m);
      if (v == null) throw new Error(`${k}: no value for ${m}`);
      return v;
    });
  });
  return { months, levels };
}
