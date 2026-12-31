// Synthetic sample data for the dev environment and the dashboard tests. Nothing here is real:
// people are generic labels, accounts and amounts are made up. Instruments are public market
// listings so the dev collector can fetch their real prices.

import { buildSheets, NO_MODEL, nightNote, saveNight } from "../src/db/ai";
import type { AiRunner } from "../src/ai/model";
import { addCash, addClaim, addDeposit, addGoldItem, addIou, addPolicy, ensureFixedHolding } from "../src/db/assets";
import { ensureAccount, ensurePeople, importBankStatement, importTradebook, linkOwnTransfers, type AccountSpec, type PersonSpec } from "../src/db/ingest";
import type { ZerodhaTrade } from "../src/importers/zerodha";
import { assignStatementDedupeKeys, type BankStatement } from "../src/importers/types";
import { addDays } from "../src/lib/dates";
import { addDecision } from "../src/db/decisions";
import { storePeriodReturns } from "../src/db/periods";
import { addOwnBalance } from "../src/db/portfolio";
import { addTaxEntry } from "../src/db/tax";
import { INDEX_FUNDS, seriesKey, US_VIX_SERIES, VIX_SERIES } from "../src/markets/collect";
import { recordDividends } from "../src/valuation/events";
import { insertRows } from "../src/valuation/backfill";
import { GOLD_GRAM_INSTRUMENT, rebuildLots, valuePortfolio } from "../src/valuation/run";

export const SAMPLE_PEOPLE: PersonSpec[] = [
  { id: "me", displayName: "Me" },
  { id: "parent1", displayName: "Parent 1" },
  { id: "parent2", displayName: "Parent 2" },
  { id: "sibling", displayName: "Sibling" },
];

export const SAMPLE_ACCOUNTS: AccountSpec[] = [
  { id: "sample-joint", kind: "bank", platform: "Bank A", label: "Joint savings (sample)", maskedNumber: "XXXX1111", source: "statement", owners: [{ personId: "me", share: 0.5 }, { personId: "parent1", share: 0.5 }] },
  { id: "sample-salary", kind: "bank", platform: "Bank B", label: "Salary account (sample)", maskedNumber: "XXXX2222", source: "statement", owners: [{ personId: "me", share: 1 }] },
  { id: "sample-zerodha", kind: "demat", platform: "Zerodha", label: "Zerodha (sample)", source: "tradebook", owners: [{ personId: "me", share: 1 }] },
  { id: "sample-demat-2", kind: "demat", platform: "Broker B", label: "Broker B (sample)", source: "tradebook", owners: [{ personId: "parent2", share: 1 }] },
  { id: "sample-crypto", kind: "crypto", platform: "Coin Exchange", label: "Coin Exchange (sample)", source: "manual", owners: [{ personId: "sibling", share: 1 }] },
];

// Days of daily valuations to build, so the net-worth trend line has something to draw.
const HISTORY_DAYS = 30;
const STATEMENT_DAYS = 120;
/** How far back `npm run sample` goes, so the charts have a year to draw. The tests keep to the shorter history. */
export const SAMPLE_YEAR_DAYS = 365;

type Row = { daysAgo: number; narration: string; amount: number; category: string };

function statement(today: string, openingRupees: number, rows: Row[], masked: string, days: number): BankStatement {
  let balance = openingRupees * 100;
  const sorted = [...rows].sort((a, b) => b.daysAgo - a.daysAgo);
  const txns = assignStatementDedupeKeys(
    sorted.map((r) => {
      balance += Math.round(r.amount * 100);
      return { txnDate: addDays(today, -r.daysAgo), narration: r.narration, refNo: null, amountMinor: Math.round(r.amount * 100), balanceMinor: balance };
    }),
  );
  return {
    maskedAccount: masked,
    periodFrom: addDays(today, -days),
    periodTo: today,
    openingBalanceMinor: openingRupees * 100,
    closingBalanceMinor: balance,
    txns,
    warnings: [],
  };
}

