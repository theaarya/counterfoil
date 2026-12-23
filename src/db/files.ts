import { z } from "zod";
import type { CasFile, PdfRead } from "../importers/cas-shape";
import { classify, type Holding, type HoldingsRead, merged, NEEDS_ISIN, parseHoldingsGrid } from "../importers/holdings";
import { isStatementGrid, parseStatementGrid, parseStatementLines } from "../importers/statement";
import { FileError, otherSheets, readTable } from "../importers/table";
import { isTradeFile, parseTradeFile } from "../importers/trades";
import { type BankStatement, withOrdinalKeys } from "../importers/types";
import type { ZerodhaTrade } from "../importers/zerodha";
import { bankPlatform, BROKERS_KNOWN } from "../lib/banks";
import { istDate } from "../lib/dates";
import { majorToMinor } from "../lib/money";
import { withIsins } from "../prices/nse";
import type { Fetcher } from "../prices/sources";
import { rebuildLots } from "../valuation/run";
import { nearest, storeSnapshot, type SnapshotStored } from "./holdings";
import { type AccountSpec, type DateRange, ensureAccount, ensurePeople, importBankStatement, importTradebook, linkOwnTransfers, recordImport } from "./ingest";

// One file from a bank, a broker or a registrar, told apart by what is in it, and put where it belongs.

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.number().finite().nullable();
const pdfRead = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("lines"), lines: z.array(z.string().max(2_000)).max(60_000) }),
  z.object({
    kind: z.literal("cas"),
    to: day,
    notes: z.number().int(),
    funds: z
      .array(
        z.object({
          folio: z.string().max(60), isin: z.string().max(12).nullable(), name: z.string().max(300), open: z.number().finite(), units: z.number().finite(), nav: amount, cost: amount,
          trades: z.array(z.object({ date: day, units: z.number().finite(), amount, nav: amount })).max(5_000),
        }),
      )
      .max(500),
    demats: z.array(z.object({ broker: z.string().max(120), last4: z.string().max(4), holdings: z.array(z.object({ isin: z.string().length(12), name: z.string().max(300), units: z.number().finite(), price: amount, cost: amount })).max(2_000) })).max(50),
  }),
]);

/** What the page's PDF reader sent, checked like anything else that comes from outside. */
export function parsePdfRead(json: string): PdfRead {
  try {
    return pdfRead.parse(JSON.parse(json));
  } catch {
    throw new FileError("The PDF's text didn't arrive whole. Try again.");
  }
}

export type AddedFile = { content: Uint8Array } | { pdf: PdfRead };

export interface AddFileInput {
  file: AddedFile;
  sha256: string;
  personId: string;
  /** Someone not here yet, added along with the file once it proves readable; then personId isn't used. */
  newPerson?: string;
  /** The bank or broker, as typed; a CAS names its own. */
  platform: string;
  currency: "INR" | "USD";
  /** For the exchange's list of shares, when a file leaves out their ISINs. */
  fetcher?: Fetcher;
}

export interface FileAdded {
  /** One sentence for each thing that happened, for the page to show. */
  said: string[];
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "account";
const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const some = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));

type Place = Pick<AccountSpec, "kind" | "platform" | "label" | "source"> & { last4: string | null; currency?: string };

