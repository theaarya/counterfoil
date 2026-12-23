import { investedByMonth, periodPath, periodResult, type IndexPrice, type InvestedMonth, type Line, type Move, type PeriodResult, type UnitPrice } from "../analysis/period";
import { addDays, addMonths } from "../lib/dates";
import { INDEX_FUNDS, seriesKey } from "../markets/collect";
import { coveredBy, splitsStatement, type SplitEvent } from "../valuation/events";
import { covers, datedByTransfers, remittancesOf, remittanceStatement, type Remittance } from "../valuation/funded";
import { createFxLookup } from "../valuation/fx";

// Reads for returns over any dates: every lot ever bought with the day it was bought and sold, dividends, and
// the holdings INDmoney reports without buy dates (known only from the first day they were seen).

export const MAIN_INDEX = "Nifty 50";

export const PERIODS = { ytd: "This year", "1y": "1 year", "3y": "3 years", all: "Since the start" } as const;
export type Period = keyof typeof PERIODS;

/** Units that grew while the cost rose by under half of what they are worth came from a split or a bonus, not money. */
const PAID_FOR = 0.5;

export interface Portfolio {
  lines: Line[];
  /** The day of the first buy with a known date. */
  firstDate: string | null;
  /** The first day holdings without buy dates were seen, when nothing tells what came before it. */
  seenFrom: string | null;
  /** The day the first transfer that paid for them left the bank, when one does. */
  fundedOn: string | null;
  names: Map<number, string>;
  currencies: Map<number, string>;
  splits: SplitEvent[];
  fxOn: (currency: string, date: string) => number | undefined;
  trades: { instrumentId: number; date: string; price: number; currency: string }[];
}

interface SeenRow {
  accountId: string;
  instrumentId: number;
  date: string;
  quantity: number;
  valuePaise: number;
  costPaise: number;
}

/** How much splits between two dates multiplied the units by. */
const splitsIn = (splits: readonly SplitEvent[], instrumentId: number, after: string, upTo: string) =>
  splits.reduce((r, s) => (s.instrumentId === instrumentId && s.exDate > after && s.exDate <= upTo ? r * s.ratio : r), 1);

/** Values and money moved, from a holding's units on each night. The first night is where it starts: no money moved. */
export function seenMoves(rows: readonly SeenRow[], nights: readonly string[]): { seen: { date: string; paise: number }[]; moves: Move[] } {
  const byNight = new Map(rows.map((r) => [r.date, r]));
  // Left out of the source's answer for a night or two and back with the same units: it was held throughout.
  for (const [i, r] of rows.entries()) {
    const back = rows[i + 1];
    if (back && Math.abs(back.quantity - r.quantity) < 1e-9) for (const n of nights) if (n > r.date && n < back.date) byNight.set(n, { ...r, date: n });
  }
  const seen: { date: string; paise: number }[] = [];
  const moves: Move[] = [];
  let before: SeenRow | undefined;
  let gone = false;
  for (const [i, date] of nights.entries()) {
    const now = byNight.get(date);
    seen.push({ date, paise: now?.valuePaise ?? 0 });
    if (i > 0) {
      const units = (now?.quantity ?? 0) - (before?.quantity ?? 0);
      if (now && units !== 0) {
        const worth = (units * now.valuePaise) / now.quantity;
        // Sold units take their share of the cost with them; a reverse split takes none.
        const expected = units > 0 ? worth : before ? (before.costPaise * units) / before.quantity : 0;
        const paid = !before || before.costPaise <= 0 || (now.costPaise - before.costPaise) / expected >= PAID_FOR;
        if (paid) moves.push({ date, units, paise: Math.round(worth) });
      } else if (!now && before && !gone) moves.push({ date, units, paise: -before.valuePaise });
    }
    gone = !now;
    before = now;
  }
  return { seen, moves };
}

/** Splits a source sent that no exchange feed has, as ratios of the units that account held. */
function sentSplits(trades: readonly { accountId: string; instrumentId: number; kind: string; date: string; quantity: number }[], announced: readonly SplitEvent[]): SplitEvent[] {
  const held = new Map<string, number>();
  const found: SplitEvent[] = [];
  for (const t of trades) {
    const key = `${t.accountId}\u0000${t.instrumentId}`;
    const before = held.get(key) ?? 0;
    held.set(key, before + (t.kind === "sell" ? -t.quantity : t.quantity));
    if (t.kind !== "split" || before <= 0 || announced.some((e) => coveredBy(e, [t], ["split"])) || found.some((e) => coveredBy(e, [t], ["split"]))) continue;
    found.push({ instrumentId: t.instrumentId, exDate: t.date, ratio: (before + t.quantity) / before });
  }
  return found;
}