function monthly(days: number, daysAgoStart: number, narration: string, amount: number, category: string): Row[] {
  const rows: Row[] = [];
  for (let d = daysAgoStart; d < days; d += 30) rows.push({ daysAgo: d, narration, amount, category });
  return rows;
}

function jointRows(days: number): Row[] {
  return [
    ...monthly(days, 2, "NEFT CR PENSION SAMPLE", 40_000, "pension"),
    ...monthly(days, 6, "UPI/DR/SAMPLE GROCER/PAY", -6_200, "groceries"),
    ...monthly(days, 9, "ACH DR ELECTRICITY SAMPLE", -2_400, "utilities"),
    ...monthly(days, 14, "UPI/DR/SAMPLE PHARMACY/PAY", -1_850, "health"),
    ...monthly(days, 21, "POS SAMPLE SUPERMARKET", -3_100, "groceries"),
    { daysAgo: 40, narration: "IMPS TRANSFER TO OWN AC SAMPLE", amount: -10_000, category: "" },
    { daysAgo: 75, narration: "INT.PD SAMPLE", amount: 1_420, category: "interest" },
    // Auto-sweep rows: savings above the limit go into the linked deposit; some come back. Own transfers.
    ...monthly(days, 1, "SWEEP TFR DR SAMPLE MOD", -30_000, "Self Transfer"),
    { daysAgo: 50, narration: "SWEEP CREDT TRF SAMPLE MOD", amount: 12_000, category: "Self Transfer" },
  ];
}

function salaryRows(days: number): Row[] {
  return [
    ...monthly(days, 1, "NEFT CR SALARY SAMPLE EMPLOYER", 100_000, "salary"),
    ...monthly(days, 3, "UPI/DR/SAMPLE LANDLORD/RENT", -22_000, "rent"),
    ...monthly(days, 5, "UPI/DR/SAMPLE FOOD APP/ORDER", -1_150, "food & drinks"),
    ...monthly(days, 11, "UPI/DR/SAMPLE CAB/RIDE", -640, "transport"),
    ...monthly(days, 16, "ECOM SAMPLE ONLINE STORE", -4_300, "shopping"),
    ...monthly(days, 19, "UPI/DR/SAMPLE CAFE/PAY", -480, "food & drinks"),
    ...monthly(days, 24, "NACH DR SAMPLE SIP", -10_000, "investment"),
    { daysAgo: 39, narration: "IMPS CR FROM OWN AC SAMPLE", amount: 10_000, category: "" },
    // Money with people: one still owes some, one is even, one lent to us. And two payments nobody named.
    { daysAgo: 44, narration: "UPI/DR/SAMPLE FRIEND/TRIP", amount: -7_500, category: "Lent" },
    { daysAgo: 33, narration: "UPI/CR/SAMPLE FRIEND/BACK", amount: 4_000, category: "Return" },
    { daysAgo: 70, narration: "UPI/DR/SAMPLE FLATMATE/RENT", amount: -2_200, category: "Lent" },
    { daysAgo: 66, narration: "UPI/CR/SAMPLE FLATMATE/RENT", amount: 2_200, category: "Return" },
    { daysAgo: 88, narration: "UPI/CR/SAMPLE COUSIN/LOAN", amount: 5_000, category: "Borrowed" },
    { daysAgo: 58, narration: "UPI/DR/SAMPLE COUSIN/LOAN", amount: -1_500, category: "Return" },
    { daysAgo: 5, narration: "UPI/DR/SAMPLE STALL/PAY", amount: -320, category: "" },
    { daysAgo: 37, narration: "UPI/DR/SAMPLE STALL/PAY", amount: -280, category: "" },
  ];
}

function trade(today: string, t: { symbol: string; isin: string; segment: "EQ" | "MF"; daysAgo: number; side: "buy" | "sell"; quantity: number; price: number; id: number }): ZerodhaTrade {
  const exchange = t.segment === "EQ" ? "NSE" : "BSE";
  const tradeDate = addDays(today, -t.daysAgo);
  return {
    symbol: t.symbol, isin: t.isin, segment: t.segment, exchange, series: t.segment === "EQ" ? "EQ" : "", side: t.side, tradeDate,
    executedAt: `${tradeDate}T10:00:00`, quantity: t.quantity, price: t.price, amountMinor: Math.round(t.quantity * t.price * 100),
    tradeId: String(t.id), orderId: String(9_000_000 + t.id), dedupeKey: `zerodha:${t.segment}:${exchange}:${t.id}:${9_000_000 + t.id}`,
  };
}

