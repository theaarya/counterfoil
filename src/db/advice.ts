import { z } from "zod";
import { DUES_DAYS, SLEEVES, type AdviceFacts, type FundFact, type HoldingFact, type Mix, type PeriodFacts } from "../analysis/advice";
import { fullMonths, middle } from "../analysis/money";
import { addDays, daysBetween, nowIso } from "../lib/dates";
import { minorToMajor } from "../lib/money";
import type { FundCard } from "./markets";
import { accountsWithBalances, assetsView, flowsByMonth, arrivedStatement, listPeople, netWorthSnapshot, seenNightSql, type AccountView, type AssetsView, type HoldingRow, type MonthlyFlow, type NetWorthSnapshot, POLICY_GRACE_DAYS } from "./queries";
import { TOTAL_KEY as FAMILY_KEY } from "../valuation/aggregate";
import { readPrefs, type Prefs } from "./prefs";
import { taxPosition } from "./tax";

// Facts for src/analysis/advice.ts, read in one batch beside what Home and Wealth already load. Card states and the
// target mix are the only rows counterfoil writes for suggestions.

/** The usual month is the middle one of this many full months before the one it is held against. */
export const USUAL_MONTHS = 6;
/** Fewer full months than this say nothing about what living costs. */
const LIVING_MIN_MONTHS = 3;
/** A snoozed card comes back after this many days. */
export const SNOOZE_DAYS = 30;
const WEEK_DAYS = 7;
// A yearly bill, not a month's living: tax payments stay out of the spending the emergency fund is measured in.
const NOT_LIVING_COSTS = /^tax(es)?$/i;

export interface AdviceContext {
  today: string;
  asOf: string;
  personId: string | null;
  people: { id: string; displayName: string }[];
  accounts: AccountView[];
  assets: AssetsView;
  snapshot: NetWorthSnapshot;
  /** At least USUAL_MONTHS + 1 months of "spent" rows from flowsByMonth. */
  /** Every month's money, the full months a usual one is taken from included. */
  flows: MonthlyFlow[];
  /** Settings' months of spending to keep in savings. */
  keepMonths: number;
  /** Settings' most one share may be of all investments. */
  maxShare?: number;
}

export interface Advice {
  facts: AdviceFacts;
  /** Since the valuation before this one, and over the last seven days. */
  night: PeriodFacts;
  week: PeriodFacts;
  /** Card ids hidden today: done, dismissed, or snoozed until after today. */
  hidden: Set<string>;
}

const rupees = minorToMajor;
const share = (owners: { personId: string; share: number }[], personId: string | null) => (personId ? (owners.find((o) => o.personId === personId)?.share ?? 0) : 1);

export interface AdviceRows {
  batch: D1Result<unknown>[];
  tax: Awaited<ReturnType<typeof taxPosition>> | null;
}