export async function loadPortfolio(db: D1Database): Promise<Portfolio> {
  const [instruments, owners, accounts, slices, dividends, fixed, seenRows, fx, splitRows, tradeRows, sentRows] = await db.batch<unknown>([
    db.prepare("SELECT id, COALESCE(name, symbol) AS name, asset_class AS assetClass, currency FROM instruments"),
    db.prepare("SELECT account_id AS accountId, person_id AS personId, share FROM account_owners"),
    db.prepare("SELECT id, kind, platform FROM accounts"),
    db.prepare(
      `SELECT account_id AS accountId, instrument_id AS instrumentId, quantity_open AS quantity, acquired_on AS acquiredOn, NULL AS soldOn, quantity_open * cost_per_unit AS costMinor, 0 AS proceedsMinor, currency FROM lots
       UNION ALL
       SELECT b.account_id, r.instrument_id, r.quantity, r.acquired_on, r.sold_on, r.cost_minor, r.proceeds_minor, r.currency FROM realised_gains r JOIN inv_txns b ON b.id = r.buy_txn_id`,
    ),
    db.prepare("SELECT account_id AS accountId, instrument_id AS instrumentId, trade_date AS date, amount_minor - fees_minor AS minor, currency FROM inv_txns WHERE kind = 'dividend' AND instrument_id IS NOT NULL"),
    db.prepare(
      `SELECT person_id AS personId, account_id AS accountId, instrument_id AS instrumentId, quantity, cost_minor AS costMinor, currency, acquired_on AS acquiredOn
       FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active'`,
    ),
    // Holdings with no lot behind them, on each night they were valued.
    db.prepare(
      `SELECT h.account_id AS accountId, h.instrument_id AS instrumentId, h.as_of AS date, h.quantity, h.value_inr_paise AS valuePaise, h.cost_inr_paise AS costPaise
       FROM holdings_daily h WHERE h.account_id IN (SELECT account_id FROM manual_assets WHERE kind = 'fixed_holding' AND (acquired_on IS NULL OR cost_minor IS NULL))
         AND NOT EXISTS (SELECT 1 FROM lots l WHERE l.account_id = h.account_id AND l.instrument_id = h.instrument_id)
         AND NOT EXISTS (SELECT 1 FROM realised_gains r WHERE r.account_id = h.account_id AND r.instrument_id = h.instrument_id) ORDER BY h.as_of`,
    ),
    db.prepare("SELECT base, rate_date AS rateDate, rate FROM fx_daily WHERE quote = 'INR'"),
    splitsStatement(db),
    db.prepare("SELECT account_id AS accountId, instrument_id AS instrumentId, kind, trade_date AS date, quantity, price, currency FROM inv_txns WHERE kind IN ('buy', 'sell', 'bonus', 'split') AND instrument_id IS NOT NULL ORDER BY trade_date, id"),
    remittanceStatement(db),
  ]);
  const rows = <T>(r: D1Result<unknown> | undefined) => (r?.results ?? []) as T[];
  const instrument = new Map(rows<{ id: number; name: string; assetClass: string; currency: string }>(instruments).map((i) => [i.id, i]));
  const accountRows = rows<{ id: string; kind: string; platform: string }>(accounts);
  const platform = new Map(accountRows.map((a) => [a.id, a.platform]));
  const ownersOf = new Map<string, { personId: string; share: number }[]>();
  for (const o of rows<{ accountId: string; personId: string; share: number }>(owners)) ownersOf.set(o.accountId, [...(ownersOf.get(o.accountId) ?? []), o]);
  const stored = createFxLookup(rows(fx));
  const firstFx = new Map<string, number>();
  for (const r of rows<{ base: string; rateDate: string; rate: number }>(fx).sort((a, b) => a.rateDate.localeCompare(b.rateDate))) if (!firstFx.has(r.base)) firstFx.set(r.base, r.rate);
  // Before the first stored rate, the first one: the closest known.
  const fxOn = (currency: string, date: string) => stored(currency, date) ?? firstFx.get(currency);
  type TradeRow = { accountId: string; instrumentId: number; kind: string; date: string; quantity: number; price: number | null; currency: string };
  const tradesSent = rows<TradeRow>(tradeRows);
  const trades: Omit<TradeRow, "accountId" | "quantity">[] = [...tradesSent];
  const ownerKey = (accountId: string) => (ownersOf.get(accountId) ?? [{ personId: accountId, share: 1 }]).map((o) => `${o.personId}:${o.share}`).sort().join(";");
  const ownTrades = new Map<string, TradeRow[]>();
  for (const t of tradesSent) {
    const key = `${ownerKey(t.accountId)}\u0000${t.instrumentId}`;
    ownTrades.set(key, [...(ownTrades.get(key) ?? []), t]);
  }
  const announced = rows<SplitEvent>(splitRows);
  const splits = [...announced, ...sentSplits(tradesSent, announced)];

  const lines = new Map<string, Line>();
  const line = (accountId: string, instrumentId: number, personId: string): Line => {
    const key = `${personId}\u0000${accountId}\u0000${instrumentId}`;
    const found = lines.get(key) ?? { personId, instrumentId, assetClass: instrument.get(instrumentId)?.assetClass ?? "other", platform: platform.get(accountId) ?? "", moves: [] };
    lines.set(key, found);
    return found;
  };
  let firstDate: string | null = null;
  const addMove = (accountId: string, instrumentId: number, move: Move, owners = ownersOf.get(accountId) ?? []) => {
    for (const o of owners) line(accountId, instrumentId, o.personId).moves.push({ date: move.date, units: move.units * o.share, paise: move.paise * o.share });
    if (firstDate === null || move.date < firstDate) firstDate = move.date;
  };
  for (const s of rows<{ accountId: string; instrumentId: number; quantity: number; acquiredOn: string; soldOn: string | null; costMinor: number; proceedsMinor: number; currency: string }>(slices)) {
    const fxIn = fxOn(s.currency, s.acquiredOn);
    if (fxIn === undefined) continue;
    // Units as they stood on each day, to go with that day's price: a split adds units to every lot bought before it. One
    // the owner's source sent as a bonus came as a lot of its own instead, and counts from the ex-date, when the price fell.
    const own = ownTrades.get(`${ownerKey(s.accountId)}\u0000${s.instrumentId}`) ?? [];
    const bonus = s.costMinor === 0 ? splits.find((e) => e.instrumentId === s.instrumentId && coveredBy(e, [{ instrumentId: s.instrumentId, kind: "bonus", date: s.acquiredOn }], ["bonus"])) : undefined;
    const from = bonus?.exDate ?? s.acquiredOn;
    const until = s.soldOn ?? "9999-12-31";
    const split = splits.filter((e) => e.instrumentId === s.instrumentId && e !== bonus && e.exDate > s.acquiredOn && e.exDate <= until && !coveredBy(e, own, ["bonus"]));
    let units = s.quantity / split.reduce((r, e) => r * e.ratio, 1);
    addMove(s.accountId, s.instrumentId, { date: from, units, paise: s.costMinor * fxIn });
    for (const e of split.sort((a, b) => a.exDate.localeCompare(b.exDate))) {
      addMove(s.accountId, s.instrumentId, { date: e.exDate, units: units * (e.ratio - 1), paise: 0 });
      units *= e.ratio;
    }
    if (s.soldOn) addMove(s.accountId, s.instrumentId, { date: s.soldOn, units: -s.quantity, paise: -s.proceedsMinor * (fxOn(s.currency, s.soldOn) ?? fxIn) });
  }
  for (const d of rows<{ accountId: string; instrumentId: number; date: string; minor: number; currency: string }>(dividends)) {
    const rate = fxOn(d.currency, d.date);
    if (rate !== undefined) addMove(d.accountId, d.instrumentId, { date: d.date, units: 0, paise: -d.minor * rate });
  }
  const dated = new Set<string>();
  for (const f of rows<{ personId: string; accountId: string; instrumentId: number; quantity: number; costMinor: number | null; currency: string; acquiredOn: string | null }>(fixed)) {
    const rate = f.acquiredOn === null ? undefined : fxOn(f.currency, f.acquiredOn);
    if (f.acquiredOn === null || f.costMinor === null || rate === undefined) continue;
    dated.add(`${f.accountId}\u0000${f.instrumentId}`);
    trades.push({ instrumentId: f.instrumentId, kind: "buy", date: f.acquiredOn, price: f.costMinor / 100 / f.quantity, currency: f.currency });
    addMove(f.accountId, f.instrumentId, { date: f.acquiredOn, units: f.quantity, paise: f.costMinor * rate }, [{ personId: f.personId, share: 1 }]);
  }
  const seenBy = new Map<string, SeenRow[]>();
  const nights = new Map<string, Set<string>>();
  for (const r of rows<SeenRow>(seenRows)) {
    const key = `${r.accountId}\u0000${r.instrumentId}`;
    nights.set(r.accountId, (nights.get(r.accountId) ?? new Set()).add(r.date));
    if (!dated.has(key)) seenBy.set(key, [...(seenBy.get(key) ?? []), r]);
  }
  let seenFrom: string | null = null;
  let fundedOn: string | null = null;
  const abroad = accountRows.filter((a) => a.kind === "broker_us").map((a) => a.id);
  const firstAbroad = abroad.flatMap((id) => [...(nights.get(id) ?? [])]).sort()[0];
  const costAbroad = [...seenBy.values()].flat().reduce((sum, r) => (abroad.includes(r.accountId) && r.date === firstAbroad ? sum + r.costPaise : sum), 0);
  const sent = remittancesOf(rows<Remittance & { narration: string }>(sentRows), firstAbroad);
  const known = covers(sent, costAbroad);
  for (const seenRowsOf of seenBy.values()) {
    const { accountId, instrumentId } = seenRowsOf[0] as SeenRow;
    const dates = [...(nights.get(accountId) as Set<string>)].sort();
    const { seen, moves } = seenMoves(seenRowsOf, dates);
    // Held on the first night: bought with the money the bank sent before it, at the cost the platform gives.
    const start = seenRowsOf.find((r) => r.date === dates[0]);
    if (known && abroad.includes(accountId)) {
      fundedOn = (sent[0] as Remittance).date;
      const bought = datedByTransfers(sent, start?.costPaise ?? 0, start?.quantity ?? 0);
      seen.unshift(...bought.seen);
      if (start) moves.unshift(...bought.moves);
    } else if (dates[0] && (seenFrom === null || dates[0] < seenFrom)) seenFrom = dates[0];
    for (const o of ownersOf.get(accountId) ?? []) {
      const l = line(accountId, instrumentId, o.personId);
      l.seen = seen.map((s) => ({ date: s.date, paise: s.paise * o.share }));
      l.moves.push(...moves.map((m) => ({ date: m.date, units: m.units * o.share, paise: m.paise * o.share })));
    }
  }
  return {
    lines: [...lines.values()],
    firstDate,
    seenFrom,
    fundedOn,
    names: new Map([...instrument].map(([id, i]) => [id, i.name])),
    currencies: new Map([...instrument].map(([id, i]) => [id, i.currency])),
    splits,
    fxOn,
    trades: trades.sort((a, b) => a.date.localeCompare(b.date)).flatMap((t) => (t.price !== null && t.price > 0 && (t.kind === "buy" || t.kind === "sell") ? [{ instrumentId: t.instrumentId, date: t.date, price: t.price, currency: t.currency }] : [])),
  };
}