// Quantities and prices are invented. The two ETFs are public, and get real prices when the dev collector runs. The fund
// has invented headlines further down, so it is invented too: an ISIN of no real fund keeps the collector from naming it.
const SAMPLE_INSTRUMENTS = [
  { symbol: "NIFTYBEES", isin: "INF204KB14I2", segment: "EQ" as const, latest: 285 },
  { symbol: "GOLDBEES", isin: "INF204KB17I5", segment: "EQ" as const, latest: 98 },
  { symbol: "Sample Nifty 50 Index Fund - Direct Plan", isin: "INFSAMPLE001", segment: "MF" as const, latest: 180 },
];

const SAMPLE_BTC = {
  personId: "sibling", accountId: "sample-crypto", label: "BTC (sample)",
  instrument: { symbol: "BTC", name: "Bitcoin", kind: "crypto" as const, assetClass: "crypto" as const, currency: "INR", ticker: "BTC-INR" },
  quantity: 0.01, costMinor: 6_500_000, currency: "INR",
};
const SAMPLE_BTC_INR = 8_000_000;
const SAMPLE_GOLD_INR_PER_GRAM = 12_500;
const SAMPLE_USD_INR = 88.5;

/** Deterministic gentle walk ending at `latest` today. */
function priceOn(latest: number, daysAgo: number, seed: number): number {
  const drift = 1 - daysAgo * 0.0015;
  const wobble = Math.sin((daysAgo + seed) / 3) * 0.006;
  return Math.round(latest * (drift + wobble) * 100) / 100;
}

