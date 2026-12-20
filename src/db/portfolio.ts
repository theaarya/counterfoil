import { z } from "zod";
import { parseTrades, TRADE_KINDS, type PlainTrade } from "../importers/trades";
import { guessInstrument } from "../importers/zerodha";
import { FormError, pastDate } from "../lib/inputs";
import { majorToMinor } from "../lib/money";
import { sameOwnerSql } from "../valuation/events";
import { OWN_KINDS, type OwnKind } from "../valuation/own";

// What only its owner can tell Counterfoil: balances no source reports, and trades a source missed. Writes to our own
// database only.

const rupees = z.number().nonnegative().max(1e11);

export const ownBalanceInput = z.object({
  personId: z.string().min(1).max(40),
  kind: z.enum(Object.keys(OWN_KINDS) as [OwnKind, ...OwnKind[]]),
  label: z.string().trim().min(1).max(120),
  balance: rupees,
  monthly: rupees.default(0),
  ratePct: z.number().min(-60).max(60).default(0),
  asOf: pastDate,
});

export async function addOwnBalance(db: D1Database, input: z.input<typeof ownBalanceInput>): Promise<number> {
  const b = ownBalanceInput.parse(input);
  // Both in one transaction; inside it, MAX(id) is the row just made.
  const [made] = await db.batch<{ id: number }>([
    db.prepare("INSERT INTO own_balances (person_id, kind, label) VALUES (?, ?, ?) RETURNING id").bind(b.personId, b.kind, b.label),
    readingStatement(db, null, b),
  ]);
  return (made!.results[0] as { id: number }).id;
}

const readingStatement = (db: D1Database, id: number | null, b: { balance: number; monthly: number; ratePct: number; asOf: string }) =>
  db
    .prepare(
      `INSERT INTO own_readings (balance_id, as_of, balance_minor, monthly_minor, rate_pct)
       SELECT id, ?2, ?3, ?4, ?5 FROM own_balances WHERE id = COALESCE(?1, (SELECT MAX(id) FROM own_balances)) AND closed_on IS NULL
       ON CONFLICT (balance_id, as_of) DO UPDATE SET balance_minor = excluded.balance_minor, monthly_minor = excluded.monthly_minor, rate_pct = excluded.rate_pct, typed_at = excluded.typed_at`,
    )
    .bind(id, b.asOf, majorToMinor(b.balance), majorToMinor(b.monthly), b.ratePct);

const ownBalanceUpdate = ownBalanceInput.pick({ balance: true, monthly: true, ratePct: true, asOf: true }).extend({ id: z.coerce.number().int() });

/** Types a balance again, as of a day; the days before keep what they stood on. */
export async function updateOwnBalance(db: D1Database, input: z.input<typeof ownBalanceUpdate>): Promise<number> {
  const b = ownBalanceUpdate.parse(input);
  const { meta } = await readingStatement(db, b.id, b).run();
  if (!meta.changes) throw new FormError("That balance was already taken off");
  return b.id;
}

/** Takes it off net worth from today. The past keeps it, unless it was only typed today (a slip). */
export async function closeOwnBalance(db: D1Database, id: number, today: string): Promise<boolean> {
  const { meta } = await db.prepare("UPDATE own_balances SET closed_on = ? WHERE id = ? AND closed_on IS NULL").bind(today, id).run();
  return meta.changes > 0;
}

// ── Trades ──────────────────────────────────────────────────────

export interface TradeForm {
  accounts: { id: string; label: string; currency: string }[];
  instruments: { id: number; name: string }[];
}

/** Accounts built from trades. One whose source reports its units (INDmoney) keeps its own record of them. */
const TRADED_ACCOUNTS = "closed_on IS NULL AND kind IN ('demat', 'mf_folio', 'broker_us', 'crypto') AND NOT EXISTS (SELECT 1 FROM manual_assets m WHERE m.account_id = accounts.id AND m.kind = 'fixed_holding')";

/** Investment accounts and every holding ever seen, for the trade form. */
export async function tradeForm(db: D1Database): Promise<TradeForm> {
  const [accounts, instruments] = await db.batch<unknown>([
    db.prepare(`SELECT id, label, currency FROM accounts WHERE ${TRADED_ACCOUNTS} ORDER BY label`),
    db.prepare("SELECT id, COALESCE(name, symbol) AS name FROM instruments WHERE kind <> 'commodity' ORDER BY name COLLATE NOCASE"),
  ]);
  return { accounts: accounts!.results as TradeForm["accounts"], instruments: instruments!.results as TradeForm["instruments"] };
}