/** Prices on (or last before) each of `dates`, and each index fund's on those dates and on every day money moved. */
export async function loadPrices(db: D1Database, p: Portfolio, dates: readonly string[], indexNames: readonly string[] = Object.keys(INDEX_FUNDS)): Promise<{ price: UnitPrice; indices: Record<string, IndexPrice> }> {
  const held = [...new Set(p.lines.filter((l) => !l.seen).map((l) => l.instrumentId))];
  const wanted = [...new Set(dates)];
  const navDates = [...new Set([...wanted, ...p.lines.flatMap((l) => l.moves.map((m) => m.date))])];
  const [market, ...navs] = await db.batch<unknown>([
    db
      .prepare(
        `SELECT d.value AS date, p.instrument_id AS instrumentId, p.price, p.currency, p.price_date AS priceDate
         FROM json_each(?) d CROSS JOIN json_each(?) i CROSS JOIN prices_daily p ON p.instrument_id = i.value
           AND p.price_date = (SELECT MAX(price_date) FROM prices_daily WHERE instrument_id = i.value AND price_date <= d.value)`,
      )
      .bind(JSON.stringify(wanted), JSON.stringify(held)),
    ...indexNames.map((name) =>
      db
        .prepare("SELECT d.value AS date, (SELECT close FROM series_daily WHERE series = ? AND as_of <= d.value ORDER BY as_of DESC LIMIT 1) AS close FROM json_each(?) d")
        .bind(seriesKey.mfapi(INDEX_FUNDS[name] as string), JSON.stringify(navDates)),
    ),
  ]);
  const prices = new Map<string, { price: number; currency: string; priceDate: string }>();
  for (const r of (market?.results ?? []) as { date: string; instrumentId: number; price: number; currency: string; priceDate: string }[]) prices.set(`${r.instrumentId} ${r.date}`, r);
  const indices: Record<string, IndexPrice> = {};
  for (const [i, name] of indexNames.entries()) {
    const byDate = new Map((navs[i]?.results as { date: string; close: number | null }[] | undefined)?.map((r) => [r.date, r.close ?? undefined]));
    indices[name] = (date) => byDate.get(date);
  }
  return {
    price: (instrumentId, date) => {
      // With no market price yet (an unlisted allotment, a listing since renamed), what was last paid for it.
      const quote = prices.get(`${instrumentId} ${date}`) ?? p.trades.filter((t) => t.instrumentId === instrumentId && t.date <= date).map((t) => ({ ...t, priceDate: t.date })).at(-1);
      const rate = quote && p.fxOn(quote.currency, date);
      // A price from before a split, for a day after it.
      return quote && rate !== undefined ? (quote.price * rate * 100) / splitsIn(p.splits, instrumentId, quote.priceDate, date) : undefined;
    },
    indices,
  };
}

