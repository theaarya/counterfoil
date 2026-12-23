import type { PayeePart } from "../analysis/payees";
import { flowSql, LOAN_CATEGORIES, sqlList, TEXT_NAMES_SQL } from "./queries";

// Who money went to and came from. The database adds up the rows that surely share a payee; what is left (a few hundred
// lines a year, not every payment) is named and joined by byPayee. Moves between own accounts are left out, and amounts
// are what the monthly totals count: after refunds its source has linked, at the chosen person's share.

/** `since` null reads everything kept. With `loans`, only money lent, borrowed or paid back, each tag by itself. */
export async function payeeParts(db: D1Database, ask: { since: string | null; personId: string | null; loans?: boolean }): Promise<PayeePart[]> {
  const { results } = await db
    .prepare(
      // Beside MAX(), SQLite takes the other plain columns from the row that holds it: the latest payment's.
      `SELECT t.id, t.merchant, CASE WHEN ${TEXT_NAMES_SQL} THEN t.narration END AS text, COALESCE(TRIM(t.category), 'uncategorised') AS category, MAX(t.txn_date) AS last,
              SUM(CASE WHEN t.amount_minor < 0 THEN ABS(COALESCE(t.flow_minor, t.amount_minor)) ELSE 0 END * COALESCE(o.share, 1)) AS paidMinor,
              SUM(CASE WHEN t.amount_minor > 0 THEN ABS(COALESCE(t.flow_minor, t.amount_minor)) ELSE 0 END * COALESCE(o.share, 1)) AS cameMinor,
              SUM(t.amount_minor < 0) AS paid, SUM(t.amount_minor > 0) AS came
       FROM bank_txns t LEFT JOIN account_owners o ON o.account_id = t.account_id AND o.person_id = ?2
       WHERE (?1 IS NULL OR t.txn_date >= ?1) AND (?2 IS NULL OR o.person_id IS NOT NULL) AND ${flowSql("?2")} <> 'transfer'
         ${ask.loans ? `AND TRIM(t.category) COLLATE NOCASE IN (${sqlList(LOAN_CATEGORIES)})` : ""}
       GROUP BY t.merchant, text${ask.loans ? ", LOWER(TRIM(t.category))" : ""}`,
    )
    .bind(ask.since, ask.personId)
    .all<Omit<PayeePart, "narration"> & { text: string | null }>();
  return results.map(({ text, ...r }) => ({ ...r, narration: text }));
}
