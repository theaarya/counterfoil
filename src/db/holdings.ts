import type { Holding } from "../importers/holdings";
import { BROKERS_KNOWN } from "../lib/banks";
import { nowIso } from "../lib/dates";
import { majorToMinor } from "../lib/money";
import { accountStatements, type AccountSpec } from "./ingest";

// What an account holds, as its broker or its file says today. A snapshot has no trades behind it, so it gives values and
// gain but no yearly return. The same holding often shows up twice (a broker's own connection and the CAS that lists every
// demat), and counting it twice is the worst thing this could do, so each is checked against what is here already.

export interface Snapshot {
  account: AccountSpec;
  holdings: Holding[];
  /** The day the units and prices are from. */
  asOf: string;
  source: string;
  /** True for a connection read each night: it takes over from a file that has the same holding. */
  live: boolean;
  /** False when the list may be only the shares or only the funds of the account; what it has none of then stays. */
  whole: boolean;
  /** Accounts listed beside this one in the same statement: whatever they hold is a holding of its own. */
  beside?: readonly string[];
}

export interface SnapshotStored {
  stored: number;
  /** Named, held already through another account or its trades, and not counted again. */
  already: string[];
  /** Those of them whose units there are different. */
  differs: string[];
  /** Named, held in another account too in a different number: likely two holdings, worth a look. */
  alsoElsewhere: string[];
  closed: number;
  /** True when a newer list is already here, so nothing was changed. */
  older: boolean;
}

/** Units this close are the same holding. */
const SAME_UNITS = 0.001;

export interface Elsewhere {
  instrumentId: number;
  accountId: string;
  platform: string;
  masked: string | null;
  units: number;
  traded: number;
}

const sameUnits = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * SAME_UNITS;
/** Of several records that could be this holding, the ones with its units, or else the nearest. */
export function nearest<T extends { units: number }>(records: T[], units: number): T[] {
  const equal = records.filter((r) => sameUnits(r.units, units));
  return equal.length > 0 ? equal : [...records].sort((a, b) => Math.abs(a.units - units) - Math.abs(b.units - units)).slice(0, 1);
}

const isBroker = (platform: string) => (BROKERS_KNOWN as readonly string[]).includes(platform);
/**
 * Whether a record elsewhere could be this same holding. A fund counts once wherever it shows up, since a registrar's
 * statement and every app list the same folios. A share at two named brokers is two holdings; at one broker it is one,
 * unless the two accounts have different numbers.
 */
function couldBeSame(e: Elsewhere, h: Holding, account: AccountSpec): boolean {
  if (e.accountId === account.id || h.kind === "mf") return true;
  if (e.platform === account.platform) return e.masked === null || !account.maskedNumber || e.masked === account.maskedNumber;
  return sameUnits(e.units, h.units) && !(isBroker(e.platform) && isBroker(account.platform));
}

/** The day an account's list was from, so an older statement added later doesn't undo a newer one. */
const heldOnKey = (accountId: string) => `held_on:${accountId}`;

/** Instruments by ISIN, else by symbol: an Indian share known by both is one instrument. Returns the id of each holding, in order. */
async function ensureInstruments(db: D1Database, holdings: Holding[]): Promise<number[]> {
  const bySymbol = await db
    .prepare("SELECT id, symbol, currency FROM instruments WHERE symbol IN (SELECT value FROM json_each(?)) AND kind IN ('stock', 'etf')")
    .bind(JSON.stringify(holdings.filter((h) => h.isin === null).map((h) => h.symbol)))
    .all<{ id: number; symbol: string; currency: string }>();
  const taxClass = (h: Holding) => (h.kind === "commodity" || h.assetClass !== "equity" || h.currency !== "INR" ? (h.assetClass === "debt" ? "debt" : "other") : "equity");
  const known = holdings.map((h) => (h.isin === null ? bySymbol.results.find((k) => k.symbol === h.symbol && k.currency === h.currency)?.id : undefined));
  const fresh = holdings.filter((_, i) => known[i] === undefined);
  const made = fresh.length
    ? await db.batch<{ id: number }>(
        fresh.map((h) =>
          db
            .prepare(
              `INSERT INTO instruments (isin, symbol, name, kind, asset_class, currency, ticker, tax_class) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT ${h.isin === null ? "(kind, symbol) WHERE isin IS NULL" : "(isin)"} DO UPDATE SET name = COALESCE(instruments.name, excluded.name), ticker = COALESCE(instruments.ticker, excluded.ticker)
               RETURNING id`,
            )
            .bind(h.isin, h.symbol, h.name, h.kind, h.assetClass, h.currency, h.ticker, taxClass(h)),
        ),
      )
    : [];
  const ids = made.map((r) => r.results[0]?.id as number);
  return known.map((id) => id ?? (ids.shift() as number));
}