export const periodStart = (period: Period, asOf: string, firstDate: string | null): string =>
  period === "ytd" ? `${Number(asOf.slice(0, 4)) - 1}-12-31` : period === "1y" ? addMonths(asOf, -12) : period === "3y" ? addMonths(asOf, -36) : addDays(firstDate ?? asOf, -1);

/** The first day money went in. A holding without dates tells nothing, unless the transfer that paid for it is known. */
const firstMove = (p: Portfolio, lines: readonly Line[]) => lines.flatMap((l) => (l.seen && p.fundedOn === null ? [] : l.moves.map((m) => m.date))).sort()[0];

export const FAMILY = "family";

/** Every person's and the family's return over the usual periods; a period that starts before the first buy is left to "since the start". */
export async function storePeriodReturns(db: D1Database, asOf: string): Promise<{ rows: number }> {
  const p = await loadPortfolio(db);
  if (p.lines.length === 0) return { rows: 0 };
  const periods = Object.keys(PERIODS) as Period[];
  const people = [...new Set(p.lines.map((l) => l.personId))];
  const scopes = [FAMILY, ...people].map((key) => {
    const lines = key === FAMILY ? p.lines : p.lines.filter((l) => l.personId === key);
    const first = firstMove(p, lines) ?? null;
    return { key, lines, first };
  });
  const starts = scopes.flatMap((s) => periods.map((period) => periodStart(period, asOf, s.first)));
  // "Since the start" also keeps its line, so Home and Wealth draw it without working anything out.
  const paths = new Map(scopes.map((s) => [s.key, s.first === null ? [] : chartDates(periodStart("all", asOf, s.first), asOf)]));
  const { price, indices } = await loadPrices(db, p, [asOf, ...starts, ...[...paths.values()].flat()]);
  const writes = scopes.flatMap(({ key, lines, first }) =>
    periods.flatMap((period) => {
      const from = periodStart(period, asOf, first);
      if (first === null || from >= asOf || (period !== "all" && from < first)) return [];
      return [db.prepare("INSERT INTO period_returns (as_of, scope_key, period, result) VALUES (?, ?, ?, ?)").bind(asOf, key, period, JSON.stringify({ ...periodResult(lines, from, asOf, price, indices), ...(period === "all" && { path: periodPath(lines, paths.get(key) as string[], price, indices) }) }))];
    }),
  );
  await db.batch([db.prepare("DELETE FROM period_returns"), ...writes]);
  return { rows: writes.length };
}

