import type { BankStatement } from "../importers/types";
import { matchBankTransfers, matchRemittances, TRANSFER_MATCH_WINDOW_DAYS, type BankLeg } from "../importers/transfers";
import { guessInstrument, type ZerodhaTrade } from "../importers/zerodha";
import { addDays } from "../lib/dates";
import { createFxLookup } from "../valuation/fx";

// D1 writes for parsed imports. Every insert is idempotent (ON CONFLICT DO NOTHING on the
// dedupe key), so re-running an import or uploading an overlapping statement adds only new rows.
// Each operation's writes go in one db.batch(): one transaction, and one query against D1's
// per-invocation limit however many statements it holds.

export interface PersonSpec {
  id: string;
  displayName: string;
}

export interface AccountSpec {
  id: string;
  kind: "bank" | "demat" | "mf_folio" | "broker_us" | "crypto" | "wallet";
  platform: string;
  label: string;
  maskedNumber?: string | null;
  currency?: string;
  source: "linked" | "indmoney" | "statement" | "tradebook" | "manual";
  externalId?: string | null;
  owners: { personId: string; share: number }[];
  /** Set the owners only while the account has none, so a later correction in D1 stands (linked accounts).
   *  Otherwise `owners` is the whole truth: anyone not listed is removed. */
  ownersIfNew?: boolean;
}

/** What kind of file an import was. `imports.kind` keeps its first words for the ones it knew. */
export type FileFormat = "zerodha_tradebook" | "sbi_xlsx" | "dcb_pdf" | "statement" | "trades" | "holdings" | "cas";
const KINDS_KNOWN: readonly string[] = ["zerodha_tradebook", "sbi_xlsx", "dcb_pdf"];

export interface ImportSummary {
  importId: number;
  parsed: number;
  inserted: number;
  duplicates: number;
  periodFrom: string | null;
  periodTo: string | null;
  warnings: string[];
}

const changesOf = (results: D1Result[]) => results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);

export async function ensurePeople(db: D1Database, people: PersonSpec[]): Promise<void> {
  await db.batch(people.map((p) => db.prepare("INSERT INTO people (id, display_name) VALUES (?, ?) ON CONFLICT (id) DO NOTHING").bind(p.id, p.displayName)));
}

export async function ensureAccount(db: D1Database, spec: AccountSpec): Promise<void> {
  await db.batch(accountStatements(db, spec));
}

/** Upserts for an account and its owners, for callers that fold them into a larger batch. */
export function accountStatements(db: D1Database, spec: AccountSpec): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO accounts (id, kind, platform, label, masked_number, currency, source, external_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           masked_number = COALESCE(excluded.masked_number, accounts.masked_number),
           platform = excluded.platform,
           label = excluded.label`,
      )
      .bind(
        spec.id,
        spec.kind,
        spec.platform,
        spec.label,
        spec.maskedNumber ?? null,
        spec.currency ?? "INR",
        spec.source,
        spec.externalId ?? null,
      ),
    ...(spec.ownersIfNew
      ? []
      : [
          db
            .prepare("DELETE FROM account_owners WHERE account_id = ? AND person_id NOT IN (SELECT value FROM json_each(?))")
            .bind(spec.id, JSON.stringify(spec.owners.map((o) => o.personId))),
        ]),
    ...spec.owners.map((o) =>
      spec.ownersIfNew
        ? db
            .prepare("INSERT INTO account_owners (account_id, person_id, share) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM account_owners WHERE account_id = ?)")
            .bind(spec.id, o.personId, o.share, spec.id)
        : db
            .prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET share = excluded.share")
            .bind(spec.id, o.personId, o.share),
    ),
  ];
}

export async function recordImport(
  db: D1Database,
  fields: { format: FileFormat; accountId: string | null; fileSha256: string | null; periodFrom: string | null; periodTo: string | null; parsed: number },
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO imports (kind, format, account_id, file_sha256, period_from, period_to, rows_parsed, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'failed') RETURNING id`,
    )
    .bind(KINDS_KNOWN.includes(fields.format) ? fields.format : "manual", fields.format, fields.accountId, fields.fileSha256, fields.periodFrom, fields.periodTo, fields.parsed)
    .first<{ id: number }>();
  if (!row) throw new Error("imports insert returned no id");
  return row.id;
}

/**
 * Last statement of an import's batch: flips the import from 'failed' (its state until every row is
 * written) to 'parsed' and counts what landed, so a failed batch leaves no half-imported file behind.
 */