/** The account a file belongs to: the same person's, at the same place, with the same last digits; a new one when there is none. */
async function accountFor(db: D1Database, personId: string, place: Place, taken: readonly string[] = []): Promise<AccountSpec> {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.label, a.masked_number AS masked FROM accounts a JOIN account_owners o ON o.account_id = a.id AND o.person_id = ?
       WHERE a.kind = ? AND a.platform = ? AND a.source = ? AND a.closed_on IS NULL ORDER BY a.created_at, a.id`,
    )
    .bind(personId, place.kind, place.platform, place.source)
    .all<{ id: string; label: string; masked: string | null }>();
  const free = results.filter((a) => !taken.includes(a.id));
  const tail = (masked: string | null) => masked?.slice(-4) ?? null;
  const found = place.last4 === null ? (free.length === 1 ? free[0] : free.find((a) => a.masked === null)) : (free.find((a) => tail(a.masked) === place.last4) ?? free.find((a) => a.masked === null));
  const id = found?.id ?? `${slug(personId)}-${slug(place.platform)}-${place.last4 || crypto.randomUUID().slice(0, 4)}`;
  return { id, kind: place.kind, platform: place.platform, label: found?.label ?? place.label, maskedNumber: place.last4 ? `XXXX${place.last4}` : null, currency: place.currency ?? "INR", source: place.source, owners: [{ personId, share: 1 }], ownersIfNew: true };
}

async function addStatement(db: D1Database, input: AddFileInput, statement: BankStatement): Promise<FileAdded> {
  if (input.platform === "") throw new FileError("This is a bank statement. Say which bank it is from, then add it again.");
  // Typed as "SBI 1234" when the file itself doesn't say: guessing would mix two accounts at one bank.
  const typed = /^(.*?)\s*(\d{3,4})$/.exec(input.platform);
  const last4 = statement.maskedAccount?.slice(-4) ?? typed?.[2] ?? null;
  const bank = bankPlatform(typed?.[1] || input.platform);
  if (last4 === null) throw new FileError(`This file doesn't say which account it is for. Type the last 4 digits after the bank's name, like "${bank} 1234", and add it again.`);
  const personId = await whose(db, input);
  const account = await accountFor(db, personId, { kind: "bank", platform: bank, label: `${bank} ${last4}`, source: "statement", last4 });
  await ensureAccount(db, account);
  const done = await importBankStatement(db, { accountId: account.id, kind: "statement", statement, fileSha256: input.sha256 });
  await linkOwnTransfers(db, { from: statement.periodFrom, to: statement.periodTo } as DateRange);
  return { said: [`${account.label}: ${counted(done.inserted, "payment")} added${done.duplicates > 0 ? `, ${done.duplicates} already here` : ""}, ${done.periodFrom} to ${done.periodTo}.`, ...statement.warnings.map((w) => `Note: ${w}.`)] };
}

interface Listed {
  id: number;
  isin: string;
  name: string;
  units: number;
}
/** Holdings listed without trades, for one person: at one broker, or anywhere. */
const snapshotsAt = (db: D1Database, personId: string, isins: string[], platform: string | null) =>
  db
    .prepare(
      `SELECT m.id, i.isin, COALESCE(i.name, i.symbol) AS name, m.quantity AS units FROM manual_assets m JOIN instruments i ON i.id = m.instrument_id JOIN accounts a ON a.id = m.account_id
       WHERE m.kind = 'fixed_holding' AND m.status = 'active' AND m.person_id = ?1 AND i.isin IN (SELECT value FROM json_each(?2)) AND (?3 IS NULL OR a.platform = ?3)`,
    )
    .bind(personId, JSON.stringify([...new Set(isins)]), platform)
    .all<Listed>();
const closeHoldings = (db: D1Database, listed: Listed[]) => db.prepare("UPDATE manual_assets SET status = 'closed' WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(listed.map((l) => l.id))).run();

/**
 * Trades say more than a list of the same units did, so they take its place, but only once they have reached that many
 * units at some point. Fewer means trades are missing, and the list is then the better record (`short`, named by ISIN).
 */
function replacedBy(trades: Pick<ZerodhaTrade, "isin" | "side" | "quantity" | "tradeDate">[], listed: Listed[]): { taken: Listed[]; short: Map<string, string> } {
  const taken: Listed[] = [];
  const short = new Map<string, string>();
  const byIsin = Map.groupBy([...trades].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate)), (t) => t.isin);
  for (const [isin, records] of Map.groupBy(listed, (l) => l.isin)) {
    let units = 0;
    let most = 0;
    for (const t of byIsin.get(isin) ?? []) {
      units += t.side === "buy" ? t.quantity : -t.quantity;
      most = Math.max(most, units);
    }
    const reached = records.filter((r) => r.units <= most + UNITS_APART);
    if (reached.length > 0) taken.push(...nearest(reached, units));
    else short.set(isin, (records[0] as Listed).name);
  }
  return { taken, short };
}

async function addTradeFile(db: D1Database, input: AddFileInput, all: ZerodhaTrade[]): Promise<FileAdded> {
  if (input.platform === "") throw new FileError("This is a list of trades. Say which broker it is from, then add it again.");
  const platform = brokerName(input.platform);
  const personId = await whose(db, input);
  const account = await accountFor(db, personId, { kind: "demat", platform, label: platform, source: "tradebook", last4: null });
  const { taken, short } = replacedBy(all, (await snapshotsAt(db, personId, all.map((t) => t.isin), platform)).results);
  const trades = all.filter((t) => !short.has(t.isin));
  const leftOut = short.size > 0 ? [`Left out: ${some([...short.values()])}. These trades make fewer units than the holdings already here, so some are missing. Add a file that starts from the first buy.`] : [];
  if (trades.length === 0) throw new FileError(leftOut[0] as string);
  await ensureAccount(db, account);
  const done = await importTradebook(db, { accountId: account.id, trades, fileSha256: input.sha256, format: "trades" });
  await rebuildLots(db);
  await closeHoldings(db, taken);
  return { said: [`${account.label}: ${counted(done.inserted, "trade")} added${done.duplicates > 0 ? `, ${done.duplicates} already here` : ""}, ${done.periodFrom} to ${done.periodTo}.`, ...(taken.length > 0 ? [`${counted(taken.length, "holding")} now counted from ${taken.length === 1 ? "its" : "their"} trades.`] : []), ...leftOut] };
}

function saidOf(label: string, s: SnapshotStored, leftOut = 0): string[] {
  if (s.older) return [`${label}: a newer list is already here, so this one changed nothing.`];
  return [
    `${label}: ${counted(s.stored, "holding")}${s.closed > 0 ? `, ${s.closed} no longer held` : ""}.`,
    ...(s.already.length > 0 ? [`Already counted from another place, so not added again: ${some(s.already)}.`] : []),
    ...(s.differs.length > 0 ? [`The units there are different for ${some(s.differs)}: bring that record up to date.`] : []),
    ...(s.alsoElsewhere.length > 0 ? [`Also held in another account, in a different number: ${some(s.alsoElsewhere)}. Check they really are two holdings.`] : []),
    ...(leftOut > 0 ? [`${counted(leftOut, "row")} left out: ${NEEDS_ISIN}`] : []),
  ];
}

async function addHoldings(db: D1Database, input: AddFileInput, read: HoldingsRead): Promise<FileAdded> {
  if (read.holdings.length === 0) throw new FileError(read.leftOut > 0 ? NEEDS_ISIN : "Nothing held was found in this file.");
  if (input.platform === "") throw new FileError("This is a list of holdings. Say which broker or app it is from, then add it again.");
  const platform = brokerName(input.platform);
  const { holdings, unknown } = await withIsins(read.holdings, input.fetcher ?? fetch);
  if (holdings.length === 0) throw new FileError(`No share on the NSE goes by the name ${some(unknown)}. Add a file that has the ISINs, or your CAS.`);
  const abroad = holdings.every((h) => h.currency !== "INR");
  const personId = await whose(db, input);
  const account = await accountFor(db, personId, { kind: abroad ? "broker_us" : "demat", platform, label: platform, source: "tradebook", last4: null, currency: abroad ? "USD" : "INR" });
  const today = istDate(new Date());
  const importId = await noted(db, input, "holdings", today, holdings.length);
  const stored = await storeSnapshot(db, { account, holdings, asOf: today, source: "file", live: false, whole: false });
  await readWhole(db, importId);
  return { said: [...saidOf(account.label, stored, read.leftOut), ...(unknown.length > 0 ? [`Left out, as no share on the NSE goes by that name: ${some(unknown)}. Add a file that has the ISINs, or your CAS.`] : [])] };
}

/** A file of holdings has no rows of its own to count, so its import says how many it listed and that all were read. */
const noted = (db: D1Database, input: AddFileInput, format: "holdings" | "cas", on: string, parsed: number) => recordImport(db, { format, accountId: null, fileSha256: input.sha256, periodFrom: on, periodTo: on, parsed });
const readWhole = (db: D1Database, importId: number) => db.prepare("UPDATE imports SET status = 'parsed', rows_inserted = rows_parsed WHERE id = ?").bind(importId).run();

const FUNDS_PLATFORM = "Mutual funds";
/** Units a statement and the trades behind it may differ by. */
const UNITS_APART = 0.002;

const holdingOf = (h: { isin: string; name: string; units: number; price: number | null; cost: number | null }): Holding => ({
  isin: h.isin, symbol: h.name || h.isin, name: h.name || null, units: h.units, averageCost: h.cost === null || h.units <= 0 ? null : h.cost / h.units, price: h.price, currency: "INR", ...classify(h.isin, "", h.name, "INR", false),
});

/** "ZERODHA BROKING LIMITED" → "Zerodha", so a broker's demat and its own connection are known to be the same place. */
export function brokerName(dp: string): string {
  const short = dp.replace(/\b(stock|share|securities|broking|brokers?|financial|services?|technologies|invest(ments?)?|limited|ltd|private|pvt|india|bank|money|capital|tech|direct)\b\.?/gi, " ").replace(/[^\w& ]/g, " ").replace(/\s+/g, " ").trim();
  const words = (short || dp).toLowerCase();
  const known = BROKERS_KNOWN.find((b) => words.includes(b.toLowerCase().split(" ")[0] as string) || (b === "Groww" && /nextbillion/.test(words)) || (b === "Upstox" && /rksv/.test(words)) || (b === "Dhan" && /moneylicious|raise/.test(words)));
  return known ?? words.replace(/\b\w/g, (c) => c.toUpperCase());
}

const tradedUnits = (db: D1Database, accountId: string) =>
  db
    .prepare("SELECT i.isin, SUM(CASE t.kind WHEN 'sell' THEN -t.quantity ELSE t.quantity END) AS units FROM inv_txns t JOIN instruments i ON i.id = t.instrument_id WHERE t.account_id = ? AND t.kind IN ('buy', 'sell', 'bonus') GROUP BY i.isin")
    .bind(accountId);
const openElsewhere = (db: D1Database, accountId: string, personId: string) =>
  db
    .prepare(
      `SELECT i.isin, SUM(l.quantity_open) AS units FROM lots l JOIN instruments i ON i.id = l.instrument_id JOIN account_owners o ON o.account_id = l.account_id AND o.person_id = ?2
       WHERE l.account_id <> ?1 AND i.isin IS NOT NULL GROUP BY i.isin, l.account_id`,
    )
    .bind(accountId, personId);

/** Every fund, whoever sold it, and every demat account, from one consolidated statement. */
async function addCas(db: D1Database, input: AddFileInput, cas: CasFile): Promise<FileAdded> {
  const rows = cas.funds.length + cas.demats.reduce((n, d) => n + d.holdings.length, 0);
  if (rows === 0) throw new FileError("This statement lists nothing held.");
  const said: string[] = [];
  const personId = await whose(db, input);
  const importId = await noted(db, input, "cas", cas.to, rows);
  // Every account is settled first: what one statement lists apart is held apart.
  const accounts: AccountSpec[] = [];
  const settle = async (place: Place) => {
    const account = await accountFor(db, personId, place, accounts.map((a) => a.id));
    accounts.push(account);
    return account;
  };
  const fundsAccount = cas.funds.length > 0 ? await settle({ kind: "mf_folio", platform: FUNDS_PLATFORM, label: FUNDS_PLATFORM, source: "tradebook", last4: null }) : null;
  const demats: { account: AccountSpec; holdings: Holding[] }[] = [];
  for (const d of cas.demats) {
    if (d.holdings.length === 0) continue;
    const broker = brokerName(d.broker);
    demats.push({ account: await settle({ kind: "demat", platform: broker, label: d.last4 ? `${broker} ${d.last4}` : broker, source: "tradebook", last4: d.last4 || null }), holdings: merged(d.holdings.map(holdingOf)) });
  }
  const beside = accounts.map((a) => a.id);

  if (fundsAccount) {
    const account = fundsAccount;
    await ensureAccount(db, account);
    const [ours, theirs] = await db.batch<{ isin: string; units: number }>([tradedUnits(db, account.id), openElsewhere(db, account.id, personId)]);
    const traded = new Map(ours?.results.map((r) => [r.isin, r.units]));
    const elsewhere = theirs?.results ?? [];
    const already: string[] = [];
    const differs: string[] = [];
    const byFund = Map.groupBy(cas.funds.filter((f) => f.isin !== null), (f) => f.isin as string);
    const nameless = cas.funds.filter((f) => f.isin === null && f.units > 0);
    const trades: Omit<ZerodhaTrade, "dedupeKey">[] = [];
    const held: Holding[] = [];
    const broken: string[] = [];
    for (const [isin, folios] of byFund) {
      const units = folios.reduce((s, f) => s + f.units, 0);
      const open = folios.reduce((s, f) => s + f.open, 0);
      const moved = folios.reduce((s, f) => s + f.trades.reduce((n, t) => n + t.units, 0), 0);
      const name = (folios[0] as (typeof folios)[number]).name;
      const had = traded.get(isin) ?? 0;
      const theirUnits = elsewhere.filter((e) => e.isin === isin).map((e) => e.units);
      if (units > 0 && theirUnits.length > 0) {
        already.push(name);
        if (!theirUnits.some((u) => Math.abs(u - units) < UNITS_APART)) differs.push(name);
        continue;
      }
      // Trades count only when they explain every unit: from nothing, or from what earlier statements left.
      const whole = folios.some((f) => f.trades.length > 0) && Math.abs(open + moved - units) < UNITS_APART && folios.every((f) => f.trades.every((t) => t.amount !== null || t.nav !== null));
      if (whole && (open < UNITS_APART || had > 0)) {
        for (const f of folios)
          for (const t of f.trades) {
            const quantity = Math.abs(t.units);
            const price = t.amount !== null ? Math.abs(t.amount) / quantity : (t.nav as number);
            trades.push({ symbol: name, isin, segment: "MF", exchange: "", series: "", side: t.units > 0 ? "buy" : "sell", tradeDate: t.date, executedAt: null, quantity, price, amountMinor: majorToMinor(quantity * price), tradeId: f.folio, orderId: "" });
          }
        continue;
      }
      if (had > 0) continue;
      if (units > 0) held.push(...merged(folios.filter((f) => f.units > 0).map((f) => holdingOf({ isin, name, units: f.units, price: f.nav, cost: f.cost }))));
    }
    if (trades.length > 0) {
      const keyed = withOrdinalKeys(trades, (t) => `cas:${t.tradeId}:${t.isin}:${t.tradeDate}:${t.side}:${t.quantity}`).map(({ row, key }) => ({ ...row, dedupeKey: key }));
      const done = await importTradebook(db, { accountId: account.id, trades: keyed, fileSha256: input.sha256, format: "cas" });
      // A list of the same fund, from a broker or an earlier statement, gives way to the trades behind it.
      const listed = (await snapshotsAt(db, personId, trades.map((t) => t.isin), null)).results;
      const unitsNow = (isin: string) => (byFund.get(isin) ?? []).reduce((s, f) => s + f.units, 0);
      const replaced = [...Map.groupBy(listed, (l) => l.isin)].flatMap(([isin, records]) => nearest(records, unitsNow(isin)));
      await closeHoldings(db, replaced);
      const changed = replaced.filter((r) => Math.abs(r.units - unitsNow(r.isin)) > UNITS_APART).map((r) => r.name);
      const now = await tradedUnits(db, account.id).all<{ isin: string; units: number }>();
      for (const { isin, units } of now.results) {
        const listed = byFund.get(isin);
        if (listed && Math.abs(units - listed.reduce((s, f) => s + f.units, 0)) > UNITS_APART * 5) broken.push((listed[0] as (typeof listed)[number]).name);
      }
      await rebuildLots(db);
      said.push(`Mutual funds: ${counted(done.inserted, "buy or sale", "buys and sales")} added${done.duplicates > 0 ? `, ${done.duplicates} already here` : ""}, so returns are worked out from the first one.`);
      if (changed.length > 0) said.push(`Now counted from this statement, where the units are different from before: ${some(changed)}.`);
    }
    const stored = await storeSnapshot(db, { account, holdings: held, asOf: cas.to, source: "file", live: false, whole: true, beside });
    if (held.length > 0) said.push(...saidOf("Mutual funds", stored));
    if (held.length > 0 && trades.length === 0) said.push("For yearly returns and tax on sale, add a Detailed statement from the day you first invested.");
    if (already.length > 0) said.push(`Already counted from their trades in another account: ${some(already)}.`);
    if (differs.length > 0) said.push(`The units there are different for ${some(differs)}: bring those trades up to date.`);
    if (broken.length > 0) said.push(`Units differ from the trades here for ${some(broken)}: add a Detailed statement that covers the gap.`);
    if (nameless.length > 0) said.push(`Left out, as the statement gives no ISIN: ${some(nameless.map((f) => f.name))}.`);
  }

  for (const { account, holdings } of demats) said.push(...saidOf(account.label, await storeSnapshot(db, { account, holdings, asOf: cas.to, source: "file", live: false, whole: true, beside })));
  if (cas.notes > 0) said.push(`${counted(cas.notes, "line")} in the statement couldn't be matched up. Compare the units with it.`);
  await readWhole(db, importId);
  return { said };
}

