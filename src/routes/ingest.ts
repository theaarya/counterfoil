import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { timingSafeEqual } from "hono/utils/buffer";
import { z } from "zod";
import { majorToMinor } from "../lib/money";

// Push endpoints. /ingest/invoice takes invoices from any script that holds INGEST_TOKEN;
// /ingest/statement is the dashboard upload, a stub: unlocking and parsing a file may not fit the Free plan's CPU.

export const ingest = new Hono<{ Bindings: Env }>();

ingest.use("/invoice", async (c, next) => {
  if (!c.env.INGEST_TOKEN) return c.json({ error: "INGEST_TOKEN is not set" }, 503);
  await next();
});
ingest.use("/invoice", bearerAuth<{ Bindings: Env }>({ verifyToken: (token, c) => timingSafeEqual(token, c.env.INGEST_TOKEN ?? "") }));

const invoiceBody = z.object({
  invoice_no: z.string().trim().min(1).max(40),
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  person: z.string().min(1).max(40).default("me"),
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(z.object({ description: z.string().max(200), amount: z.number().nonnegative() })).min(1).max(50),
  total: z.number().positive(),
});

ingest.post("/invoice", async (c) => {
  const parsed = invoiceBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid invoice", issues: parsed.error.issues.map((i) => i.path.join(".")) }, 400);
  const inv = parsed.data;
  const linesTotal = inv.lines.reduce((sum, line) => sum + majorToMinor(line.amount), 0);
  if (linesTotal !== majorToMinor(inv.total)) return c.json({ error: "lines do not add up to total" }, 400);
  const result = await c.env.DB.prepare(
    `INSERT INTO invoices (invoice_no, invoice_date, person_id, lines_json, amount_minor, currency) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (invoice_no) DO NOTHING`,
  )
    .bind(inv.invoice_no, inv.invoice_date, inv.person, JSON.stringify(inv.lines), majorToMinor(inv.total), inv.currency)
    .run();
  // ⚠ Matching the bank credit (INR, date, rate) is not built yet.
  return c.json({ stored: (result.meta.changes ?? 0) > 0, invoice_no: inv.invoice_no }, (result.meta.changes ?? 0) > 0 ? 201 : 200);
});

// Accepted kinds for the future upload path: unlocked or encrypted SBI xlsx and DCB PDF.
export const STATEMENT_KINDS = ["sbi_xlsx", "dcb_pdf"] as const;

ingest.post("/statement", (c) =>
  c.json(
    {
      error: "not_implemented",
      detail: "Statement upload is not built yet. Import files with npm run import.",
    },
    501,
  ),
);