/** `path`: the value and the same money in each index fund at each month's end; only "since the start" keeps it. */
export type StoredPeriod = PeriodResult & { path?: ReturnType<typeof periodPath> };
export type PeriodTable = { scopeKey: string; period: Period; result: StoredPeriod }[];

export async function periodTable(db: D1Database): Promise<PeriodTable> {
  const { results } = await db.prepare("SELECT scope_key AS scopeKey, period, result FROM period_returns").all<{ scopeKey: string; period: Period; result: string }>();
  return results.map((r) => {
    const { path, ...result } = JSON.parse(r.result) as StoredPeriod;
    // A line stored before each fund had its own is drawn again by the next nightly run.
    return { ...r, result: path?.[0]?.index ? { ...result, path } : result };
  });
}

export interface PeriodAsk {
  from: string;
  to: string;
  personId: string | null;
  assetClass: string | null;
  platform: string | null;
  instrumentId: number | null;
}

/** Points on the chart: month ends between two dates, with both dates themselves. */
export function chartDates(from: string, to: string): string[] {
  const dates = [from];
  for (let d = `${addMonths(`${from.slice(0, 7)}-01`, 1)}`; d <= to; d = addMonths(d, 1)) if (addDays(d, -1) > from) dates.push(addDays(d, -1));
  return dates.at(-1) === to ? dates : [...dates, to];
}