function importDoneStatement(db: D1Database, importId: number, rowsTable: "bank_txns" | "inv_txns", warnings: string[]): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE imports SET status = 'parsed', error = ?,
         rows_inserted = (SELECT COUNT(*) FROM ${rowsTable} WHERE import_id = ?),
         rows_duplicate = rows_parsed - (SELECT COUNT(*) FROM ${rowsTable} WHERE import_id = ?)
       WHERE id = ?`,
    )
    .bind(warnings.length > 0 ? warnings.join("; ") : null, importId, importId, importId);
}

export async function importBankStatement(
  db: D1Database,
  params: { accountId: string; kind: Extract<FileFormat, "sbi_xlsx" | "dcb_pdf" | "statement">; statement: BankStatement; fileSha256: string | null },
): Promise<ImportSummary> {
  const { accountId, kind, statement, fileSha256 } = params;
  const importId = await recordImport(db, {
    format: kind,
    accountId,
    fileSha256,
    periodFrom: statement.periodFrom,
    periodTo: statement.periodTo,
    parsed: statement.txns.length,
  });
  const rowInserts = statement.txns.map((t) =>
    db
      .prepare(
        `INSERT INTO bank_txns (account_id, txn_date, amount_minor, balance_minor, narration, ref_no, category, source, dedupe_key, import_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, dedupe_key) DO NOTHING`,
      )
      .bind(accountId, t.txnDate, t.amountMinor, t.balanceMinor, t.narration, t.refNo, t.category ?? null, kind, t.dedupeKey, importId),
  );
  const results = await db.batch([
    ...rowInserts,
    importDoneStatement(db, importId, "bank_txns", statement.warnings),
    ...(statement.maskedAccount
      ? [db.prepare("UPDATE accounts SET masked_number = ? WHERE id = ? AND masked_number IS NULL").bind(statement.maskedAccount, accountId)]
      : []),
  ]);
  const inserted = changesOf(results.slice(0, rowInserts.length));
  return {
    importId,
    parsed: statement.txns.length,
    inserted,
    duplicates: statement.txns.length - inserted,
    periodFrom: statement.periodFrom,
    periodTo: statement.periodTo,
    warnings: statement.warnings,
  };
}

/** Upserts instruments by ISIN and returns isin → id, in one batch. */
async function ensureTradebookInstruments(db: D1Database, trades: ZerodhaTrade[]): Promise<Map<string, number>> {
  const byIsin = new Map<string, { trade: ZerodhaTrade; onNse: boolean }>();
  for (const trade of trades) {
    const seen = byIsin.get(trade.isin);
    byIsin.set(trade.isin, { trade: seen?.trade ?? trade, onNse: (seen?.onNse ?? false) || trade.exchange === "NSE" });
  }
  if (byIsin.size === 0) return new Map();
  const results = await db.batch<{ id: number; isin: string }>(
    [...byIsin.entries()].map(([isin, { trade, onNse }]) => {
      const guess = guessInstrument(trade.symbol, trade.segment, onNse);
      // Gold ETFs are taxed as non-equity; MF tax class is refined with the AMFI category.
      const taxClass = guess.assetClass === "gold" ? "other" : "equity";
      // DO UPDATE (never DO NOTHING) so RETURNING yields the id for existing rows too.
      return db
        .prepare(
          `INSERT INTO instruments (isin, symbol, name, kind, asset_class, currency, ticker, tax_class)
           VALUES (?, ?, ?, ?, ?, 'INR', ?, ?)
           ON CONFLICT (isin) DO UPDATE SET ticker = CASE WHEN instruments.ticker LIKE '%.BO' AND excluded.ticker LIKE '%.NS' THEN excluded.ticker ELSE COALESCE(instruments.ticker, excluded.ticker) END
           RETURNING id, isin`,
        )
        .bind(isin, trade.symbol, trade.segment === "MF" ? trade.symbol : null, guess.kind, guess.assetClass, guess.ticker, taxClass);
    }),
  );
  return new Map(results.flatMap((r) => r.results.map((row) => [row.isin, row.id] as const)));
}

export async function importTradebook(
  db: D1Database,
  params: { accountId: string; trades: ZerodhaTrade[]; fileSha256: string | null; format?: Extract<FileFormat, "zerodha_tradebook" | "trades" | "cas"> },
): Promise<ImportSummary> {
  const { accountId, trades, fileSha256, format = "zerodha_tradebook" } = params;
  const dates = trades.map((t) => t.tradeDate).sort();
  const periodFrom = dates[0] ?? null;
  const periodTo = dates.at(-1) ?? null;
  const importId = await recordImport(db, { format, accountId, fileSha256, periodFrom, periodTo, parsed: trades.length });
  const instrumentIds = await ensureTradebookInstruments(db, trades);
  const rowInserts = trades.map((t) =>
    db
      .prepare(
        `INSERT INTO inv_txns (account_id, instrument_id, trade_date, executed_at, kind, quantity, price, amount_minor, currency, source, source_ref, dedupe_key, import_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?) ON CONFLICT (account_id, dedupe_key) DO NOTHING`,
      )
      .bind(accountId, instrumentIds.get(t.isin) ?? null, t.tradeDate, t.executedAt, t.side, t.quantity, t.price, t.amountMinor, format, t.tradeId, t.dedupeKey, importId),
  );
  const results = await db.batch([...rowInserts, importDoneStatement(db, importId, "inv_txns", [])]);
  const inserted = changesOf(results.slice(0, rowInserts.length));
  return { importId, parsed: trades.length, inserted, duplicates: trades.length - inserted, periodFrom, periodTo, warnings: [] };
}

/** Review-queue insert; repeat runs with the same subject add nothing. */
/** Opens a review item, or refreshes its text and reopens it if the same problem was seen before. */
export function reviewItemStatement(db: D1Database, kind: string, subject: string, detail: string): D1PreparedStatement {
  return db
    .prepare("INSERT INTO review_queue (kind, subject, detail) VALUES (?, ?, ?) ON CONFLICT (kind, subject) DO UPDATE SET detail = excluded.detail, resolved_at = NULL")
    .bind(kind, subject, detail);
}

/** For a check that sees every case of its kind at once: resolves that kind's open items not in `stillOpen`. */
export function resolveReviewItemsStatement(db: D1Database, kind: string, stillOpen: string[]): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE review_queue SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE kind = ? AND resolved_at IS NULL AND subject NOT IN (SELECT value FROM json_each(?))`,
    )
    .bind(kind, JSON.stringify(stillOpen));
}

