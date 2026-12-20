import { z } from "zod";
import { maskAccountNumber } from "../importers/types";
import { calendarDate, FormError, pastDate } from "../lib/inputs";
import { majorToMinor } from "../lib/money";

// Quick-add: cash, gold items, deposits (FD/RD), loans/IOUs and claims, from dashboard forms or MCP tools.
// Amounts come in as major units (rupees, dollars) and are stored as minor units.
// Writes go to our own D1 only; nothing here touches a bank or broker.

const currency = z.string().regex(/^[A-Z]{3}$/).default("INR");
const personId = z.string().min(1).max(40);
const label = z.string().trim().min(1).max(120);
const amount = z.number().positive().max(1e11);
const notes = z.string().trim().max(500).optional();

export const cashInput = z.object({ personId, label, amount, currency, notes });

export const goldItemInput = z.object({
  personId,
  label,
  weightG: z.number().positive().max(100_000),
  /** Karat (22) or fineness (0.916). */
  purity: z.number().positive().max(24),
  goldValue: amount.optional(),
  making: z.number().nonnegative().optional(),
  gst: z.number().nonnegative().optional(),
  acquiredOn: pastDate.optional(),
  notes,
});

export const depositInput = z
  .object({
    personId,
    kind: z.enum(["FD", "RD"]),
    institution: label,
    /** Any form; only the last 4 digits are kept. */
    accountNumber: z.string().max(40).optional(),
    principal: amount.optional(),
    monthlyInstallment: amount.optional(),
    ratePct: z.number().nonnegative().max(30),
    compounding: z.enum(["monthly", "quarterly", "half_yearly", "yearly", "simple"]),
    startDate: calendarDate,
    maturityDate: calendarDate,
    notes,
  })
  .refine((d) => d.kind !== "FD" || d.principal !== undefined, { message: "An FD needs the amount put in (principal)" })
  .refine((d) => d.kind !== "RD" || d.monthlyInstallment !== undefined, { message: "An RD needs the amount paid each month (instalment)" })
  .refine((d) => d.maturityDate > d.startDate, { message: "The maturity date must come after the start date" });

export const iouInput = z.object({
  personId,
  counterparty: label,
  direction: z.enum(["lent", "borrowed"]),
  principal: amount,
  currency,
  ratePct: z.number().nonnegative().max(60).optional(),
  startDate: pastDate,
  dueDate: calendarDate.optional(),
  notes,
});

export const claimInput = z.object({ personId, label, expectedAmount: amount, currency, notes });

/** 22 → 0.916, 24 → 0.999, 0.75 → 0.75. Karat values above 1 are converted; fineness passes through. */
export function purityToFineness(purity: number): number {
  if (purity <= 1) return purity;
  if (purity >= 24) return 0.999;
  return Math.floor((purity / 24) * 1000) / 1000;
}

type Row = Record<string, string | number | null>;

const minorOrNull = (value: number | undefined) => (value === undefined ? null : majorToMinor(value));
/** A number as typed, kept masked; left out (so a correction keeps the one before) when none is typed. */
const masked = (number: string | undefined): Row => (number && /\d/.test(number) ? { masked_number: maskAccountNumber(number) } : {});

