import { addDays } from "../lib/dates";

// INDmoney tells what is held today, never when it was bought. What can be known is when the money left for it: the
// bank's transfers abroad. Nothing was there before the first one.

/** A bank debit that sends money abroad. ICICI runs M2W straight into the next word. */
export const REMITTANCE_HINT = /MONEY ?2 ?WORLD|\bM2W|OUTWARD REMIT|\bLRS\b|INDMONEY/i;

export interface Remittance {
  date: string;
  minor: number;
}

/** Every bank debit that could be one: read with `remittancesOf`. */
export const remittanceStatement = (db: D1Database) =>
  db.prepare(
    `SELECT txn_date AS date, -amount_minor AS minor, narration FROM bank_txns
     WHERE amount_minor < 0 AND (narration LIKE '%MONEY%WORLD%' OR narration LIKE '%M2W%' OR narration LIKE '%REMIT%' OR narration LIKE '%LRS%' OR narration LIKE '%INDMONEY%') ORDER BY txn_date, id`,
  );

/** Transfers abroad made before `firstSeen`, the first night their platform was read. */
export const remittancesOf = (rows: readonly (Remittance & { narration: string })[], firstSeen: string | undefined): Remittance[] =>
  firstSeen === undefined ? [] : rows.filter((r) => REMITTANCE_HINT.test(r.narration) && r.date < firstSeen).map(({ date, minor }) => ({ date, minor }));

/** The transfers explain a platform's first figures only if they come to about as much or more. */
const COVERS = 0.9;
export const covers = (sent: readonly Remittance[], costMinor: number) => sent.length > 0 && sent.reduce((s, r) => s + r.minor, 0) >= costMinor * COVERS;

/** A holding's cost spread over the transfers that paid for it, by size: money in on each day, and its value (at cost) from then. */
export function datedByTransfers(sent: readonly Remittance[], costPaise: number, units: number): { seen: { date: string; paise: number }[]; moves: { date: string; units: number; paise: number }[] } {
  const total = sent.reduce((s, r) => s + r.minor, 0);
  const moves = sent.map((r) => ({ date: r.date, units: (units * r.minor) / total, paise: Math.round((costPaise * r.minor) / total) }));
  let held = 0;
  // biome-ignore lint/suspicious/noAssignInExpressions: a running total, added up as it is read.
  return { moves, seen: [{ date: addDays(sent[0]!.date, -1), paise: 0 }, ...moves.map((m) => ({ date: m.date, paise: (held += m.paise) }))] };
}
