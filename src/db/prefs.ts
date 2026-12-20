import { z } from "zod";
import { nowIso } from "../lib/dates";

// What Settings holds for the whole app: which things Counterfoil speaks up about, and the limits it measures them against.
// How a device looks and whose view it opens on are the device's own, kept in its cookies (routes.tsx).

export const LIMITS = {
  over: { label: "Category over a usual month", unit: "%", min: 5, max: 200, usual: 25 },
  share: { label: "One share, of all investments", unit: "%", min: 2, max: 50, usual: 10 },
  idle: { label: "Months of spending to keep in the bank", unit: "months", min: 1, max: 24, usual: 6 },
  days: { label: "Say a bill is coming this long before", unit: "days", min: 1, max: 90, usual: 30 },
} as const;
export type Limits = Record<keyof typeof LIMITS, number>;

/** What Counterfoil speaks up about, on Home and on the phone. */
export const KINDS = {
  spend: { label: "A category runs high", says: (l: Limits) => `More than ${l.over}% over what a usual month takes` },
  odd: { label: "A payment looks odd", says: () => "Paid twice, a bank charge, or a large one to someone new" },
  bill: { label: "A bill or premium is near", says: (l: Limits) => `From ${l.days} days before` },
  tax: { label: "A tax date or limit is near", says: () => "Advance tax, the return, and lines such as ₹12 lakh" },
  fund: { label: "A fund trails its index", says: () => "Over most 3-year periods, or by more than its fee" },
  risk: { label: "Too much in one place", says: (l: Limits) => `One share over ${l.share}% of investments, or something far under its cost` },
  move: { label: "A holding moves a lot in a day", says: () => "Far more than it usually does" },
  news: { label: "News on something you hold", says: () => "Only news that could change the case for it" },
  strong: { label: "A holding passes every check", says: () => "A reason to look, not a forecast" },
  sip: { label: "A regular buy hasn't shown up", says: () => "Five days after it usually would" },
  idle: { label: "Cash sits idle", says: (l: Limits) => `More than ${l.idle} months of spending in savings` },
  conn: { label: "A connection stops", says: () => "Or a night's reading fails" },
} as const;
export type Kind = keyof typeof KINDS;

export interface Prefs {
  /** Kinds switched off. */
  off: Kind[];
  limits: Limits;
}

const usualLimits = Object.fromEntries(Object.entries(LIMITS).map(([k, l]) => [k, l.usual])) as Limits;
const limit = (k: keyof Limits) => z.coerce.number().int().min(LIMITS[k].min).max(LIMITS[k].max);
const stored = z.object({
  off: z.array(z.enum(Object.keys(KINDS) as [Kind, ...Kind[]])).catch([]),
  limits: z.object({ over: limit("over").catch(usualLimits.over), share: limit("share").catch(usualLimits.share), idle: limit("idle").catch(usualLimits.idle), days: limit("days").catch(usualLimits.days) }).catch(usualLimits),
});

const KEY = "prefs";
export const prefsStatement = (db: D1Database) => db.prepare("SELECT value FROM settings WHERE key = ?").bind(KEY);
/** A row of prefsStatement, or the usual settings when nothing was ever changed. */
export const prefsOf = (row: unknown): Prefs => {
  const value = (row as { value?: string } | undefined)?.value;
  return stored.catch({ off: [], limits: usualLimits }).parse(value ? JSON.parse(value) : {});
};
export const readPrefs = async (db: D1Database): Promise<Prefs> => prefsOf((await prefsStatement(db).first()) ?? undefined);

const write = (db: D1Database, prefs: Prefs) =>
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(KEY, JSON.stringify(prefs), nowIso()).run();

/** The switches as ticked on the page: a kind not ticked is off. */
export async function saveKinds(db: D1Database, on: readonly string[]): Promise<void> {
  const prefs = await readPrefs(db);
  await write(db, { ...prefs, off: (Object.keys(KINDS) as Kind[]).filter((k) => !on.includes(k)) });
}

/** Null when a limit is out of its range; nothing is saved then. */
export async function saveLimits(db: D1Database, form: Record<string, unknown>): Promise<Limits | null> {
  const parsed = z.object({ over: limit("over"), share: limit("share"), idle: limit("idle"), days: limit("days") }).safeParse(form);
  if (!parsed.success) return null;
  await write(db, { ...(await readPrefs(db)), limits: parsed.data });
  return parsed.data;
}
