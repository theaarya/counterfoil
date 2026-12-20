import { z } from "zod";
import { nowIso } from "../lib/dates";
import { FormError } from "../lib/inputs";

// A payment's tag, changed on the page it is listed on. Tags live in this app's own database; nothing is sent anywhere.

type Direction = "INCOMING" | "OUTGOING";
export interface Tag {
  id: string;
  name: string;
  /** The directions it may be put on. */
  type: Direction[];
}

const OUT = "Groceries,Food & Drinks,Home,Rent,Bill,Subscription,Services,Transport,Travel,Shopping,Entertainment,Events,Personal,Pet Care,Medical,Fitness,Insurance,EMI,Credit Bill,Hidden Charges,Tax,Children,Support,Donation,Investment,Savings,Lent,Cash Withdrawal,Misc.";
const IN = "Salary,Earnings,Business,Interest,Dividends,Redemption,Refund,Cashback,Borrowed,Cash Deposit";
const EITHER = "Gift,Return";
const tagsFor = (names: string, type: Direction[]): Tag[] => names.split(",").map((name) => ({ id: name.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-$/, ""), name, type }));
/** Every tag a payment can take. src/db/queries.ts says which of them count as earned, invested or neither. */
export const TAGS: readonly Tag[] = [...tagsFor(OUT, ["OUTGOING"]), ...tagsFor(IN, ["INCOMING"]), ...tagsFor(EITHER, ["OUTGOING", "INCOMING"])];

const UNDO = "tag_undo";
/** A payee's payments changed in one go. */
export const MAX_TAGGED = 200;

export interface TaggedRow {
  id: number;
  txnDate: string;
  amountMinor: number;
  narration: string | null;
  merchant: string | null;
  category: string | null;
  accountLabel: string;
  paired: number;
}

const ROW_SQL = `SELECT t.id, t.txn_date AS txnDate, t.amount_minor AS amountMinor, t.narration, t.merchant, t.category, a.label AS accountLabel,
    t.transfer_group IS NOT NULL AS paired
  FROM bank_txns t JOIN accounts a ON a.id = t.account_id`;

export interface TagChoice {
  row: TaggedRow;
  /** Other payments to the same payee, in the same direction, with the same tag: what "all of them" changes. */
  others: TaggedRow[];
  categories: Tag[];
  /** Set when this payment's own tag was changed a moment ago and the others follow it: what that change can put back. */
  changed: UndoEntry[] | null;
  /** Every change that can still be put back. */
  changes: Change[];
}

/**
 * One payment, the others like it, and the tags it can take; null when there is no such payment. `was` is the tag it had
 * before a change just made ("" for none): the others are then those still under it.
 */
export async function tagChoice(db: D1Database, id: number, payee: (row: TaggedRow) => string, was?: string): Promise<TagChoice | null> {
  const [one, last] = await db.batch<unknown>([db.prepare(`${ROW_SQL} WHERE t.id = ?`).bind(id), db.prepare("SELECT value FROM settings WHERE key = ?").bind(UNDO)]);
  const row = one!.results[0] as TaggedRow | undefined;
  if (!row) return null;
  const changes = changesOf((last?.results[0] as { value: string } | undefined)?.value);
  const direction: Direction = row.amountMinor < 0 ? "OUTGOING" : "INCOMING";
  // Payees read off the bank text aren't stored, so the latest of this direction are read and told apart here.
  const { results } = await db
    .prepare(`${ROW_SQL} WHERE t.id <> ?1 AND (t.amount_minor < 0) = ?2 AND t.transfer_group IS NULL AND t.category IS ?3 AND (t.merchant IS ?4 OR ?4 IS NULL) ORDER BY t.txn_date DESC LIMIT 500`)
    .bind(id, row.amountMinor < 0 ? 1 : 0, was === undefined ? row.category : was || null, row.merchant)
    .all<TaggedRow>();
  const name = payee(row);
  return {
    row,
    others: results.filter((r) => payee(r) === name).slice(0, MAX_TAGGED - 1),
    categories: TAGS.filter((t) => t.type.includes(direction)),
    changed: was === undefined ? null : (changes.find((k) => k.on === id)?.entries ?? []),
    changes,
  };
}

const undoEntry = z.object({ id: z.number(), category: z.string().nullable() });
type UndoEntry = z.infer<typeof undoEntry>;
/** A change that can be put back: the payment it was made on, and every payment it touched with the tag it had. */
const change = z.object({ on: z.number(), entries: z.array(undoEntry) });
type Change = z.infer<typeof change>;
/** The latest changes, oldest first: two open pages each undo their own. */
const CHANGES_KEPT = 5;
const changesOf = (stored: string | null | undefined): Change[] => (stored ? z.array(change).catch([]).parse(JSON.parse(stored)) : []);

const keep = (db: D1Database, changes: readonly Change[]) =>
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(UNDO, JSON.stringify(changes), nowIso());
const setTag = (db: D1Database, id: number, category: string | null) => db.prepare("UPDATE bank_txns SET category = ? WHERE id = ?").bind(category, id);

/** Files one payment, or it and the others like it, under a tag, and returns those changed. */
export async function changeTag(db: D1Database, choice: TagChoice, tagId: string, all: boolean): Promise<{ id: number; category: string | null }[]> {
  const to = choice.categories.find((c) => c.id === tagId);
  if (!to) throw new FormError("Choose a tag from the list");
  if (choice.row.paired) throw new FormError("This is a move between your own accounts, so it has no tag of its own");
  // The others of a payment changed a moment ago: one undo then puts both steps back.
  const rows = choice.changed ? choice.others : all ? [choice.row, ...choice.others] : [choice.row];
  const entries: UndoEntry[] = [...(choice.changed ?? []), ...rows.map(({ id, category }) => ({ id, category }))];
  const changes = [...choice.changes.filter((c) => c.on !== choice.row.id), ...(entries.length > 0 ? [{ on: choice.row.id, entries }] : [])].slice(-CHANGES_KEPT);
  await db.batch([...rows.map((r) => setTag(db, r.id, to.name)), keep(db, changes)]);
  return rows.map((r) => ({ id: r.id, category: to.name }));
}

/**
 * Puts back the change made on one payment. A payment changed again since keeps its newer tag. Returns the payments with
 * the tags they have again; none when there is nothing to undo.
 */
export async function undoTag(db: D1Database, on: number): Promise<{ id: number; category: string | null }[]> {
  const changes = changesOf(await db.prepare("SELECT value FROM settings WHERE key = ?").bind(UNDO).first<string>("value"));
  const at = changes.findIndex((c) => c.on === on);
  if (at < 0) return [];
  const newer = new Set(changes.slice(at + 1).flatMap((c) => c.entries.map((e) => e.id)));
  const entries = (changes[at] as Change).entries.filter((e) => !newer.has(e.id));
  await db.batch([...entries.map((e) => setTag(db, e.id, e.category)), keep(db, changes.filter((c) => c.on !== on))]);
  return entries;
}