/** A period's five statements, in the order periodFacts reads them: price moves, net worth, bank rows, where invested money sits, Nifty 50. */
function periodStatements(db: D1Database, from: string, to: string, personId: string | null): D1PreparedStatement[] {
  const scope = personId ?? FAMILY_KEY;
  return [
    // What was held then and how far its price moved since, by instrument. Units a split or bonus added since count
    // with the old ones, so a split reads as no move.
    db
      .prepare(
        `WITH b AS (SELECT * FROM holdings_daily WHERE as_of = (SELECT MAX(as_of) FROM holdings_daily WHERE as_of <= ?3)),
         added AS (SELECT account_id, instrument_id, SUM(quantity) AS units FROM inv_txns
                   WHERE kind IN ('split', 'bonus') AND trade_date > (SELECT MAX(as_of) FROM b) AND trade_date <= ?2 GROUP BY account_id, instrument_id)
         SELECT COALESCE(i.name, i.symbol) AS name, SUM(b.value_inr_paise * COALESCE(o.share, 1)) AS beforePaise,
                SUM((CASE WHEN a.units > 0 THEN b.quantity + a.units ELSE b.quantity * COALESCE((SELECT EXP(SUM(LN(e.value))) FROM instrument_events e
                  WHERE e.kind = 'split' AND e.instrument_id = b.instrument_id AND e.ex_date > b.as_of AND e.ex_date <= ?2), 1) END * n.price * n.fx_to_inr - b.quantity * b.price * b.fx_to_inr) * COALESCE(o.share, 1)) AS move
         FROM b JOIN instruments i ON i.id = b.instrument_id
         JOIN holdings_daily n ON n.as_of = ?2 AND n.account_id = b.account_id AND n.instrument_id = b.instrument_id
         LEFT JOIN added a ON a.account_id = b.account_id AND a.instrument_id = b.instrument_id
         LEFT JOIN account_owners o ON o.account_id = b.account_id AND o.person_id = ?1
         WHERE ?1 IS NULL OR o.person_id IS NOT NULL
         GROUP BY b.instrument_id`,
      )
      .bind(personId, to, from),
    // Two nights as they were read, not as worked out again since.
    db
      .prepare(
        `SELECT ${seenNightSql("?1", "?2", "value_inr_paise")} AS now, ${seenNightSql("?1", "?3", "value_inr_paise")} AS before, ${seenNightSql("?1", "?3", "as_of")} AS beforeDate,
                COALESCE((SELECT SUM(value_minor) FROM reported_values WHERE status = 'active' AND first_seen > ${seenNightSql("?1", "?3", "as_of")} AND first_seen <= ?2 AND (?4 IS NULL OR person_id = ?4)), 0)
                -- A deposit older than the period, entered during it.
                + COALESCE((SELECT SUM(principal_minor) FROM deposits WHERE kind = 'FD' AND status = 'active' AND start_date <= ?3 AND (?4 IS NULL OR person_id = ?4)
                            AND created_at > ${seenNightSql("?1", "?3", "read_at")} AND created_at <= ${seenNightSql("?1", "?2", "read_at")}), 0) AS added`,
      )
      .bind(scope, to, from, personId),
    arrivedStatement(db, from, to, personId),
    // Where invested money sits besides the bank: holdings, a broker's wallet (no bank rows of its own), a deposit opened since.
    db
      .prepare(
        `SELECT COALESCE((SELECT SUM(CASE WHEN h.as_of = ?2 THEN h.value_inr_paise ELSE -h.value_inr_paise END * COALESCE(o.share, 1))
                          FROM holdings_daily h LEFT JOIN account_owners o ON o.account_id = h.account_id AND o.person_id = ?1
                          WHERE h.as_of IN (?2, (SELECT MAX(as_of) FROM holdings_daily WHERE as_of <= ?3)) AND (?1 IS NULL OR o.person_id IS NOT NULL)), 0)
              + COALESCE((SELECT SUM(CASE WHEN b.as_of = ?2 THEN b.value_inr_paise ELSE -b.value_inr_paise END * COALESCE(o.share, 1))
                          FROM balances_daily b JOIN accounts a ON a.id = b.account_id AND a.kind <> 'bank' LEFT JOIN account_owners o ON o.account_id = b.account_id AND o.person_id = ?1
                          WHERE b.as_of IN (?2, (SELECT MAX(as_of) FROM balances_daily WHERE as_of <= ?3)) AND (?1 IS NULL OR o.person_id IS NOT NULL)
                            AND NOT EXISTS (SELECT 1 FROM bank_txns t WHERE t.account_id = b.account_id)), 0)
              + COALESCE((SELECT SUM(principal_minor) FROM deposits WHERE kind = 'FD' AND status = 'active' AND start_date > ?3 AND start_date <= ?2 AND (?1 IS NULL OR person_id = ?1)), 0) AS change`,
      )
      .bind(personId, to, from),
    db
      .prepare(
        `SELECT (SELECT close FROM series_daily WHERE series = 'nse:Nifty 50' AND as_of <= ?1 ORDER BY as_of DESC LIMIT 1) AS now,
                (SELECT close FROM series_daily WHERE series = 'nse:Nifty 50' AND as_of <= ?2 ORDER BY as_of DESC LIMIT 1) AS before`,
      )
      .bind(to, from),
  ];
}
const PERIOD_STATEMENTS = 5;