async function whose(db: D1Database, { personId, newPerson }: AddFileInput): Promise<string> {
  if (newPerson) return personNamed(db, newPerson);
  if (!(await db.prepare("SELECT 1 AS n FROM people WHERE id = ?").bind(personId).first())) throw new FileError("Choose whose this is.");
  return personId;
}

/** Works out what the file is and adds it. A FileError says what to do instead; nothing is half added. */
export async function addFile(db: D1Database, input: AddFileInput): Promise<FileAdded> {
  const { file } = input;
  if ("pdf" in file) return file.pdf.kind === "cas" ? addCas(db, input, file.pdf) : addStatement(db, input, parseStatementLines(file.pdf.lines));
  const grid = await readTable(file.content);
  if (isTradeFile(grid)) return addTradeFile(db, input, parseTradeFile(grid));
  if (isStatementGrid(grid)) return addStatement(db, input, parseStatementGrid(grid));
  const { said } = await addHoldings(db, input, parseHoldingsGrid(grid, input.currency));
  const unread = await otherSheets(file.content);
  return { said: unread.length > 0 ? [...said, `Only the first sheet was read. If ${some(unread)} has more that you hold, save it as a file of its own and add that.`] : said };
}

/** Someone's id for a name just typed: "Asha Rao" → "asha-rao". The first person here is always "me". */
export async function personNamed(db: D1Database, name: string): Promise<string> {
  const { results } = await db.prepare("SELECT id, display_name AS name FROM people").all<{ id: string; name: string }>();
  const had = results.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (had) return had.id;
  const id = results.length === 0 ? "me" : results.some((p) => p.id === slug(name)) ? `${slug(name)}-${results.length}` : slug(name);
  await ensurePeople(db, [{ id, displayName: name }]);
  return id;
}
