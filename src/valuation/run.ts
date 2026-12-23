import { nowIso } from "../lib/dates";
import { resolveReviewItemsStatement, reviewItemStatement } from "../db/ingest";
import { aggregateNetWorth, personKey, TOTAL_KEY, type Owner, type ValuedItem } from "./aggregate";
import { depositValueMinor, type Compounding } from "./deposits";
import { splitsStatement, splitTrades, type SplitEvent } from "./events";
import { runFifo, type FifoTxn } from "./fifo";
import { createFxLookup } from "./fx";
import { ownBalanceClass, ownBalanceMinor, ownReadingsStatement, readingsOn, type OwnReading } from "./own";
import { xirr, type CashFlow } from "./xirr";

// Valuation over D1: FIFO lots, holdings_daily, balances_daily, net_worth_daily and returns (XIRR).
// Each function is one Workflow step: a few reads, arithmetic over family-sized data, a few batched writes.

/** Instrument used for physical gold: INR per gram of pure gold, derived daily. */
export const GOLD_GRAM_INSTRUMENT = { symbol: "XAU-INR-GRAM", name: "Gold, INR per gram (derived)", kind: "commodity", assetClass: "gold" } as const;

const FIFO_KINDS = ["buy", "sell", "bonus", "split"] as const;

interface InvTxnRow {
  id: number;
  accountId: string;
  instrumentId: number;
  tradeDate: string;
  executedAt: string | null;
  kind: string;
  quantity: number;
  amountMinor: number;
  feesMinor: number;
  currency: string;
}

const invTxnsStatement = (db: D1Database) =>
  db.prepare(
      `SELECT id, account_id AS accountId, instrument_id AS instrumentId, trade_date AS tradeDate, executed_at AS executedAt,
              kind, quantity, amount_minor AS amountMinor, fees_minor AS feesMinor, currency
       FROM inv_txns WHERE instrument_id IS NOT NULL ORDER BY trade_date, id`,
  );
/** Each statement's rows, in order, from one batch: one query of the 50 a run may make. */
async function readAll<T extends unknown[]>(db: D1Database, statements: D1PreparedStatement[]): Promise<{ [K in keyof T]: T[K][] }> {
  return (await db.batch(statements)).map((r) => r.results) as { [K in keyof T]: T[K][] };
}