const rowsOf = <T>(r: D1Result<unknown> | undefined) => (r?.results ?? []) as T[];

function periodFacts(from: string, to: string, [before, worth, flows, held, nifty]: readonly (D1Result<unknown> | undefined)[]): PeriodFacts {
  const w = rowsOf<{ now: number | null; before: number | null; beforeDate: string | null; added: number | null }>(worth)[0];
  const fl = rowsOf<Record<"earned" | "spent" | "dividends" | "invested" | "loans" | "own", number | null>>(flows)[0];
  const nf = rowsOf<{ now: number | null; before: number | null }>(nifty)[0];
  const moved = rowsOf<{ name: string; beforePaise: number; move: number }>(before);
  const marketMove = moved.reduce((s, m) => s + (m.move ?? 0), 0);
  // With no night to compare with, there is nothing to explain.
  const known = w?.before != null;
  return {
    from: w?.beforeDate ?? from,
    to,
    netWorth: w?.now == null ? null : rupees(w.now),
    netWorthBefore: w?.before == null ? null : rupees(w.before),
    earned: rupees(fl?.earned),
    spent: rupees(fl?.spent),
    added: rupees(w?.added),
    marketMove,
    // What came or went, at tonight's price, beside the money that came or went for it.
    settling: known ? rupees(rowsOf<{ change: number | null }>(held)[0]?.change) - marketMove + rupees(fl?.invested) : 0,
    loans: rupees(fl?.loans),
    own: rupees(fl?.own),
    heldBefore: moved.reduce((s, m) => s + rupees(m.beforePaise), 0),
    nifty: nf?.now ?? null,
    niftyBefore: nf?.before ?? null,
    moves: moved.filter((m) => m.move).map((m) => ({ name: m.name, move: m.move })),
    dividends: rupees(fl?.dividends),
  };
}

/** The rows advice needs, in one batch (plus the tax position, for the gains harvest and the tax dates): start it beside a page's other reads. */
export async function readAdvice(db: D1Database, today: string, asOf: string, personId: string | null): Promise<AdviceRows> {
  const weekAgo = addDays(asOf, -WEEK_DAYS);
  const [batch, tax] = await Promise.all([
    db.batch([
      db
        .prepare(
          `SELECT h.instrument_id AS instrumentId, COALESCE(i.name, i.symbol) AS name, i.kind, i.asset_class AS assetClass, i.currency,
                  SUM(h.value_inr_paise * COALESCE(o.share, 1)) AS valuePaise, SUM(h.cost_inr_paise * COALESCE(o.share, 1)) AS costPaise
           FROM holdings_daily h JOIN instruments i ON i.id = h.instrument_id
           LEFT JOIN account_owners o ON o.account_id = h.account_id AND o.person_id = ?1
           WHERE h.as_of = ?2 AND (?1 IS NULL OR o.person_id IS NOT NULL)
           GROUP BY h.instrument_id`,
        )
        .bind(personId, asOf),
      db.prepare(
        `SELECT f.instrument_id AS instrumentId, f.plan, ff.category, ff.expense_ratio AS expenseRatio, f.return_1y AS return1y,
                COALESCE(ff.benchmark_tri_1y, f.benchmark_1y) AS index1y, COALESCE(ff.benchmark_name, f.benchmark) AS indexName,
                f.rolling_3y_beat_share AS beatShare, f.rolling_windows AS windows
         FROM fund_stats f LEFT JOIN fund_facts ff ON ff.instrument_id = f.instrument_id
         WHERE f.as_of = (SELECT MAX(as_of) FROM fund_stats WHERE instrument_id = f.instrument_id)
           AND f.instrument_id IN (SELECT instrument_id FROM lots WHERE quantity_open > 0)`,
      ),
      ...periodStatements(db, weekAgo, asOf, personId),
      db.prepare(
        `SELECT metric, value, as_of AS asOf FROM market_daily m
         WHERE metric IN ('bank_savings', 'bank_fd_low') AND as_of = (SELECT MAX(as_of) FROM market_daily WHERE metric = m.metric)`,
      ),
      db.prepare("SELECT card_id AS id, state, until FROM card_states"),
      db.prepare("SELECT value FROM settings WHERE key = 'target_mix'"),
      fxStatement(db),
      ...periodStatements(db, addDays(asOf, -1), asOf, personId),
    ]),
    taxPosition(db, today),
  ]);
  return { batch, tax };
}