export interface DateRange {
  from: string;
  to: string;
}

// The daily run links recent rows, and rows that arrived late in the last week (a newly linked account brings a
// year of history at once); statement imports link their own period when they land.
export const DAILY_LINK_LOOKBACK_DAYS = 14;
const LATE_ROWS_DAYS = 7;

/** The dates the nightly run links own transfers over. */
export async function dailyLinkRange(db: D1Database, asOf: string): Promise<DateRange> {
  const recent = addDays(asOf, -DAILY_LINK_LOOKBACK_DAYS);
  const late = await db
    .prepare("SELECT MIN(txn_date) AS d FROM bank_txns WHERE created_at >= ? AND transfer_group IS NULL")
    .bind(addDays(asOf, -LATE_ROWS_DAYS))
    .first<string | null>("d");
  return { from: late && late < recent ? late : recent, to: asOf };
}
// Days a fetched FX table reaches back before the window, so a weekend or holiday still finds a rate.
const FX_LOOKBACK_DAYS = 10;

/**
 * Links own-account transfer legs (bank ↔ bank, bank ↔ broker deposit) not linked yet. With a range,
 * only rows in it (plus the match window on each side) are read; without one, all of history.
 */
export async function linkOwnTransfers(db: D1Database, range?: DateRange): Promise<{ bankPairs: number; remittancePairs: number; ambiguous: number }> {
  const from = range ? addDays(range.from, -TRANSFER_MATCH_WINDOW_DAYS) : "0000-01-01";
  const to = range ? addDays(range.to, TRANSFER_MATCH_WINDOW_DAYS) : "9999-12-31";
  const [legs, deposits, fxRows] = await Promise.all([
    db
      .prepare(
        `SELECT id, account_id AS accountId, txn_date AS txnDate, amount_minor AS amountMinor, COALESCE(narration, '') AS narration, category
         FROM bank_txns WHERE transfer_group IS NULL AND txn_date BETWEEN ? AND ?`,
      )
      .bind(from, to)
      .all<BankLeg>(),
    db
      .prepare(
        `SELECT id, account_id AS accountId, trade_date AS tradeDate, amount_minor AS amountMinor, currency
         FROM inv_txns WHERE kind = 'deposit' AND transfer_group IS NULL AND trade_date BETWEEN ? AND ?`,
      )
      .bind(from, to)
      .all<{ id: number; accountId: string; tradeDate: string; amountMinor: number; currency: string }>(),
    db
      .prepare("SELECT base, rate_date AS rateDate, rate FROM fx_daily WHERE quote = 'INR' AND rate_date BETWEEN ? AND ?")
      .bind(range ? addDays(from, -FX_LOOKBACK_DAYS) : from, to)
      .all<{ base: string; rateDate: string; rate: number }>(),
  ]);
  const bank = matchBankTransfers(legs.results);
  const matchedBankIds = new Set(bank.pairs.flatMap((p) => [p.debitId, p.creditId]));
  const remit = matchRemittances(
    legs.results.filter((l) => !matchedBankIds.has(l.id)),
    deposits.results,
    createFxLookup(fxRows.results),
  );
  const linkBankLeg = (group: string, id: number) =>
    db.prepare("UPDATE bank_txns SET transfer_group = ?, category = 'transfer' WHERE id = ?").bind(group, id);
  const writes = [
    ...bank.pairs.flatMap(({ debitId, creditId }) => [debitId, creditId].map((id) => linkBankLeg(`bank-${debitId}-${creditId}`, id))),
    ...remit.pairs.flatMap(({ debitId, depositId }) => [
      linkBankLeg(`remit-${debitId}-${depositId}`, debitId),
      db.prepare("UPDATE inv_txns SET transfer_group = ? WHERE id = ?").bind(`remit-${debitId}-${depositId}`, depositId),
    ]),
    ...bank.ambiguousDebitIds.map((id) => reviewItemStatement(db, "transfer_ambiguous", `bank_txn:${id}`, "More than one own-account credit matches this debit")),
  ];
  if (writes.length > 0) await db.batch(writes);
  return { bankPairs: bank.pairs.length, remittancePairs: remit.pairs.length, ambiguous: bank.ambiguousDebitIds.length };
}