export interface PeriodAnswer {
  result: PeriodResult;
  path: ReturnType<typeof periodPath>;
  leftOut: string[];
  seenFrom: string | null;
  fundedOn: string | null;
  firstDate: string | null;
  options: { classes: string[]; platforms: string[]; holdings: { id: number; name: string }[] };
}

/** One return for the dates and holdings asked about, with the line for its chart. */
export async function answerPeriod(db: D1Database, p: Portfolio, ask: PeriodAsk): Promise<PeriodAnswer | null> {
  const mine = p.lines.filter((l) => ask.personId === null || l.personId === ask.personId);
  const lines = mine.filter(
    (l) => (ask.assetClass === null || l.assetClass === ask.assetClass) && (ask.platform === null || l.platform === ask.platform) && (ask.instrumentId === null || l.instrumentId === ask.instrumentId),
  );
  if (p.lines.length === 0) return null;
  // Nothing happened before the first buy of what was asked about: start there.
  const first = firstMove(p, lines);
  const from = first && ask.from < addDays(first, -1) && addDays(first, -1) < ask.to ? addDays(first, -1) : ask.from;
  const dates = chartDates(from, ask.to);
  const { price, indices } = await loadPrices(db, p, dates);
  const result = periodResult(lines, from, ask.to, price, indices);
  return {
    result,
    path: periodPath(lines, dates, price, indices),
    leftOut: result.leftOut.map((id) => p.names.get(id) ?? String(id)),
    seenFrom: p.seenFrom,
    fundedOn: p.fundedOn,
    firstDate: p.firstDate,
    options: {
      classes: [...new Set(mine.map((l) => l.assetClass))].sort(),
      platforms: [...new Set(mine.map((l) => l.platform))].sort(),
      holdings: [...new Set(mine.map((l) => l.instrumentId))].map((id) => ({ id, name: p.names.get(id) ?? String(id) })).sort((a, b) => a.name.localeCompare(b.name)),
    },
  };
}

export const INVESTED_GROUPS = ["India", "US", "Gold", "Other"] as const;

/** Money invested in each of the last `count` months, for one person or everyone. */
export function monthsInvested(p: Portfolio, asOf: string, personId: string | null, count = 12): InvestedMonth[] {
  const first = `${asOf.slice(0, 7)}-01`;
  const months = Array.from({ length: count }, (_, i) => addMonths(first, i - count + 1).slice(0, 7));
  const groupOf = (l: Line) => (l.assetClass === "gold" ? "Gold" : l.assetClass !== "equity" ? "Other" : p.currencies.get(l.instrumentId) === "INR" ? "India" : "US");
  return investedByMonth(p.lines.filter((l) => personId === null || l.personId === personId), months, groupOf);
}