const coveringPolicies = (assets: AssetsView, personId: string | null) => assets.policies.filter((p) => personId === null || (p.insured ?? "").split(",").includes(personId));

/** The newest rate into rupees of every currency there is one for: from currency to currency along the key, so a row or two each. */
export const fxStatement = (db: D1Database) =>
  db.prepare(
    `WITH RECURSIVE b(base) AS (SELECT MIN(base) FROM fx_daily UNION ALL SELECT (SELECT MIN(base) FROM fx_daily WHERE base > b.base) FROM b WHERE b.base IS NOT NULL)
     SELECT f.base, f.rate FROM b JOIN fx_daily f ON f.base = b.base AND f.quote = 'INR' AND f.rate_date = (SELECT MAX(rate_date) FROM fx_daily WHERE base = b.base AND quote = 'INR')`,
  );

/** A usual month's living costs in rupees: the middle one of the last full months; null with too few of them. */
export function monthlyLiving(flows: readonly MonthlyFlow[], today: string): number | null {
  const byMonth = new Map(fullMonths(flows, today.slice(0, 7), USUAL_MONTHS).map((month) => [month, 0]));
  for (const f of flows) {
    const sum = byMonth.get(f.month);
    if (sum !== undefined && f.flow === "spent" && !NOT_LIVING_COSTS.test(f.category)) byMonth.set(f.month, sum + rupees(f.totalMinor));
  }
  return byMonth.size >= LIVING_MIN_MONTHS ? middle([...byMonth.values()]) : null;
}

/** Rupees in the bank, a month's living costs (null with too few months of rows) and the bills due soon. */
export function cashPosition(
  { today, personId, accounts, assets, flows }: Pick<AdviceContext, "today" | "personId" | "accounts" | "assets" | "flows">,
  fx: readonly { base: string; rate: number }[],
): Pick<AdviceFacts, "savings" | "monthlySpend" | "duesSoon"> {
  const savings = accounts.filter((a) => a.kind === "bank" && a.currency === "INR").reduce((s, a) => s + rupees(a.balanceInrPaise) * share(a.owners, personId), 0);
  const monthlySpend = monthlyLiving(flows, today);
  const rates = new Map(fx.map((r) => [r.base, r.rate]));
  const due = (date: string | null) => date !== null && daysBetween(today, date) <= DUES_DAYS;
  const duesSoon =
    coveringPolicies(assets, personId)
      .filter((p) => p.premiumMinor && due(p.renewalDate) && daysBetween(today, p.renewalDate as string) >= -POLICY_GRACE_DAYS)
      .reduce((s, p) => s + rupees(p.premiumMinor), 0) +
    assets.ious
      .filter((i) => (personId === null || i.personId === personId) && i.direction === "borrowed" && i.status === "open" && due(i.dueDate))
      // ⚠ A currency with no stored rate counts at par rather than not at all.
      .reduce((s, i) => s + rupees(i.outstandingMinor) * (i.currency === "INR" ? 1 : (rates.get(i.currency) ?? 1)), 0);
  return { savings, monthlySpend, duesSoon };
}