export async function seedSampleData(db: D1Database, today: string, statementDays = STATEMENT_DAYS): Promise<{ bankRows: number; trades: number; valuations: number }> {
  await ensurePeople(db, SAMPLE_PEOPLE);
  for (const account of SAMPLE_ACCOUNTS) await ensureAccount(db, account);

  const jointList = jointRows(statementDays);
  const salaryList = salaryRows(statementDays);
  const joint = await importBankStatement(db, { accountId: "sample-joint", kind: "sbi_xlsx", statement: statement(today, 180_000, jointList, "XXXX1111", statementDays), fileSha256: null });
  const salary = await importBankStatement(db, { accountId: "sample-salary", kind: "dcb_pdf", statement: statement(today, 50_000, salaryList, "XXXX2222", statementDays), fileSha256: null });
  // Sample categories so the Spending page has something to group (there is no categoriser yet).
  for (const row of [...jointList, ...salaryList].filter((r) => r.category)) {
    await db.prepare("UPDATE bank_txns SET category = ? WHERE narration = ? AND category IS NULL").bind(row.category, row.narration).run();
  }

  const trades = [
    trade(today, { ...SAMPLE_INSTRUMENTS[0]!, daysAgo: 420, side: "buy", quantity: 120, price: 245, id: 1 }),
    trade(today, { ...SAMPLE_INSTRUMENTS[0]!, daysAgo: 210, side: "buy", quantity: 80, price: 262, id: 2 }),
    trade(today, { ...SAMPLE_INSTRUMENTS[0]!, daysAgo: 70, side: "sell", quantity: 40, price: 276, id: 3 }),
    trade(today, { ...SAMPLE_INSTRUMENTS[1]!, daysAgo: 310, side: "buy", quantity: 600, price: 66, id: 4 }),
    trade(today, { ...SAMPLE_INSTRUMENTS[2]!, daysAgo: 480, side: "buy", quantity: 1_000, price: 150, id: 5 }),
    trade(today, { ...SAMPLE_INSTRUMENTS[2]!, daysAgo: 160, side: "buy", quantity: 400, price: 168, id: 6 }),
  ];
  const tb = await importTradebook(db, { accountId: "sample-zerodha", trades, fileSha256: null });
  const tb2 = await importTradebook(db, { accountId: "sample-demat-2", trades: [trade(today, { ...SAMPLE_INSTRUMENTS[0]!, daysAgo: 390, side: "buy", quantity: 150, price: 248, id: 7 })], fileSha256: null });

  await ensureFixedHolding(db, { ...SAMPLE_BTC, acquiredOn: addDays(today, -300) });
  await db
    .prepare("INSERT OR IGNORE INTO instruments (symbol, name, kind, asset_class, currency, tax_class) VALUES (?, ?, ?, ?, 'INR', 'other')")
    .bind(GOLD_GRAM_INSTRUMENT.symbol, GOLD_GRAM_INSTRUMENT.name, GOLD_GRAM_INSTRUMENT.kind, GOLD_GRAM_INSTRUMENT.assetClass)
    .run();

  // Seeded prices for the last HISTORY_DAYS days, so valuations work offline.
  const ids = await db.prepare("SELECT id, symbol, isin FROM instruments").all<{ id: number; symbol: string; isin: string | null }>();
  const latestBySymbol = new Map<string, number>([
    ...SAMPLE_INSTRUMENTS.map((i) => [i.symbol, i.latest] as const),
    ["BTC", SAMPLE_BTC_INR],
    [GOLD_GRAM_INSTRUMENT.symbol, SAMPLE_GOLD_INR_PER_GRAM],
  ]);
  const priceRows: D1PreparedStatement[] = [];
  for (const inst of ids.results) {
    const latest = latestBySymbol.get(inst.symbol);
    if (latest === undefined) continue;
    for (let d = 0; d < HISTORY_DAYS; d++) {
      priceRows.push(
        db
          .prepare("INSERT OR IGNORE INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, 'INR', 'sample', ?)")
          .bind(inst.id, addDays(today, -d), priceOn(latest, d, inst.id), `${today}T00:00:00Z`),
      );
    }
  }
  priceRows.push(db.prepare("INSERT OR IGNORE INTO fx_daily (base, quote, rate_date, rate, source, fetched_at) VALUES ('USD', 'INR', ?, ?, 'sample', ?)").bind(addDays(today, -HISTORY_DAYS), SAMPLE_USD_INR, `${today}T00:00:00Z`));
  await db.batch(priceRows);

  await addCash(db, { personId: "me", label: "Wallet", amount: 5_000 });
  await addCash(db, { personId: "parent1", label: "Cash at home", amount: 15_000 });
  await addGoldItem(db, { personId: "parent1", label: "Necklace (sample)", weightG: 25, purity: 22, goldValue: 240_000, making: 20_000, gst: 7_800, acquiredOn: addDays(today, -800) });
  await addGoldItem(db, { personId: "parent2", label: "Coin (sample)", weightG: 5, purity: 24, acquiredOn: addDays(today, -1200) });
  await addDeposit(db, { personId: "parent2", kind: "FD", institution: "Sample Bank", accountNumber: "000000004444", principal: 400_000, ratePct: 7, compounding: "quarterly", startDate: addDays(today, -220), maturityDate: addDays(today, 145) });
  await addDeposit(db, { personId: "parent1", kind: "RD", institution: "Sample Co-op Bank", monthlyInstallment: 3_000, ratePct: 6.5, compounding: "quarterly", startDate: addDays(today, -670), maturityDate: addDays(today, 60) });
  await addIou(db, { personId: "me", counterparty: "Friend A", direction: "lent", principal: 12_000, startDate: addDays(today, -45), dueDate: addDays(today, 20) });
  await addClaim(db, { personId: "me", label: "Travel refund (sample)", expectedAmount: 140, currency: "USD" });
  await addPolicy(db, { insurer: "Sample Health Insurer", kind: "health", planName: "Family floater", policyNumber: "SAMPLE-0000-7777", cover: 800_000, premium: 18_000, premiumFrequency: "yearly", renewalDate: addDays(today, 25), insured: ["me", "parent1", "parent2", "sibling"] });
  // Tax: invented profiles that exercise each case (a salary, presumptive professional income, a minor) and typed lines.
  await db.batch([
    db.prepare("UPDATE people SET birth_year = 1990, tax_regime = 'new', income_basis = 'salary' WHERE id = 'me'"),
    db.prepare("UPDATE people SET birth_year = 1970, is_parent = 1 WHERE id = 'parent1'"),
    db.prepare("UPDATE people SET birth_year = 1968, is_parent = 1, tax_regime = 'new', income_basis = 'presumptive_professional' WHERE id = 'parent2'"),
    db.prepare("UPDATE people SET birth_year = 2012, birth_month = 5 WHERE id = 'sibling'"),
  ]);
  await addTaxEntry(db, { personId: "me", kind: "salary", amount: 1_500_000, label: "Sample employer" });
  await addTaxEntry(db, { personId: "parent2", kind: "professional", amount: 2_800_000, label: "Sample client" });
  await addTaxEntry(db, { personId: "parent2", kind: "advance", amount: 40_000, paidOn: addDays(today, -30) });
  await addTaxEntry(db, { personId: "parent1", kind: "other", amount: 180_000, label: "Interest" });
  await addTaxEntry(db, { personId: "sibling", kind: "other", amount: 12_000, label: "Savings interest" });

  // Each row arrived the day it happened, as a nightly sync would have it, not all at once today.
  await db.prepare("UPDATE bank_txns SET created_at = txn_date || 'T02:30:00.000Z'").run();
  await linkOwnTransfers(db);
  await rebuildLots(db);
  for (let d = HISTORY_DAYS - 1; d >= 0; d--) await valuePortfolio(db, addDays(today, -d), `${addDays(today, -d)}T02:30:00.000Z`);
  return { bankRows: joint.inserted + salary.inserted, trades: tb.inserted + tb2.inserted, valuations: HISTORY_DAYS };
}