interface Known {
  id: number;
  isin: string | null;
  symbol: string;
  name: string | null;
  amfiCode: string | null;
  ticker: string | null;
  currency: string;
}

export interface TradesAdded {
  added: number;
  already: number;
  created: string[];
}

const TYPED = "typed";
/** The same trade from two sources can differ by rounding. */
const SAME_UNITS = 0.001;
const TRADES_PER_PASTE = 500;

interface Moved {
  date: string;
  kind: string;
  quantity: number;
}

/** The furthest sales ever got ahead of the units held, buys counting before sales on the same day. */
function mostOversold(moves: readonly Moved[]): number {
  const units = (m: Moved) => (m.kind === "sell" ? -m.quantity : m.kind === "dividend" ? 0 : m.quantity);
  let held = 0;
  let short = 0;
  for (const m of [...moves].sort((a, b) => a.date.localeCompare(b.date) || units(b) - units(a))) {
    held += units(m);
    short = Math.max(short, -held);
  }
  return short;
}

/**
 * Trades into one account. A trade any source already has (same holding, day, type and units) is left out. A symbol
 * Counterfoil has never held is refused unless `create` is set, so a typo can't make a holding.
 */
export async function addTrades(db: D1Database, accountId: string, trades: readonly (PlainTrade & { instrumentId?: number })[], create: boolean): Promise<TradesAdded> {
  if (trades.length === 0) throw new FormError("No trades found");
  if (trades.length > TRADES_PER_PASTE) throw new FormError(`Paste at most ${TRADES_PER_PASTE} trades at a time`);
  const [account, instruments, stored] = await db.batch<unknown>([
    db.prepare(`SELECT id, currency FROM accounts WHERE id = ? AND ${TRADED_ACCOUNTS}`).bind(accountId),
    db.prepare("SELECT id, isin, symbol, name, amfi_code AS amfiCode, ticker, currency FROM instruments"),
    db.prepare(`SELECT t.account_id AS accountId, t.instrument_id AS instrumentId, t.trade_date AS date, t.kind, t.quantity FROM inv_txns t WHERE t.instrument_id IS NOT NULL AND ${sameOwnerSql("t.account_id", "?")}`).bind(accountId, accountId),
  ]);
  const to = account!.results[0] as { id: string; currency: string } | undefined;
  if (!to) throw new FormError("Choose an investment account");
  const known = instruments!.results as Known[];
  const find = (text: string) => {
    const key = text.toUpperCase();
    const matches = (k: Known) => [k.isin, k.symbol, k.amfiCode, k.ticker, k.name].some((v) => v?.toUpperCase() === key);
    // The account's own currency first: one symbol can be listed here and abroad.
    return known.find((k) => matches(k) && k.currency === to.currency) ?? known.find(matches);
  };
  const missing = [...new Set(trades.filter((t) => t.instrumentId === undefined && !find(t.symbol)).map((t) => t.symbol.toUpperCase()))];
  if (missing.length > 0 && !create) throw new FormError(`Never held before: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}. Check the spelling, or tick "new holding" to add ${missing.length === 1 ? "it" : "them"}`);
  if (missing.some((s) => !/^[A-Z0-9.&~-]{1,30}$/.test(s))) throw new FormError("A new holding needs its exchange symbol, such as INFY or NVDA");
  if (missing.length > 0) {
    const made = await db.batch<Known>(
      missing.map((symbol) => {
        const guess = to.currency === "INR" ? guessInstrument(symbol, "EQ", true) : { kind: "stock", assetClass: "equity", ticker: symbol };
        return db
          .prepare("INSERT INTO instruments (symbol, kind, asset_class, currency, ticker, tax_class) VALUES (?, ?, ?, ?, ?, ?) RETURNING id, isin, symbol, name, amfi_code AS amfiCode, ticker, currency")
          .bind(symbol, guess.kind, guess.assetClass, to.currency, guess.ticker, to.currency === "INR" && guess.assetClass === "equity" ? "equity" : "other");
      }),
    );
    known.push(...made.flatMap((r) => r.results));
  }
  const before = stored!.results as (Moved & { accountId: string; instrumentId: number })[];
  const had = before.slice();
  const fresh: (Moved & { instrumentId: number; name: string })[] = [];
  const writes: D1PreparedStatement[] = [];
  let already = 0;
  for (const t of trades) {
    const instrument = t.instrumentId === undefined ? find(t.symbol) : known.find((k) => k.id === t.instrumentId);
    if (!instrument) throw new FormError("Choose what was traded");
    const same = had.findIndex((h) => h.instrumentId === instrument.id && h.date === t.date && h.kind === t.kind && Math.abs(h.quantity - t.units) <= t.units * SAME_UNITS);
    if (same >= 0) {
      // Each stored trade stands for one pasted trade, so two equal buys on a day are both kept.
      had.splice(same, 1);
      already++;
      continue;
    }
    fresh.push({ instrumentId: instrument.id, name: instrument.name ?? instrument.symbol, date: t.date, kind: t.kind, quantity: t.units });
    writes.push(
      db
        .prepare(
          `INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, price, amount_minor, fees_minor, currency, source, dedupe_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '${TYPED}', ?)`,
        )
        .bind(to.id, instrument.id, t.date, t.kind, t.units, t.price, t.kind === "bonus" ? 0 : majorToMinor(t.units * t.price), majorToMinor(t.fees), instrument.currency, `${TYPED}:${crypto.randomUUID()}`),
    );
  }
  for (const sold of fresh.filter((t) => t.kind === "sell")) {
    const all = [...before.filter((h) => h.accountId === to.id), ...fresh].filter((h) => h.instrumentId === sold.instrumentId);
    const short = mostOversold(all);
    if (short > sold.quantity * SAME_UNITS) throw new FormError(`That sells ${Number(short.toFixed(4))} more ${sold.name} than this account held by then. Add its buys first, or check the units`);
  }
  if (writes.length > 0) await db.batch(writes);
  return { added: writes.length, already, created: missing };
}

