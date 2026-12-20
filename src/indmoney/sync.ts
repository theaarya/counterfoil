import type { StepOutcome } from "../collector/steps";
import { accountStatements } from "../db/ingest";
import { majorToMinor } from "../lib/money";
import type { IndmoneyClient } from "./client";

// INDmoney → our tables. Each US stock is a fixed holding (units and INR cost) on one broker account,
// priced daily from INDmoney's INR unit price; the USD wallet is a daily INR balance. Values therefore
// follow INDmoney's own USD→INR rate ⚠, and with no trade history these holdings carry no XIRR.

export const INDMONEY_US_ACCOUNT_ID = "indmoney-us";
export const INDMONEY_WALLET_ACCOUNT_ID = "indmoney-wallet";
const PLATFORM = "INDmoney";

export async function syncIndmoney(db: D1Database, client: IndmoneyClient, config: { asOf: string; personId: string }): Promise<StepOutcome> {
  const holdings = await client.usStockHoldings();
  const walletInr = await client.walletInr();
  const owners = [{ personId: config.personId, share: 1 }];
  const fetchedAt = new Date().toISOString();

  await db.batch([
    ...accountStatements(db, { id: INDMONEY_US_ACCOUNT_ID, kind: "broker_us", platform: PLATFORM, label: "US stocks (INDmoney)", currency: "USD", source: "indmoney", owners, ownersIfNew: true }),
    ...accountStatements(db, { id: INDMONEY_WALLET_ACCOUNT_ID, kind: "wallet", platform: PLATFORM, label: "US wallet cash (INDmoney)", currency: "USD", source: "indmoney", owners, ownersIfNew: true }),
    ...holdings.map((h) =>
      db
        .prepare(
          `INSERT INTO instruments (symbol, name, kind, asset_class, currency, tax_class) VALUES (?, ?, 'stock', 'equity', 'USD', 'other')
           ON CONFLICT (kind, symbol) WHERE isin IS NULL DO UPDATE SET name = COALESCE(excluded.name, instruments.name)`,
        )
        .bind(h.investment_code, h.investment ?? null),
    ),
  ]);
  const found = holdings.length
    ? await db.batch<{ id: number }>(holdings.map((h) => db.prepare("SELECT id FROM instruments WHERE kind = 'stock' AND symbol = ? AND isin IS NULL").bind(h.investment_code)))
    : [];
  const ids = found.map((r) => r.results[0]?.id);

  const writes = holdings.flatMap((h, i) => {
    const id = ids[i];
    if (id === undefined) return [];
    return [
      db
        .prepare(
          `INSERT INTO manual_assets (person_id, kind, label, currency, account_id, instrument_id, quantity, cost_minor)
           VALUES (?, 'fixed_holding', ?, 'INR', ?, ?, ?, ?)
           ON CONFLICT (account_id, instrument_id) WHERE kind = 'fixed_holding' AND status = 'active'
           DO UPDATE SET quantity = excluded.quantity, cost_minor = excluded.cost_minor, label = excluded.label`,
        )
        .bind(config.personId, h.investment ?? h.investment_code, INDMONEY_US_ACCOUNT_ID, id, h.total_units, majorToMinor(h.invested_amount)),
      db
        .prepare(
          `INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, 'INR', 'indmoney', ?)
           ON CONFLICT (instrument_id, price_date) DO UPDATE SET price = excluded.price, currency = excluded.currency, source = excluded.source, fetched_at = excluded.fetched_at`,
        )
        .bind(id, config.asOf, h.unit_price, fetchedAt),
    ];
  });
  const walletMinor = majorToMinor(walletInr);
  const results = await db.batch([
    // Sold out: no longer in INDmoney's (complete) list.
    db
      .prepare(
        `UPDATE manual_assets SET status = 'closed'
         WHERE account_id = ? AND kind = 'fixed_holding' AND status = 'active' AND instrument_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .bind(INDMONEY_US_ACCOUNT_ID, JSON.stringify(ids.filter((id) => id !== undefined))),
    ...writes,
    db
      .prepare(
        `INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source)
         VALUES (?, ?, ?, 'INR', 1, ?, ?, 'indmoney')
         ON CONFLICT (as_of, account_id) DO UPDATE SET balance_minor = excluded.balance_minor, value_inr_paise = excluded.value_inr_paise, balance_date = excluded.balance_date`,
      )
      .bind(config.asOf, INDMONEY_WALLET_ACCOUNT_ID, walletMinor, walletMinor, config.asOf),
  ]);
  const closed = results[0]?.meta.changes ?? 0;
  const missing = holdings.length - writes.length / 2;
  return {
    source: "indmoney",
    ok: missing === 0,
    rows: holdings.length,
    detail: [`${holdings.length} US holdings`, closed > 0 && `${closed} closed`, missing > 0 && `${missing} without an instrument row`].filter(Boolean).join(", "),
  };
}