export async function rebuildLots(db: D1Database): Promise<{ positions: number; openLots: number; oversold: number }> {
  // One FIFO per instrument and owner, across accounts: a tradebook, a linked demat account and linked MF folios
  // are the same holdings seen from different sources (an IPO allotment in one, sold in another).
  const [all, ownerRows, splits] = await readAll<[InvTxnRow, { accountId: string; personId: string; share: number }, SplitEvent]>(db, [
    invTxnsStatement(db),
    db.prepare("SELECT account_id AS accountId, person_id AS personId, share FROM account_owners ORDER BY person_id"),
    splitsStatement(db),
  ]);
  const txns = all.filter((t) => (FIFO_KINDS as readonly string[]).includes(t.kind));
  const ownersOf = new Map<string, string>();
  for (const o of ownerRows) ownersOf.set(o.accountId, `${ownersOf.get(o.accountId) ?? ""}${o.personId}:${o.share};`);
  const byId = new Map(txns.map((t) => [t.id, t]));
  const groups = new Map<string, InvTxnRow[]>();
  const poolOf = (t: { accountId: string; instrumentId: number }) => `${ownersOf.get(t.accountId) ?? `account:${t.accountId}`}\u0000${t.instrumentId}`;
  for (const t of txns) {
    const key = poolOf(t);
    const group = groups.get(key);
    if (group) group.push(t);
    else groups.set(key, [t]);
  }
  // Splits the exchange announced that no source sent as a trade.
  const splitsOf = new Map<string, FifoTxn[]>();
  for (const s of splitTrades(splits, txns.map((t) => ({ accountId: t.accountId, instrumentId: t.instrumentId, kind: t.kind, date: t.tradeDate })), poolOf)) {
    splitsOf.set(s.pool, [...(splitsOf.get(s.pool) ?? []), { id: 0, date: s.date, executedAt: null, kind: "split", quantity: 0, amountMinor: 0, feesMinor: 0, ratio: s.ratio }]);
  }
  const writes: D1PreparedStatement[] = [db.prepare("DELETE FROM lots"), db.prepare("DELETE FROM realised_gains")];
  let openLots = 0;
  let positions = 0;
  let oversold = 0;
  const oversoldSubjects: string[] = [];
  for (const [key, rows] of groups) {
    const first = rows[0] as InvTxnRow;
    const result = runFifo([
      ...(splitsOf.get(key) ?? []),
      ...rows.map((r): FifoTxn => ({ id: r.id, date: r.tradeDate, executedAt: r.executedAt, kind: r.kind as FifoTxn["kind"], quantity: r.quantity, amountMinor: r.amountMinor, feesMinor: r.feesMinor })),
    ]);
    if (result.open.length > 0) positions++;
    openLots += result.open.length;
    // Each lot stays with the account its buy came from; each gain with the account of its sell.
    const accountOf = (txnId: number | null) => (txnId !== null ? byId.get(txnId)?.accountId : undefined) ?? first.accountId;
    for (const lot of result.open) {
      writes.push(
        db
          .prepare("INSERT INTO lots (account_id, instrument_id, buy_txn_id, acquired_on, quantity_open, cost_per_unit, currency) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(accountOf(lot.buyTxnId), first.instrumentId, lot.buyTxnId, lot.acquiredOn, lot.quantity, lot.costPerUnitMinor, first.currency),
      );
    }
    for (const r of result.realised) {
      writes.push(
        db
          .prepare(
            `INSERT INTO realised_gains (account_id, instrument_id, buy_txn_id, sell_txn_id, quantity, acquired_on, sold_on, cost_minor, proceeds_minor, currency)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(accountOf(r.sellTxnId), first.instrumentId, r.buyTxnId, r.sellTxnId, r.quantity, r.acquiredOn, r.soldOn, r.costMinor, r.proceedsMinor, first.currency),
      );
    }
    for (const o of result.oversold) {
      const subject = `inv_txn:${o.sellTxnId}`;
      writes.push(reviewItemStatement(db, "sell_exceeds_lots", subject, `Sell is ${o.quantity.toFixed(6)} units larger than known buys: missing history or a corporate action`));
      oversoldSubjects.push(subject);
      oversold++;
    }
  }
  // A sell that now has enough buys before it (history added, say) leaves the review queue.
  writes.push(resolveReviewItemsStatement(db, "sell_exceeds_lots", oversoldSubjects));
  // One batch: the rebuild is atomic and counts as a single D1 query.
  await db.batch(writes);
  return { positions, openLots, oversold };
}

interface PriceRow {
  instrumentId: number;
  price: number;
  priceDate: string;
  currency: string;
}

export interface ValuationSummary {
  asOf: string;
  positions: number;
  /** Positions valued at their last trade price because no market price was stored. */
  lastTradePriced: number;
  /** Positions or assets left out because no price or FX rate exists. */
  unvalued: number;
  netWorthInrPaise: number;
}

/** `readAt`: bank rows saved up to then are in tonight's balances. */
export async function valuePortfolio(db: D1Database, asOf: string, readAt = nowIso()): Promise<ValuationSummary> {
  const [owners, accounts, instruments, lots, fixed, prices, lastTrades, fxRows, txns, covered, splits] = await readAll<[
    { accountId: string; personId: string; share: number },
    { id: string; kind: string; platform: string; currency: string; source: string },
    { id: number; symbol: string; kind: string; assetClass: string; currency: string },
    { accountId: string; instrumentId: number; quantity: number; costMinor: number; currency: string },
    { id: number; personId: string; accountId: string; instrumentId: number; quantity: number; costMinor: number | null; currency: string; acquiredOn: string | null },
    PriceRow,
    PriceRow,
    { base: string; rateDate: string; rate: number },
    InvTxnRow,
    { sellTxnId: number; accountId: string; instrumentId: number; soldOn: string; currency: string; quantity: number; gainMinor: number },
    SplitEvent,
  ]>(db, [
    db.prepare("SELECT account_id AS accountId, person_id AS personId, share FROM account_owners"),
    db.prepare("SELECT id, kind, platform, currency, source FROM accounts WHERE closed_on IS NULL"),
    db.prepare("SELECT id, symbol, kind, asset_class AS assetClass, currency FROM instruments"),
    db
      .prepare(
        `SELECT account_id AS accountId, instrument_id AS instrumentId, SUM(quantity_open) AS quantity, SUM(quantity_open * cost_per_unit) AS costMinor, currency
         FROM lots GROUP BY account_id, instrument_id`,
      ),
    db
      .prepare(
        `SELECT id, person_id AS personId, account_id AS accountId, instrument_id AS instrumentId, quantity, cost_minor AS costMinor, currency, acquired_on AS acquiredOn
         FROM manual_assets m WHERE kind = 'fixed_holding' AND status = 'active'`,
      ),
    db
      .prepare(
        // One primary-key seek per instrument, not a scan of every stored price. CROSS JOIN pins the
        // join order: without table statistics SQLite chose to scan prices_daily (15 ms vs 0.03 ms on 45k rows).
        `SELECT p.instrument_id AS instrumentId, p.price, p.price_date AS priceDate, p.currency
         FROM instruments i CROSS JOIN prices_daily p ON p.instrument_id = i.id
           AND p.price_date = (SELECT MAX(price_date) FROM prices_daily WHERE instrument_id = i.id AND price_date <= ?)`,
      )
      .bind(asOf),
    db
      .prepare(
        `SELECT instrumentId, price, priceDate, currency FROM (
           SELECT instrument_id AS instrumentId, price, trade_date AS priceDate, currency,
                  ROW_NUMBER() OVER (PARTITION BY instrument_id ORDER BY trade_date DESC, id DESC) AS rn
           FROM inv_txns WHERE price IS NOT NULL AND instrument_id IS NOT NULL AND kind IN ('buy', 'sell') AND trade_date <= ?)
         WHERE rn = 1`,
      )
      .bind(asOf),
    db.prepare("SELECT base, rate_date AS rateDate, rate FROM fx_daily WHERE quote = 'INR' AND rate_date <= ?").bind(asOf),
    invTxnsStatement(db),
    db
      .prepare(
        `SELECT sell_txn_id AS sellTxnId, account_id AS accountId, instrument_id AS instrumentId, sold_on AS soldOn, currency,
                SUM(quantity) AS quantity, SUM(proceeds_minor - cost_minor) AS gainMinor
         FROM realised_gains GROUP BY sell_txn_id`,
      ),
    splitsStatement(db),
  ]);

  const ownersByAccount = new Map<string, Owner[]>();
  for (const o of owners) {
    const list = ownersByAccount.get(o.accountId);
    const owner = { personId: o.personId, share: o.share };
    if (list) list.push(owner);
    else ownersByAccount.set(o.accountId, [owner]);
  }
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const instrumentById = new Map(instruments.map((i) => [i.id, i]));
  const priceById = new Map(prices.map((p) => [p.instrumentId, p]));
  const lastTradeById = new Map(lastTrades.map((p) => [p.instrumentId, p]));
  const fxOn = createFxLookup(fxRows);

  const items: ValuedItem[] = [];
  const holdingWrites: D1PreparedStatement[] = [db.prepare("DELETE FROM holdings_daily WHERE as_of = ?").bind(asOf)];
  let lastTradePriced = 0;
  let unvalued = 0;
  const valueByPosition = new Map<string, number>();
  const costByPosition = new Map<string, number>();

  const positions = [
    ...lots.map((l) => ({ ...l, ownersOverride: undefined as Owner[] | undefined })),
    ...fixed.map((f) => ({
      accountId: f.accountId,
      instrumentId: f.instrumentId,
      quantity: f.quantity,
      costMinor: f.costMinor ?? 0,
      currency: f.currency,
      ownersOverride: [{ personId: f.personId, share: 1 }],
    })),
  ];
  for (const pos of positions) {
    const account = accountById.get(pos.accountId);
    const instrument = instrumentById.get(pos.instrumentId);
    if (!account || !instrument || pos.quantity <= 1e-9) continue;
    const market = priceById.get(pos.instrumentId);
    const quote = market ?? lastTradeById.get(pos.instrumentId);
    const fx = quote ? fxOn(quote.currency, asOf) : undefined;
    const costFx = fxOn(pos.currency, asOf);
    if (!quote || fx === undefined || costFx === undefined) {
      unvalued++;
      holdingWrites.push(reviewItemStatement(db, "price_missing", `instrument:${pos.instrumentId}`, "No price or FX rate stored; left out of net worth"));
      continue;
    }
    if (!market) lastTradePriced++;
    // A price showed up since the last run: close the earlier "price missing" review item.
    holdingWrites.push(
      db
        .prepare("UPDATE review_queue SET resolved_at = ? WHERE kind = 'price_missing' AND subject = ? AND resolved_at IS NULL")
        .bind(new Date().toISOString(), `instrument:${pos.instrumentId}`),
    );
    // The units already count a split the last price came before.
    const since = splits.reduce((r, e) => (e.instrumentId === pos.instrumentId && e.exDate > quote.priceDate && e.exDate <= asOf ? r * e.ratio : r), 1);
    const price = quote.price / since;
    const valueInrPaise = Math.round(pos.quantity * price * 100 * fx);
    const costInrPaise = Math.round(pos.costMinor * costFx);
    const positionKey = `${pos.accountId}\u0000${pos.instrumentId}`;
    valueByPosition.set(positionKey, (valueByPosition.get(positionKey) ?? 0) + valueInrPaise);
    costByPosition.set(positionKey, (costByPosition.get(positionKey) ?? 0) + costInrPaise);
    items.push({ valueInrPaise, assetClass: instrument.assetClass, platform: account.platform, owners: pos.ownersOverride ?? ownersByAccount.get(pos.accountId) ?? [] });
    holdingWrites.push(
      db
        .prepare(
          `INSERT INTO holdings_daily (as_of, account_id, instrument_id, quantity, price, price_date, currency, fx_to_inr, value_inr_paise, cost_inr_paise)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (as_of, account_id, instrument_id) DO UPDATE SET
             quantity = quantity + excluded.quantity, value_inr_paise = value_inr_paise + excluded.value_inr_paise, cost_inr_paise = cost_inr_paise + excluded.cost_inr_paise`,
        )
        .bind(asOf, pos.accountId, pos.instrumentId, pos.quantity, price, quote.priceDate, quote.currency, fx, valueInrPaise, costInrPaise),
    );
  }

  // Bank balances: statement accounts from their last row; linked accounts from the source's own balances_daily rows.
  const statementBalances = await db
    .prepare(
      // Last statement row per account: an index seek on (account_id, txn_date, id) per account.
      `SELECT t.account_id AS accountId, t.balance_minor AS balanceMinor, t.txn_date AS balanceDate
       FROM accounts a CROSS JOIN bank_txns t ON t.id = (
         SELECT id FROM bank_txns WHERE account_id = a.id AND balance_minor IS NOT NULL AND txn_date <= ? AND source <> 'linked'
         ORDER BY txn_date DESC, id DESC LIMIT 1)
       WHERE a.closed_on IS NULL`,
    )
    .bind(asOf)
    .all<{ accountId: string; balanceMinor: number; balanceDate: string }>();
  for (const b of statementBalances.results) {
    const account = accountById.get(b.accountId);
    const fx = account ? fxOn(account.currency, asOf) : undefined;
    if (!account || fx === undefined) continue;
    holdingWrites.push(
      db
        .prepare(
          `INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'statement')
           ON CONFLICT (as_of, account_id) DO UPDATE SET balance_minor = excluded.balance_minor, value_inr_paise = excluded.value_inr_paise, balance_date = excluded.balance_date`,
        )
        .bind(asOf, b.accountId, b.balanceMinor, account.currency, fx, Math.round(b.balanceMinor * fx), b.balanceDate),
    );
  }
  await db.batch(holdingWrites);

  // Latest stored balance per open account (seek on (account_id, as_of)). Older ones are carried
  // forward to asOf below, so pages read one day's rows instead of searching history.
  const balances = await db
    .prepare(
      `SELECT b.account_id AS accountId, b.as_of AS asOf, b.balance_minor AS balanceMinor, b.currency, b.fx_to_inr AS fxToInr, b.balance_date AS balanceDate, b.source
       FROM accounts a CROSS JOIN balances_daily b ON b.account_id = a.id
         AND b.as_of = (SELECT MAX(as_of) FROM balances_daily WHERE account_id = a.id AND as_of <= ?)
       WHERE a.closed_on IS NULL`,
    )
    .bind(asOf)
    .all<{ accountId: string; asOf: string; balanceMinor: number; currency: string; fxToInr: number; balanceDate: string; source: string }>();
  const carryForward: D1PreparedStatement[] = [];
  for (const b of balances.results) {
    const account = accountById.get(b.accountId);
    if (!account) continue;
    const fx = fxOn(b.currency, asOf) ?? b.fxToInr;
    const valueInrPaise = Math.round(b.balanceMinor * fx);
    items.push({ valueInrPaise, assetClass: "cash", platform: account.platform, owners: ownersByAccount.get(b.accountId) ?? [] });
    if (b.asOf === asOf) continue;
    carryForward.push(
      db
        .prepare(
          `INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (as_of, account_id) DO NOTHING`,
        )
        .bind(asOf, b.accountId, b.balanceMinor, b.currency, fx, valueInrPaise, b.balanceDate, b.source),
    );
  }

  const manual = valueManualItems(await db.batch(manualItemStatements(db, asOf)), asOf, fxOn, (id) => priceById.get(id)?.price);
  items.push(...manual.items);
  unvalued += manual.unvalued;

  const netWorth = aggregateNetWorth(items);
  const coveredBySell = new Map(covered.map((r) => [r.sellTxnId, r.quantity]));
  const returns = computeReturns({ txns, fixed, valueByPosition, costByPosition, coveredBySell, realised: covered, accountById, instrumentById, ownersByAccount, fxOn, asOf });
  await db.batch([
    ...carryForward,
    db.prepare("DELETE FROM net_worth_daily WHERE as_of = ?").bind(asOf),
    db.prepare("DELETE FROM returns WHERE as_of = ?").bind(asOf),
    db.prepare("DELETE FROM seen_nights WHERE as_of = ?").bind(asOf),
    ...netWorth
      .filter((r) => r.dimension === "total" || r.dimension === "person")
      .map((r) => db.prepare("INSERT INTO seen_nights (as_of, scope_key, value_inr_paise, read_at) VALUES (?, ?, ?, ?)").bind(asOf, r.key, r.valueInrPaise, readAt)),
    ...netWorth.map((r) =>
      db.prepare("INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES (?, ?, ?, ?)").bind(asOf, r.dimension, r.key, r.valueInrPaise),
    ),
    ...returns.map((r) =>
      db
        .prepare("INSERT INTO returns (as_of, scope, scope_key, invested_inr_paise, value_inr_paise, realised_inr_paise, xirr, first_flow_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(asOf, r.scope, r.key, r.investedInrPaise, r.valueInrPaise, r.realisedInrPaise, r.xirr, r.firstFlowDate),
    ),
  ]);
  return {
    asOf,
    positions: positions.length,
    lastTradePriced,
    unvalued,
    netWorthInrPaise: netWorth.find((r) => r.dimension === "total")?.valueInrPaise ?? 0,
  };
}

/** Manual items: a value, and the day it counts from (null: throughout, as nothing says when it began). */
export interface ManualItem extends ValuedItem {
  kind: "cash" | "gold" | "deposit" | "iou" | "reported" | "own";
  from: string | null;
}

/** Cash, gold items, deposits, IOUs and figures a source reports (PPF, card dues…), as they stand on `asOf`. */
export function manualItemStatements(db: D1Database, asOf: string): D1PreparedStatement[] {
  return [
    db.prepare(
      `SELECT person_id AS personId, kind, currency, amount_minor AS amountMinor, weight_g AS weightG, purity, gold_value_minor AS goldValueMinor,
              acquired_on AS acquiredOn
       FROM manual_assets WHERE status = 'active' AND kind IN ('cash', 'gold_item')`,
    ),
    // A deposit counts until it matures: its money is then in a bank account, or in the deposit renewing it.
    db
      .prepare(
        `SELECT person_id AS personId, kind, institution, principal_minor AS principalMinor, installment_minor AS installmentMinor, rate_pct AS ratePct,
                compounding, start_date AS startDate, maturity_date AS maturityDate, pays_out AS paysOut
         FROM deposits WHERE status = 'active' AND start_date <= ?1 AND (maturity_date > ?1 OR auto_renews = 1)`,
      )
      .bind(asOf),
    db.prepare(
      `SELECT i.person_id AS personId, i.direction, i.currency, i.start_date AS startDate, i.principal_minor - COALESCE(SUM(p.amount_minor), 0) AS outstandingMinor
       FROM ious i LEFT JOIN iou_payments p ON p.iou_id = i.id WHERE i.status = 'open' GROUP BY i.id`,
    ),
    db.prepare("SELECT id FROM instruments WHERE kind = ? AND symbol = ? AND isin IS NULL").bind(GOLD_GRAM_INSTRUMENT.kind, GOLD_GRAM_INSTRUMENT.symbol),
    db.prepare("SELECT person_id AS personId, asset_class AS assetClass, platform, value_minor AS valueMinor FROM reported_values WHERE status = 'active'"),
    ownReadingsStatement(db),
  ];
}

/** Values the rows manualItemStatements read. Claims stay out of net worth (uncertain recoveries); the Assets page lists them. */
export function valueManualItems(
  results: D1Result<unknown>[],
  asOf: string,
  fxOn: (currency: string, date: string) => number | undefined,
  priceOf: (instrumentId: number) => number | undefined,
): { items: ManualItem[]; unvalued: number } {
  const [manual, deposits, ious, gold, reported, own] = results.map((r) => r.results ?? []) as [
    { personId: string; kind: string; currency: string; amountMinor: number | null; weightG: number | null; purity: number | null; goldValueMinor: number | null; acquiredOn: string | null }[],
    { personId: string; kind: "FD" | "RD"; institution: string; principalMinor: number | null; installmentMinor: number | null; ratePct: number; compounding: Compounding; startDate: string; maturityDate: string }[],
    { personId: string; direction: "lent" | "borrowed"; currency: string; startDate: string | null; outstandingMinor: number }[],
    { id: number }[],
    { personId: string; assetClass: string; platform: string; valueMinor: number }[],
    OwnReading[],
  ];
  const items: ManualItem[] = [];
  let unvalued = 0;
  const goldPerGram = gold[0] ? priceOf(gold[0].id) : undefined;
  for (const m of manual) {
    const owners = [{ personId: m.personId, share: 1 }];
    if (m.kind === "cash") {
      const fx = fxOn(m.currency, asOf);
      if (fx === undefined || m.amountMinor === null) {
        unvalued++;
        continue;
      }
      items.push({ kind: "cash", from: null, valueInrPaise: Math.round(m.amountMinor * fx), assetClass: "cash", platform: "Cash in hand", owners });
    } else {
      // Gold at today's derived rate; the bill's metal value until a rate exists.
      const value = goldPerGram !== undefined && m.weightG !== null && m.purity !== null ? m.weightG * m.purity * goldPerGram * 100 : m.goldValueMinor;
      if (value === null) {
        unvalued++;
        continue;
      }
      items.push({ kind: "gold", from: m.acquiredOn, valueInrPaise: Math.round(value), assetClass: "gold", platform: "Physical gold", owners });
    }
  }
  for (const d of deposits) {
    items.push({ kind: "deposit", from: d.startDate, valueInrPaise: depositValueMinor(d, asOf), assetClass: "deposits", platform: d.institution, owners: [{ personId: d.personId, share: 1 }] });
  }
  for (const l of ious) {
    const fx = fxOn(l.currency, asOf);
    if (fx === undefined) {
      unvalued++;
      continue;
    }
    const sign = l.direction === "lent" ? 1 : -1;
    items.push({ kind: "iou", from: l.startDate, valueInrPaise: Math.round(sign * l.outstandingMinor * fx), assetClass: "loans", platform: "IOUs", owners: [{ personId: l.personId, share: 1 }] });
  }
  // INR figures as the source reports them; debts are already negative.
  for (const r of reported) {
    items.push({ kind: "reported", from: null, valueInrPaise: r.valueMinor, assetClass: r.assetClass, platform: r.platform, owners: [{ personId: r.personId, share: 1 }] });
  }
  // Balances only their owner knows, carried forward from the day they were typed.
  items.push(...ownItemsOn(own, asOf));
  return { items, unvalued };
}

/** Each balance kept by hand, at what it stood on that day. */
export const ownItemsOn = (rows: readonly OwnReading[], date: string): ManualItem[] =>
  readingsOn(rows, date).map((b) => ({ kind: "own", from: null, valueInrPaise: ownBalanceMinor(b, date), assetClass: ownBalanceClass(b.kind), platform: "Own balances", owners: [{ personId: b.personId, share: 1 }] }));

interface ReturnRow {
  scope: "instrument" | "account" | "asset_class" | "platform" | "person" | "family" | "person_asset_class" | "person_platform" | "person_instrument";
  key: string;
  investedInrPaise: number;
  valueInrPaise: number;
  realisedInrPaise: number;
  xirr: number | null;
  firstFlowDate: string | null;
}

function computeReturns(input: {
  txns: InvTxnRow[];
  fixed: { personId: string; accountId: string; instrumentId: number; costMinor: number | null; currency: string; acquiredOn: string | null }[];
  valueByPosition: Map<string, number>;
  /** Cost of what is still held, per position: "invested" in the broker sense. */
  costByPosition: Map<string, number>;
  /** Units of each sell matched to known buys; the rest has no known cost. */
  coveredBySell: Map<number, number>;
  /** Gain booked on each sell: proceeds minus the cost of the units it sold, in the trade's currency. */
  realised: { accountId: string; instrumentId: number; soldOn: string; currency: string; gainMinor: number }[];
  accountById: Map<string, { platform: string }>;
  instrumentById: Map<number, { assetClass: string }>;
  ownersByAccount: Map<string, Owner[]>;
  fxOn: (currency: string, date: string) => number | undefined;
  asOf: string;
}): ReturnRow[] {
  const { txns, fixed, valueByPosition, costByPosition, coveredBySell, realised, accountById, instrumentById, ownersByAccount, fxOn, asOf } = input;
  const buckets = new Map<string, { scope: ReturnRow["scope"]; key: string; flows: CashFlow[]; value: number; cost: number; flowValue: number; realised: number; firstFlowDate: string | null }>();
  const bucket = (scope: ReturnRow["scope"], key: string) => {
    const id = `${scope}\u0000${key}`;
    const found = buckets.get(id) ?? { scope, key, flows: [], value: 0, cost: 0, flowValue: 0, realised: 0, firstFlowDate: null };
    buckets.set(id, found);
    return found;
  };
  const addFlow = (b: ReturnType<typeof bucket>, flow: CashFlow) => {
    b.flows.push(flow);
    if (b.firstFlowDate === null || flow.date < b.firstFlowDate) b.firstFlowDate = flow.date;
  };
  const scopesFor = (accountId: string, instrumentId: number) => {
    const platform = accountById.get(accountId)?.platform ?? "unknown";
    const assetClass = instrumentById.get(instrumentId)?.assetClass ?? "other";
    return [
      { b: bucket("instrument", String(instrumentId)), share: 1 },
      { b: bucket("account", accountId), share: 1 },
      { b: bucket("asset_class", assetClass), share: 1 },
      { b: bucket("platform", platform), share: 1 },
      { b: bucket("family", TOTAL_KEY), share: 1 },
      ...(ownersByAccount.get(accountId) ?? []).flatMap((o) => [
        { b: bucket("person", o.personId), share: o.share },
        { b: bucket("person_asset_class", personKey(o.personId, assetClass)), share: o.share },
        { b: bucket("person_platform", personKey(o.personId, platform)), share: o.share },
        { b: bucket("person_instrument", personKey(o.personId, String(instrumentId))), share: o.share },
      ]),
    ];
  };

  for (const t of txns) {
    // Money in is negative (cost plus fees); money out is positive (proceeds minus fees).
    // A sell counts only for the units matched to known buys: proceeds of units with no known cost (an IPO
    // allotment missing from the history) would read as pure profit and blow XIRR up.
    const knownShare = t.kind === "sell" ? Math.min(1, (coveredBySell.get(t.id) ?? 0) / t.quantity) : 1;
    const cashMinor =
      t.kind === "buy" ? -(t.amountMinor + t.feesMinor) : t.kind === "sell" || t.kind === "dividend" ? (t.amountMinor - t.feesMinor) * knownShare : 0;
    const fx = fxOn(t.currency, t.tradeDate) ?? fxOn(t.currency, asOf);
    if (cashMinor === 0 || fx === undefined) continue;
    const amount = cashMinor * fx;
    for (const { b, share } of scopesFor(t.accountId, t.instrumentId)) addFlow(b, { date: t.tradeDate, amount: amount * share });
  }
  for (const r of realised) {
    const fx = fxOn(r.currency, r.soldOn) ?? fxOn(r.currency, asOf);
    if (fx === undefined) continue;
    for (const { b, share } of scopesFor(r.accountId, r.instrumentId)) b.realised += r.gainMinor * fx * share;
  }
  // A holding with no known buy date or cost (INDmoney sends only today's units and cost) has no cash flow,
  // so its value stays out of XIRR: counted as pure gain it can turn a loss into a gain.
  const noFlow = new Set<string>();
  for (const f of fixed) {
    const fx = fxOn(f.currency, f.acquiredOn ?? asOf);
    if (f.costMinor === null || !f.acquiredOn || fx === undefined) {
      noFlow.add(`${f.accountId}\u0000${f.instrumentId}`);
      continue;
    }
    for (const { b, share } of scopesFor(f.accountId, f.instrumentId)) addFlow(b, { date: f.acquiredOn, amount: -f.costMinor * fx * share });
  }
  for (const [positionKey, value] of valueByPosition) {
    const [accountId = "", instrumentId = ""] = positionKey.split("\u0000");
    const cost = costByPosition.get(positionKey) ?? 0;
    for (const { b, share } of scopesFor(accountId, Number(instrumentId))) {
      b.value += value * share;
      b.cost += cost * share;
      if (!noFlow.has(positionKey)) b.flowValue += value * share;
    }
  }
  return [...buckets.values()]
    .filter((b) => b.flows.length > 0)
    .map((b) => ({
      scope: b.scope,
      key: b.key,
      investedInrPaise: Math.round(b.cost),
      valueInrPaise: Math.round(b.value),
      realisedInrPaise: Math.round(b.realised),
      xirr: xirr([...b.flows, { date: asOf, amount: b.flowValue }]),
      firstFlowDate: b.firstFlowDate,
    }));
}