const tradeInput = z.object({
  accountId: z.string().min(1).max(80),
  instrumentId: z.coerce.number().int().optional(),
  symbol: z.string().trim().max(60).optional(),
  kind: z.enum(TRADE_KINDS),
  date: pastDate,
  units: z.number().positive().max(1e10),
  price: z.number().nonnegative().max(1e10).default(0),
  fees: z.number().nonnegative().max(1e9).default(0),
  create: z.string().optional(),
});

export async function addTrade(db: D1Database, input: z.input<typeof tradeInput>): Promise<TradesAdded> {
  const t = tradeInput.parse(input);
  if (t.instrumentId === undefined && !t.symbol) throw new FormError("Choose what was traded, or type its symbol");
  if (t.price === 0 && t.kind !== "bonus") throw new FormError("Price is needed");
  return addTrades(db, t.accountId, [{ date: t.date, symbol: t.symbol ?? "", kind: t.kind, units: t.units, price: t.price, fees: t.fees, ...(!t.symbol && { instrumentId: t.instrumentId }) }], t.create !== undefined);
}

const pasteInput = z.object({ accountId: z.string().min(1).max(80), csv: z.string().min(1).max(200_000), create: z.string().optional() });

export async function pasteTrades(db: D1Database, input: z.input<typeof pasteInput>): Promise<TradesAdded> {
  const p = pasteInput.parse(input);
  let trades: PlainTrade[];
  try {
    trades = parseTrades(p.csv);
  } catch (error) {
    throw new FormError(error instanceof Error ? error.message : "Could not read that");
  }
  return addTrades(db, p.accountId, trades, p.create !== undefined);
}

/** Takes off a trade typed or pasted in here. A source's own trades stay. */
export async function removeTypedTrade(db: D1Database, id: number): Promise<boolean> {
  const [, , gone] = await db.batch([
    db.prepare(`DELETE FROM realised_gains WHERE buy_txn_id IN (SELECT id FROM inv_txns WHERE id = ?1 AND source = '${TYPED}') OR sell_txn_id IN (SELECT id FROM inv_txns WHERE id = ?1 AND source = '${TYPED}')`).bind(id),
    db.prepare(`DELETE FROM lots WHERE buy_txn_id IN (SELECT id FROM inv_txns WHERE id = ? AND source = '${TYPED}')`).bind(id),
    db.prepare(`DELETE FROM inv_txns WHERE id = ? AND source = '${TYPED}'`).bind(id),
  ]);
  return (gone?.meta.changes ?? 0) > 0;
}