export function buildAdvice({ batch, tax }: AdviceRows, c: AdviceContext): Advice {
  const { today, asOf, personId, keepMonths, maxShare } = c;
  const weekAgo = addDays(asOf, -WEEK_DAYS);
  const [held, funds] = batch;
  const rest = 2 + PERIOD_STATEMENTS;
  const weekRows = batch.slice(2, rest);
  const [rates, states, target, fxRows] = batch.slice(rest, rest + 4);
  const nightRows = batch.slice(rest + 4);

  const fundOf = new Map(rowsOf<FundFact & { instrumentId: number }>(funds).map((f) => [f.instrumentId, f]));
  const holdings: HoldingFact[] = rowsOf<Omit<HoldingFact, "value" | "cost" | "fund"> & { valuePaise: number; costPaise: number }>(held).map((h) => ({
    instrumentId: h.instrumentId,
    name: h.name,
    kind: h.kind,
    assetClass: h.assetClass,
    currency: h.currency,
    value: rupees(h.valuePaise),
    cost: rupees(h.costPaise),
    fund: fundOf.get(h.instrumentId) ?? null,
  }));

  const fx = rowsOf<{ base: string; rate: number }>(fxRows);
  const { savings, monthlySpend, duesSoon } = cashPosition(c, fx);
  // In one person's view, the policies that cover them.
  const policies = coveringPolicies(c.assets, personId);

  const classValue = (k: string) => rupees(c.snapshot.byAssetClass.find((r) => r.key === k)?.valueInrPaise);

  const rate = (metric: string) => rowsOf<{ metric: string; value: number | null; asOf: string }>(rates).find((r) => r.metric === metric);
  const savingsRate = rate("bank_savings");
  const depositRate = rate("bank_fd_low");

  const people = c.people.map((p) => {
    const t = tax?.people.find((x) => x.id === p.id);
    return { id: p.id, name: p.displayName, eligible: t?.eligible ?? false, harvestable: t?.harvestable ?? 0 };
  });

  const hidden = new Set(
    rowsOf<{ id: string; state: string; until: string | null }>(states)
      .filter((s) => s.state !== "snoozed" || (s.until !== null && s.until > today))
      .map((s) => s.id),
  );
  const targetRow = rowsOf<{ value: string }>(target)[0];

  return {
    facts: {
      today,
      asOf,
      personId,
      people: personId ? people.filter((p) => p.id === personId) : people,
      savings,
      monthlySpend,
      duesSoon,
      keepMonths,
      maxShare,
      savingsRate: savingsRate?.value == null ? null : savingsRate.value / 100,
      depositRate: depositRate?.value == null ? null : depositRate.value / 100,
      ratesAsOf: depositRate?.asOf ?? null,
      // Money reachable within days: bank and cash, FDs and RDs (breakable), debt funds. PPF, EPF and NPS sit in
      // their own retirement class, so nothing needs taking out.
      liquid: classValue("cash") + classValue("deposits") + classValue("debt"),
      holdings,
      policies: policies.map((p) => ({ kind: p.kind })),
      target: targetRow ? parseMix(JSON.parse(targetRow.value)) : null,
    },
    night: periodFacts(addDays(asOf, -1), asOf, nightRows),
    week: periodFacts(weekAgo, asOf, weekRows),
    hidden,
  };
}

/** Suggestions outside a page (the nightly run), for the whole family or one person, from the same reads Home makes. */
export async function familyAdvice(db: D1Database, today: string, asOf: string, personId: string | null = null): Promise<{ advice: Advice; assets: AssetsView; people: { id: string; displayName: string }[]; flows: MonthlyFlow[]; tax: AdviceRows["tax"]; prefs: Prefs }> {
  const [people, snapshot, assets, flows, accounts, rows, prefs] = await Promise.all([
    listPeople(db, "names"),
    netWorthSnapshot(db, asOf, "names", personId ?? undefined),
    assetsView(db),
    flowsByMonth(db, today, USUAL_MONTHS + 1, personId ?? undefined),
    accountsWithBalances(db, asOf),
    readAdvice(db, today, asOf, personId),
    readPrefs(db),
  ]);
  return { advice: buildAdvice(rows, { today, asOf, personId, people, accounts, assets, snapshot, flows, keepMonths: prefs.limits.idle, maxShare: prefs.limits.share / 100 }), assets, people, flows, tax: rows.tax, prefs };
}