/** Trends and two nights of notes for the sample holdings, so the screens that rest on them have something to show. */
export async function seedSampleNights(db: D1Database, today: string): Promise<void> {
  const held = (await db.prepare("SELECT DISTINCT i.id, i.symbol FROM lots l JOIN instruments i ON i.id = l.instrument_id WHERE l.quantity_open > 0 ORDER BY i.id").all<{ id: number; symbol: string }>()).results;
  const yesterday = addDays(today, -1);
  const signal = (asOf: string, series: string, close: number, distEma200: number, ret3m: number) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO signals_daily (as_of, series, close, sma50, sma200, ema200, dist_ema200, rsi14, high_52w, low_52w, from_high, ret_1m, ret_3m, ret_1y, trend, rsi_zone, drawdown_zone, cross)
         VALUES (?, ?, ?, ?, ?, ?, ?, 48, ?, ?, -0.04, ?, ?, 0.08, ?, 'neutral', 'near_high', ?)`,
      )
      .bind(asOf, series, close, close * (1 - distEma200 / 2), close * (1 - distEma200), close / (1 + distEma200), distEma200, close * 1.04, close * 0.8, ret3m / 3, ret3m, distEma200 >= 0 ? "above" : "below", distEma200 >= 0 ? "golden" : "death");
  // No model is called: each subject's lines are its own first facts, and the notes say so.
  const echo = (facts: readonly { id: string; text: string }[]): AiRunner => ({ run: async () => ({ choices: [{ message: { content: facts.slice(0, 3).map((f) => `${f.text}. [${f.id}]`).join("\n") } }] }) });
  // Night by night, as the collector does it: the facts read the newest trends there are.
  for (const { asOf, lean, nifty } of [
    { asOf: yesterday, lean: 1, nifty: 25_880 },
    { asOf: today, lean: -1, nifty: 26_010 },
  ]) {
    await db.batch([
      signal(asOf, "nse:Nifty 50", nifty, 0.03, 0.04),
      db.prepare("INSERT OR IGNORE INTO series_daily (series, as_of, close, source) VALUES ('nse:Nifty 50', ?, ?, 'sample')").bind(asOf, nifty),
      // The first holding turns down overnight and the second turns up; the rest hold their trend.
      ...held.map((h, i) => signal(asOf, `ins:${h.id}`, 100, i === 0 ? 0.05 * lean : i === 1 ? -0.05 * lean : 0.04, i === 0 ? 0.06 * lean : i === 1 ? -0.06 * lean : 0.05)),
    ]);
    const sheets = await buildSheets(db, asOf);
    await saveNight(db, await Promise.all([sheets.portfolio, sheets.market, ...sheets.holdings].map((sheet) => nightNote(echo(sheet.facts), sheet, asOf, false))));
  }
  await db.prepare("UPDATE ai_notes SET model = ?").bind(NO_MODEL).run();
}

/** Index funds, dividends, balances kept by hand, a US holding without buy dates, headlines and decisions: what the Wealth pages rest on. */
export async function seedSampleViews(db: D1Database, today: string): Promise<void> {
  const YEARS_BACK = 900;
  const series = Object.values(INDEX_FUNDS).flatMap((code, k) =>
    Array.from({ length: YEARS_BACK }, (_, d) => [seriesKey.mfapi(code), addDays(today, -d), Math.round((160 - 20 * k) * (1 - d * (0.00032 + k * 0.0001) + Math.sin((d + k * 40) / 45) * 0.035) * 1e4) / 1e4, "sample"]),
  );
  await insertRows(db, "INSERT OR IGNORE INTO series_daily (series, as_of, close, source) VALUES ", "(?, ?, ?, ?)", series, 24);
  const id = async (symbol: string) => (await db.prepare("SELECT id FROM instruments WHERE symbol = ?").bind(symbol).first<number>("id")) as number;
  const etf = await id("NIFTYBEES");
  const fund = await id("Sample Nifty 50 Index Fund - Direct Plan");
  const gold = await id("GOLDBEES");
  const past = [[etf, 285], [gold, 98], [fund, 180]].flatMap(([instrument, latest]) =>
    Array.from({ length: 520 - HISTORY_DAYS }, (_, i) => i + HISTORY_DAYS).map((d) => [instrument, addDays(today, -d), Math.round((latest as number) * (1 - d * 0.00045 + Math.sin((d + (instrument as number) * 30) / 50) * 0.04) * 100) / 100, "INR", "sample", `${today}T00:00:00Z`]),
  );
  await insertRows(db, "INSERT OR IGNORE INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES ", "(?, ?, ?, ?, ?, ?)", past, 16);
  await db.prepare("INSERT OR IGNORE INTO instrument_events (instrument_id, ex_date, kind, value, currency, source, fetched_at) VALUES (?, ?, 'dividend', 2.5, 'INR', 'sample', ?)").bind(etf, addDays(today, -120), `${today}T00:00:00Z`).run();
  await recordDividends(db);

  // A US share the way INDmoney reports it, of an invented company since its headlines are invented: units and cost today, no buy dates; a little more bought each week.
  await ensureAccount(db, { id: "sample-us", kind: "broker_us", platform: "INDmoney", label: "US stocks (sample)", currency: "USD", source: "indmoney", owners: [{ personId: "me", share: 1 }] });
  await ensureFixedHolding(db, {
    personId: "me", accountId: "sample-us", label: "Sample Software", quantity: 1, costMinor: 4_200_000, currency: "INR", acquiredOn: null,
    instrument: { symbol: "SAMPLE", name: "Sample Software", kind: "stock", assetClass: "equity", currency: "USD" },
  });
  const us = await id("SAMPLE");
  for (let d = HISTORY_DAYS - 1; d >= 0; d--) {
    const date = addDays(today, -d);
    await db.prepare("INSERT OR IGNORE INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, 'INR', 'sample', ?)").bind(us, date, 45_000 + Math.sin(d / 4) * 1_200, `${today}T00:00:00Z`).run();
  }
  await addOwnBalance(db, { personId: "me", kind: "epf", label: "EPF", balance: 180_000, monthly: 3_600, ratePct: 8.25, asOf: addDays(today, -60) });
  await addOwnBalance(db, { personId: "parent2", kind: "property", label: "Flat", balance: 4_500_000, ratePct: 4, asOf: addDays(today, -20) });
  await addOwnBalance(db, { personId: "parent2", kind: "loan", label: "Car loan", balance: 220_000, monthly: 9_500, ratePct: 9.2, asOf: addDays(today, -35) });
  // From the first night the US share is seen, so its weekly buys are there to read.
  for (let d = HISTORY_DAYS - 1; d >= 0; d--) {
    await db.prepare("UPDATE manual_assets SET quantity = ?, cost_minor = ? WHERE instrument_id = ?").bind(1 - Math.floor(d / 7) * 0.05, 4_200_000 - Math.floor(d / 7) * 225_000, us).run();
    await valuePortfolio(db, addDays(today, -d), `${addDays(today, -d)}T02:30:00.000Z`);
  }

  await addDecision(db, { subject: "mf:120716", name: "Sample Nifty 50 Index Fund - Direct Plan - Growth", personId: "me", action: "add", amount: 10_000, reason: "Low fee, and it tracks its index closely", changeMind: "The fee going up, or a wide gap to the index", price: 172.4 }, addDays(today, -95));
  await addDecision(db, { subject: "yahoo:AAPL", name: "Apple Inc.", personId: "me", action: "skip", reason: "Already a large part of the index fund", price: 18_400 }, addDays(today, -12));
  await db.batch([
    db.prepare("UPDATE decisions SET latest_price = price * 1.061, latest_index = index_level * 1.032, latest_on = ?").bind(today),
    db.prepare("UPDATE decision_checks SET price = 179.1, index_level = (SELECT index_level * 1.028 FROM decisions WHERE id = decision_id) WHERE due_on <= ?").bind(today),
  ]);
  const at = (days: number) => `${addDays(today, -days)}T06:00:00.000Z`;
  await insertRows(
    db,
    "INSERT OR IGNORE INTO news_items (subject, kind, title, url, publisher, published_at, fetched_at) VALUES ",
    "(?, ?, ?, ?, ?, ?, ?)",
    [
      ["Sample Fund raises its cash holding to 18 percent", 1],
      ["Sample Fund shares exposure rises as markets rally 2 percent", 2],
      ["Best index funds to buy now", 3],
      ["Regulator tightens rules on how funds report overseas holdings", 4],
    ].map(([title, days], i) => [`ins:${fund}`, "news", title, `https://example.test/${i}`, "Sample Publisher", at(days as number), at(0)]),
    14,
  );
  // One fund with a three-year record against its index; the others have none yet.
  await db.prepare("INSERT OR REPLACE INTO fund_stats (instrument_id, as_of, plan, rolling_3y_beat_share, rolling_windows, down_capture_3y) VALUES (?, ?, 'direct', 0.8, 24, 0.82)").bind(fund, today).run();
  // A share in the news: read for what each headline means for it, one story run twice, one not read yet.
  await insertRows(
    db,
    "INSERT OR IGNORE INTO news_items (subject, kind, title, url, publisher, published_at, fetched_at, matters, tone, sorted_by) VALUES ",
    "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ([
      ["Quarterly profit beats estimates on cloud demand", 1, 0.95, 0.92],
      ["Cloud demand lifts quarterly profit past estimates", 1, 0.93, 0.88],
      ["Approval won to sell chips in Europe", 2, 0.9, 0.81],
      ["Regulator opens antitrust probe", 3, 0.91, -0.9],
      ["Headquarters move to Austin", 4, 0.62, 0.05],
      ["Is it time to buy more?", 2, 0.06, 0.1],
      ["New finance chief named", 0, null, null],
    ] as [string, number, number | null, number | null][]).map(([title, days, matters, tone], i) => [`ins:${us}`, "news", title, `https://example.test/us-${i}`, `Sample Daily ${i}`, at(days), at(0), matters, tone, matters === null ? null : "sample"]),
    10,
  );
  await db.prepare("INSERT OR REPLACE INTO analyst_views (instrument_id, consensus, analysts, buy_share, hold_share, sell_share, target_upside, as_of) VALUES (?, 'Buy', 30, 0.8, 0.15, 0.05, 0.124, ?)").bind(us, today).run();
  // A year of both VIXes, the mood index daily for nine days and as its source remembers it, and one day's readings.
  const vix = (level: number, d: number) => Math.round((level + Math.sin(d / 23) * 2.6 + Math.sin(d / 5) * 0.8 + (d > 150 && d < 175 ? 9 - Math.abs(d - 162) * 0.7 : 0)) * 100) / 100;
  await insertRows(
    db,
    "INSERT OR IGNORE INTO series_daily (series, as_of, close, source) VALUES ",
    "(?, ?, ?, 'sample')",
    Array.from({ length: 366 }, (_, d) => d).filter((d) => ![0, 6].includes(new Date(`${addDays(today, -d)}T00:00:00Z`).getUTCDay())).flatMap((d) => [[VIX_SERIES, addDays(today, -d), vix(13.4, d)], [US_VIX_SERIES, addDays(today, -d), vix(17.8, d + 9)]]),
    30,
  );
  await insertRows(
    db,
    "INSERT OR IGNORE INTO market_daily (as_of, metric, value, source) VALUES ",
    "(?, ?, ?, 'sample')",
    [
      ...[0, 1, 2, 3, 5, 6, 7, 8, 9].map((d) => [addDays(today, -d), "mmi", 56 + Math.round(Math.sin(d / 2) * 60) / 10]),
      [addDays(today, -31), "mmi", 71.4], [addDays(today, -367), "mmi", 34.8],
      [today, "vix", vix(13.4, 0)], [today, "vix_pct_1y", 41], [today, "stocks_up", 1480], [today, "stocks_down", 1120], [today, "fii_index_futures_long", 0.31],
      [today, "us_vix", vix(17.8, 9)], [today, "us_vix_pct_1y", 56], [today, "spx_vs_125d", 0.036],
    ],
    30,
  );
  // The daily closes the nightly run keeps for what is held, and for the index beside it.
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO series_daily (series, as_of, close, source) SELECT 'ins:' || instrument_id, price_date, price, 'sample' FROM prices_daily WHERE instrument_id IN (SELECT instrument_id FROM holdings_daily)"),
    db.prepare("INSERT OR IGNORE INTO series_daily (series, as_of, close, source) SELECT 'nse:Nifty 50', as_of, ROUND(close * 162.5, 2), 'sample' FROM series_daily WHERE series = ? AND as_of < ?").bind(seriesKey.mfapi(INDEX_FUNDS["Nifty 50"] as string), addDays(today, -1)),
  ]);
  await storePeriodReturns(db, today);
}

/** Net worth for each day of the year before the short history, from the same trades and statements. */
export async function seedSampleYear(db: D1Database, today: string): Promise<void> {
  const { results } = await db.prepare("SELECT id, symbol FROM instruments WHERE symbol IN ('BTC', ?)").bind(GOLD_GRAM_INSTRUMENT.symbol).all<{ id: number; symbol: string }>();
  const earlier = Array.from({ length: SAMPLE_YEAR_DAYS - HISTORY_DAYS + 1 }, (_, i) => HISTORY_DAYS + i);
  const prices = results.flatMap(({ id, symbol }) => {
    const latest = symbol === "BTC" ? SAMPLE_BTC_INR : SAMPLE_GOLD_INR_PER_GRAM;
    return earlier.map((d) => [id, addDays(today, -d), Math.round(latest * (0.97 - d * 0.0005 + Math.sin((d + id * 30) / 45) * 0.03)), "INR", "sample", `${today}T00:00:00Z`]);
  });
  await insertRows(db, "INSERT OR IGNORE INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES ", "(?, ?, ?, ?, ?, ?)", prices, 16);
  for (const d of earlier.reverse()) await valuePortfolio(db, addDays(today, -d));
  await storePeriodReturns(db, today);
}