/** What the account holds now: whatever isn't in the list any more is closed. */
export async function storeSnapshot(db: D1Database, { account, holdings, asOf, source, live, whole, beside = [] }: Snapshot): Promise<SnapshotStored> {
  const owner = account.owners[0]?.personId;
  if (!owner) throw new Error("A snapshot needs an owner");
  const heldOn = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(heldOnKey(account.id)).first<string>("value");
  if (heldOn !== null && asOf < heldOn) return { stored: 0, already: [], differs: [], alsoElsewhere: [], closed: 0, older: true };
  const ids = await ensureInstruments(db, holdings);
  await db.batch(accountStatements(db, account));
  const [held] = await db.batch<Elsewhere>([
    db
      .prepare(
        `SELECT t.instrument_id AS instrumentId, t.account_id AS accountId, a.platform, a.masked_number AS masked, SUM(t.units) AS units, MAX(t.traded) AS traded
         FROM (SELECT instrument_id, account_id, quantity_open AS units, 1 AS traded FROM lots WHERE quantity_open > 0
               UNION ALL SELECT instrument_id, account_id, quantity, 0 FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active' AND account_id <> ?1) t
         JOIN accounts a ON a.id = t.account_id AND a.closed_on IS NULL
         WHERE t.instrument_id IN (SELECT value FROM json_each(?2)) AND EXISTS (SELECT 1 FROM account_owners o WHERE o.account_id = t.account_id AND o.person_id = (SELECT COALESCE((SELECT person_id FROM account_owners WHERE account_id = ?1 AND person_id = ?3), (SELECT person_id FROM account_owners WHERE account_id = ?1 LIMIT 1))))
         GROUP BY t.instrument_id, t.account_id`,
      )
      .bind(account.id, JSON.stringify(ids), owner),
  ]);
  const already: string[] = [];
  const differs: string[] = [];
  const alsoElsewhere: string[] = [];
  const keep: { holding: Holding; id: number }[] = [];
  const takeOver: D1PreparedStatement[] = [];
  for (const [i, holding] of holdings.entries()) {
    const id = ids[i] as number;
    const others = (held?.results ?? []).filter((e) => e.instrumentId === id && (e.accountId === account.id || !beside.includes(e.accountId)));
    const same = nearest(others.filter((e) => couldBeSame(e, holding, account)), holding.units);
    const name = holding.name ?? holding.symbol;
    if (same.some((e) => e.traded) || (!live && same.length > 0)) {
      already.push(name);
      if (!same.some((e) => sameUnits(e.units, holding.units))) differs.push(name);
      continue;
    }
    if (others.some((e) => !same.includes(e) && !sameUnits(e.units, holding.units))) alsoElsewhere.push(name);
    for (const e of same) takeOver.push(db.prepare("UPDATE manual_assets SET status = 'closed' WHERE account_id = ? AND instrument_id = ? AND kind = 'fixed_holding' AND status = 'active'").bind(e.accountId, id));
    keep.push({ holding, id });
  }
  const listed = JSON.stringify([...new Set(holdings.map((h) => (h.kind === "mf" ? 1 : 0)))]);
  const [gone] = await db.batch([
    db
      .prepare("UPDATE manual_assets SET status = 'closed' WHERE account_id = ? AND kind = 'fixed_holding' AND status = 'active' AND instrument_id NOT IN (SELECT value FROM json_each(?)) AND (? OR (SELECT kind = 'mf' FROM instruments WHERE id = instrument_id) IN (SELECT value FROM json_each(?)))")
      .bind(account.id, JSON.stringify(keep.map((k) => k.id)), whole ? 1 : 0, listed),
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(heldOnKey(account.id), asOf, nowIso()),
    ...takeOver,
    ...keep.flatMap(({ holding: h, id }) => [
      db
        .prepare(
          `INSERT INTO manual_assets (person_id, kind, label, currency, account_id, instrument_id, quantity, cost_minor)
           VALUES ((SELECT person_id FROM account_owners WHERE account_id = ?1 ORDER BY person_id = ?2 DESC LIMIT 1), 'fixed_holding', ?3, ?4, ?1, ?5, ?6, ?7)
           ON CONFLICT (account_id, instrument_id) WHERE kind = 'fixed_holding' AND status = 'active'
           DO UPDATE SET quantity = excluded.quantity, cost_minor = COALESCE(excluded.cost_minor, manual_assets.cost_minor), label = excluded.label`,
        )
        .bind(account.id, owner, h.name ?? h.symbol, h.currency, id, h.units, h.averageCost === null ? null : majorToMinor(h.units * h.averageCost)),
      // A real quote for the day, when there is one, stands.
      ...(h.price !== null && h.price > 0
        ? [db.prepare("INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (instrument_id, price_date) DO NOTHING").bind(id, asOf, h.price, h.currency, source, nowIso())]
        : []),
    ]),
  ]);
  return { stored: keep.length, already, differs, alsoElsewhere, closed: gone?.meta.changes ?? 0, older: false };
}