async function insertRow(db: D1Database, table: string, row: Row): Promise<number> {
  const columns = Object.keys(row);
  const made = await db
    .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) RETURNING id`)
    .bind(...Object.values(row))
    .first<{ id: number }>();
  if (!made) throw new Error("insert returned no id");
  return made.id;
}

function cashRow(input: unknown): Row {
  const c = cashInput.parse(input);
  return { person_id: c.personId, kind: "cash", label: c.label, currency: c.currency, amount_minor: majorToMinor(c.amount), notes: c.notes ?? null };
}

function goldRow(input: unknown): Row {
  const g = goldItemInput.parse(input);
  const total = [g.goldValue, g.making, g.gst].every((v) => v !== undefined) ? majorToMinor((g.goldValue ?? 0) + (g.making ?? 0) + (g.gst ?? 0)) : null;
  return {
    person_id: g.personId,
    kind: "gold_item",
    label: g.label,
    weight_g: g.weightG,
    purity: purityToFineness(g.purity),
    gold_value_minor: minorOrNull(g.goldValue),
    making_minor: minorOrNull(g.making),
    gst_minor: minorOrNull(g.gst),
    cost_minor: total,
    acquired_on: g.acquiredOn ?? null,
    notes: g.notes ?? null,
  };
}

function claimRow(input: unknown): Row {
  const c = claimInput.parse(input);
  return { person_id: c.personId, kind: "claim", label: c.label, currency: c.currency, amount_minor: majorToMinor(c.expectedAmount), notes: c.notes ?? null };
}

function depositRow(input: unknown): Row {
  const d = depositInput.parse(input);
  return {
    person_id: d.personId,
    kind: d.kind,
    institution: d.institution,
    ...masked(d.accountNumber),
    principal_minor: minorOrNull(d.principal),
    installment_minor: minorOrNull(d.monthlyInstallment),
    rate_pct: d.ratePct,
    compounding: d.compounding,
    start_date: d.startDate,
    maturity_date: d.maturityDate,
    notes: d.notes ?? null,
  };
}

function iouRow(input: unknown): Row {
  const l = iouInput.parse(input);
  return {
    person_id: l.personId,
    counterparty: l.counterparty,
    direction: l.direction,
    principal_minor: majorToMinor(l.principal),
    currency: l.currency,
    rate_pct: l.ratePct ?? null,
    start_date: l.startDate,
    due_date: l.dueDate ?? null,
    notes: l.notes ?? null,
  };
}

export const addCash = (db: D1Database, input: z.input<typeof cashInput>) => insertRow(db, "manual_assets", cashRow(input));
export const addGoldItem = (db: D1Database, input: z.input<typeof goldItemInput>) => insertRow(db, "manual_assets", goldRow(input));
export const addClaim = (db: D1Database, input: z.input<typeof claimInput>) => insertRow(db, "manual_assets", claimRow(input));
export const addDeposit = (db: D1Database, input: z.input<typeof depositInput>) => insertRow(db, "deposits", depositRow(input));
export const addIou = (db: D1Database, input: z.input<typeof iouInput>) => insertRow(db, "ious", iouRow(input));

export interface FixedHoldingSpec {
  personId: string;
  accountId: string;
  label: string;
  instrument: {
    symbol: string;
    name: string;
    kind: "crypto" | "stock" | "etf" | "commodity";
    assetClass: "equity" | "gold" | "crypto" | "other";
    currency: string;
    coingeckoId?: string;
    ticker?: string;
  };
  quantity: number;
  costMinor: number;
  currency: string;
  /** Null when the source gives no buy date (INDmoney's US shares). */
  acquiredOn: string | null;
}

/** Adds a fixed holding (e.g. BTC from an exchange export) once; returns false if it is already there. */
export async function ensureFixedHolding(db: D1Database, spec: FixedHoldingSpec): Promise<boolean> {
  const { instrument: inst } = spec;
  await db
    .prepare(
      `INSERT OR IGNORE INTO instruments (symbol, name, kind, asset_class, currency, coingecko_id, ticker, tax_class)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'other')`,
    )
    .bind(inst.symbol, inst.name, inst.kind, inst.assetClass, inst.currency, inst.coingeckoId ?? null, inst.ticker ?? null)
    .run();
  const instrumentId = await db
    .prepare("SELECT id FROM instruments WHERE kind = ? AND symbol = ? AND isin IS NULL")
    .bind(inst.kind, inst.symbol)
    .first<number>("id");
  if (instrumentId === null) throw new Error(`instrument ${inst.symbol} missing after insert`);
  // The partial unique index (one active fixed holding per account and instrument) makes this race-free.
  const result = await db
    .prepare(
      `INSERT INTO manual_assets (person_id, kind, label, currency, account_id, instrument_id, quantity, cost_minor, acquired_on)
       VALUES (?, 'fixed_holding', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, instrument_id) WHERE kind = 'fixed_holding' AND status = 'active' DO NOTHING`,
    )
    .bind(spec.personId, spec.label, spec.currency, spec.accountId, instrumentId, spec.quantity, spec.costMinor, spec.acquiredOn)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export const policyInput = z.object({
  insurer: label,
  kind: z.enum(["life", "health", "term", "vehicle", "home", "other"]),
  planName: z.string().trim().max(120).optional(),
  /** Any form; only the last 4 digits are kept. */
  policyNumber: z.string().max(40).optional(),
  cover: amount.optional(),
  premium: amount.optional(),
  premiumFrequency: z.enum(["monthly", "quarterly", "half_yearly", "yearly", "single"]).optional(),
  renewalDate: calendarDate.optional(),
  insured: z.array(personId).min(1),
  notes,
});

function policyRow(input: unknown): { row: Row; insured: string[] } {
  const p = policyInput.parse(input);
  return {
    row: {
      insurer: p.insurer,
      kind: p.kind,
      plan_name: p.planName ?? null,
      ...masked(p.policyNumber),
      cover_minor: minorOrNull(p.cover),
      premium_minor: minorOrNull(p.premium),
      premium_frequency: p.premiumFrequency ?? null,
      renewal_date: p.renewalDate ?? null,
      notes: p.notes ?? null,
    },
    insured: [...new Set(p.insured)],
  };
}

export async function addPolicy(db: D1Database, input: z.input<typeof policyInput>): Promise<number> {
  const { row, insured } = policyRow(input);
  const columns = Object.keys(row);
  // Policy and insured people in one transaction; inside it, MAX(id) is the row just inserted.
  const [policy] = await db.batch<{ id: number }>([
    db.prepare(`INSERT INTO policies (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) RETURNING id`).bind(...Object.values(row)),
    ...insured.map((person) => db.prepare("INSERT INTO policy_insured (policy_id, person_id) VALUES ((SELECT MAX(id) FROM policies), ?)").bind(person)),
  ]);
  const id = policy?.results[0]?.id;
  if (id === undefined) throw new Error("policy insert returned no id");
  return id;
}

// ── Correcting and taking off what was typed here ───────────────

/** Typed entries by kind: the table, which of its rows were typed here and still count, and what taking one off sets.
 * What a linked source reports is corrected there, or the next pull would put it back. */
const TYPED = {
  cash: { table: "manual_assets", mine: "kind = 'cash' AND status = 'active'", off: "closed", row: cashRow },
  gold_item: { table: "manual_assets", mine: "kind = 'gold_item' AND status = 'active'", off: "closed", row: goldRow },
  claim: { table: "manual_assets", mine: "kind = 'claim' AND status = 'active'", off: "closed", row: claimRow },
  deposit: { table: "deposits", mine: "source = 'manual' AND status <> 'closed'", off: "closed", row: depositRow },
  loan: { table: "ious", mine: "status = 'open'", off: "settled", row: iouRow },
  policy: { table: "policies", mine: "source = 'manual' AND status = 'active'", off: "closed", row: (input: unknown) => policyRow(input).row },
} as const;
export type TypedKind = keyof typeof TYPED;
export const isTypedKind = (kind: string): kind is TypedKind => Object.hasOwn(TYPED, kind);

/** Left as they were when a correction doesn't carry them: the forms don't show them. */
const KEPT_IF_BLANK = new Set(["notes", "rate_pct"]);
const GONE = "That entry was already taken off, or comes from a linked source: change it there";
const typedId = z.coerce.number().int().positive();
/** A part paid back on a loan, beside its other fields. */
const paidBackInput = z.object({ paidBack: amount.optional(), paidOn: pastDate.optional() });

/** Saves a typed entry's corrected fields, and for a loan what has been paid back (all of it: settled). */
export async function correctTyped(db: D1Database, kind: TypedKind, input: Record<string, unknown>, today: string): Promise<void> {
  const { table, mine, row } = TYPED[kind];
  const id = typedId.parse(input.id);
  const fields = Object.fromEntries(Object.entries(row(input)).filter(([column, value]) => value !== null || !KEPT_IF_BLANK.has(column)));
  const columns = Object.keys(fields);
  const statements = [db.prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND ${mine}`).bind(...Object.values(fields), id)];
  if (kind === "policy") {
    const typed = `SELECT id FROM policies WHERE id = ?1 AND ${mine}`;
    statements.push(
      db.prepare(`DELETE FROM policy_insured WHERE policy_id IN (${typed})`).bind(id),
      ...policyRow(input).insured.map((person) => db.prepare(`INSERT INTO policy_insured (policy_id, person_id) SELECT id, ?2 FROM (${typed})`).bind(id, person)),
    );
  }
  if (kind === "loan") {
    const { paidBack, paidOn } = paidBackInput.parse(input);
    if (paidBack !== undefined) {
      statements.push(
        db.prepare(`INSERT INTO iou_payments (iou_id, paid_on, amount_minor) SELECT id, ?2, ?3 FROM ious WHERE id = ?1 AND ${mine}`).bind(id, paidOn ?? today, majorToMinor(paidBack)),
        db
          .prepare(`UPDATE ious SET status = 'settled' WHERE id = ?1 AND ${mine} AND principal_minor <= (SELECT COALESCE(SUM(amount_minor), 0) FROM iou_payments WHERE iou_id = ?1)`)
          .bind(id),
      );
    }
  }
  const [saved] = await db.batch(statements);
  if (!saved?.meta.changes) throw new FormError(GONE);
}

/** Takes a typed entry off net worth and every list. Kept in the database, marked off. */
export async function takeOffTyped(db: D1Database, kind: TypedKind, rawId: unknown): Promise<void> {
  const { table, mine, off } = TYPED[kind];
  const { meta } = await db.prepare(`UPDATE ${table} SET status = ? WHERE id = ? AND ${mine}`).bind(off, typedId.parse(rawId)).run();
  if (!meta.changes) throw new FormError(GONE);
}