/** Wealth's holdings as advice facts: one per instrument across accounts, with its fund scorecard. */
export function holdingFacts(holdings: readonly HoldingRow[], funds: readonly FundCard[]): HoldingFact[] {
  const fundOf = new Map(
    funds.map((f) => [
      f.instrumentId,
      { plan: f.plan, category: f.category, expenseRatio: f.expenseRatio, return1y: f.return1y, index1y: f.benchmarkTri1y ?? f.benchmark1y, indexName: f.benchmarkTriName ?? f.benchmark, beatShare: f.rolling3yBeatShare, windows: f.rollingWindows },
    ]),
  );
  const byId = new Map<number, HoldingFact>();
  for (const h of holdings) {
    const known = byId.get(h.instrumentId);
    if (known) {
      known.value += rupees(h.valueInrPaise);
      known.cost = (known.cost ?? 0) + rupees(h.costInrPaise);
    } else byId.set(h.instrumentId, { instrumentId: h.instrumentId, name: h.name ?? h.symbol, kind: h.kind, assetClass: h.assetClass, currency: h.listedIn, value: rupees(h.valueInrPaise), cost: rupees(h.costInrPaise), fund: fundOf.get(h.instrumentId) ?? null });
  }
  return [...byId.values()];
}

/** The family's target mix, or null when none is set. */
export async function targetMix(db: D1Database): Promise<Mix | null> {
  const value = await db.prepare("SELECT value FROM settings WHERE key = 'target_mix'").first<string>("value");
  return value ? parseMix(JSON.parse(value)) : null;
}

// ── writes ──────────────────────────────────────────────────────────────────────────────────────────────

export type CardAction = "done" | "snooze" | "dismiss";

/** Records what was done with a card. Returns false for an unknown action. */
export async function saveCardState(db: D1Database, cardId: string, action: string, today: string): Promise<boolean> {
  const state = action === "done" ? "done" : action === "snooze" ? "snoozed" : action === "dismiss" ? "dismissed" : null;
  if (!state || !/^[a-z]+:[A-Za-z0-9:_-]{1,80}$/.test(cardId)) return false;
  await db
    .prepare("INSERT INTO card_states (card_id, state, until, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (card_id) DO UPDATE SET state = excluded.state, until = excluded.until, updated_at = excluded.updated_at")
    .bind(cardId, state, state === "snoozed" ? addDays(today, SNOOZE_DAYS) : null, nowIso())
    .run();
  return true;
}

/** Undoes a card action, so the card shows again. */
export async function clearCardState(db: D1Database, cardId: string): Promise<void> {
  await db.prepare("DELETE FROM card_states WHERE card_id = ?").bind(cardId).run();
}

const mixInput = z.object(Object.fromEntries(Object.keys(SLEEVES).map((s) => [s, z.coerce.number().min(0).max(100)])) as Record<keyof Mix, z.ZodCoercedNumber>);

/** A target mix from stored JSON or a form, as fractions summing to 1; null when invalid or not summing to 100%. */
export function parseMix(input: unknown): Mix | null {
  const r = mixInput.safeParse(input);
  if (!r.success) return null;
  const v = r.data as Mix;
  const sum = v.india + v.us + v.gold + v.debt;
  // Stored as fractions (sum 1) or typed as percentages (sum 100).
  if (Math.abs(sum - 1) < 1e-6) return v;
  if (Math.abs(sum - 100) < 1e-6) return { india: v.india / 100, us: v.us / 100, gold: v.gold / 100, debt: v.debt / 100 };
  return null;
}

/** Saves or clears (all zero) the family's target mix. Returns false when the parts don't add up to 100%. */
export async function saveTargetMix(db: D1Database, form: Record<string, unknown>): Promise<boolean> {
  const values = Object.keys(SLEEVES).map((s) => Number(form[s] ?? 0));
  if (values.every((v) => v === 0)) {
    await db.prepare("DELETE FROM settings WHERE key = 'target_mix'").run();
    return true;
  }
  const mix = parseMix(form);
  if (!mix) return false;
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('target_mix', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(JSON.stringify(mix), nowIso())
    .run();
  return true;
}
