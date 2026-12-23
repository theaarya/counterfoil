import type { StepOutcome } from "../collector/steps";
import { longDate } from "../dashboard/format";
import { resolveReviewItemsStatement, reviewItemStatement } from "../db/ingest";
import { addDays } from "../lib/dates";

// Every bank account against its own balance: an earlier balance plus the payments since must be the balance now, to the
// paisa. A payment that never arrived, or arrived twice, leaves a gap.

export const BALANCE_GAP = "balance_gap";
/** Said only when every open bank account was checked, and matched. */
export const ALL_MATCH = "every balance matches its payments";

/** An account with no balance this new is no longer at its source: it is no longer checked. */
const GONE_DAYS = 30;

interface Checked {
  accountId: string;
  label: string;
  since: string | null;
  /** Null when there was nothing to check it with tonight. */
  gapMinor: number | null;
}

const exact = (minor: number) =>
  (Math.abs(minor) / 100).toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: minor % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 });

/**
 * One row for every open bank account whose payments are followed. A linked source gives a balance as it stood when it was read and
 * payments up to the same moment, so the balance to start from is the oldest one read on a day with no payments: on any
 * other day it isn't known which came after the reading, and before the first payment it isn't known what is missing. A statement gives the balance after each row, so its first and
 * last rows are enough.
 */
const gapStatements = (db: D1Database, asOf: string) => [
  db
    .prepare(
      `WITH latest AS (
         SELECT a.id, a.label, b.balance_minor, b.balance_date,
                (SELECT s.as_of FROM balances_daily s WHERE s.account_id = a.id AND s.as_of < ?1 AND s.balance_date < b.balance_date
                   AND NOT EXISTS (SELECT 1 FROM bank_txns t WHERE t.account_id = a.id AND t.txn_date = s.balance_date)
                   AND EXISTS (SELECT 1 FROM bank_txns t WHERE t.account_id = a.id AND t.txn_date < s.balance_date) ORDER BY s.as_of LIMIT 1) AS start
         FROM accounts a LEFT JOIN balances_daily b ON b.account_id = a.id AND b.as_of = ?1
         WHERE a.source = 'linked' AND a.kind = 'bank' AND a.closed_on IS NULL
           AND EXISTS (SELECT 1 FROM balances_daily r WHERE r.account_id = a.id AND r.balance_date >= ?2))
       SELECT l.id AS accountId, l.label, s.balance_date AS since,
              l.balance_minor - s.balance_minor - COALESCE((SELECT SUM(t.amount_minor) FROM bank_txns t WHERE t.account_id = l.id AND t.txn_date > s.balance_date AND t.txn_date <= l.balance_date), 0) AS gapMinor
       FROM latest l LEFT JOIN balances_daily s ON s.account_id = l.id AND s.as_of = l.start`,
    )
    .bind(asOf, addDays(asOf, -GONE_DAYS)),
  db.prepare(
    `SELECT a.id AS accountId, a.label, f.txn_date AS since,
            l.balance_minor - (f.balance_minor - f.amount_minor) - (SELECT SUM(t.amount_minor) FROM bank_txns t WHERE t.account_id = a.id) AS gapMinor
     FROM accounts a
     LEFT JOIN bank_txns f ON f.id = (SELECT id FROM bank_txns WHERE account_id = a.id ORDER BY txn_date, id LIMIT 1)
     LEFT JOIN bank_txns l ON l.id = (SELECT id FROM bank_txns WHERE account_id = a.id ORDER BY txn_date DESC, id DESC LIMIT 1)
     WHERE a.source = 'statement' AND a.kind = 'bank' AND a.closed_on IS NULL`,
  ),
];

/**
 * Names each account that doesn't add up in the review queue and takes it off once it does. A gap goes by its account and
 * amount, so another one asks again; one in an account that couldn't be checked tonight stays as it was.
 */
export async function checkBalances(db: D1Database, asOf: string): Promise<StepOutcome> {
  const [linked, statement, open] = await db.batch<unknown>([
    ...gapStatements(db, asOf),
    db.prepare("SELECT subject FROM review_queue WHERE kind = ? AND resolved_at IS NULL").bind(BALANCE_GAP),
  ]);
  const all = [...(linked!.results as Checked[]), ...(statement!.results as Checked[])];
  const missed = all.filter((c) => c.gapMinor === null);
  const off = all.flatMap((c) => (c.gapMinor && c.since ? [{ ...c, gapMinor: c.gapMinor, since: c.since, subject: `${c.accountId}:${c.gapMinor}` }] : []));
  const kept = (open!.results as { subject: string }[]).map((r) => r.subject).filter((s) => missed.some((m) => s.startsWith(`${m.accountId}:`)));
  await db.batch([
    ...off.map((c) => reviewItemStatement(db, BALANCE_GAP, c.subject, `${c.label}: the balance is ${exact(c.gapMinor)} ${c.gapMinor > 0 ? "more" : "less"} than its payments since ${longDate(c.since)} come to`)),
    resolveReviewItemsStatement(db, BALANCE_GAP, [...off.map((c) => c.subject), ...kept]),
  ]);
  const matching = all.length - missed.length - off.length;
  const detail = all.length > 0 && matching === all.length ? ALL_MATCH : `${matching} of ${all.length} match their payments${missed.length > 0 ? `; couldn't check ${missed.map((m) => m.label).join(", ")}` : ""}`;
  return { source: "balances", ok: true, rows: all.length - missed.length, detail };
}
