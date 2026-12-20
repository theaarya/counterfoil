import type { FetchLike } from "@modelcontextprotocol/client";
import { z } from "zod";
import { nowIso } from "../lib/dates";
import type { StepOutcome } from "../collector/steps";
import { ensurePeople } from "../db/ingest";
import { IndmoneyClient } from "../indmoney/client";
import { syncIndmoneyMarket } from "../indmoney/market";
import { syncIndmoney } from "../indmoney/sync";
import { connectSource, NeedsConnect, SOURCES, type SourceClient, type SourceId } from "./connection";

// The collector's INDmoney pulls, one Workflow step each. Every source error becomes a
// failing outcome for data health; only a missing connection reads as skipped.

// The source is the owner's own login, so its accounts default to Me. Owners are set only when an account
// first appears (ownersIfNew), so a later correction in account_owners stands.
const SOURCE_OWNER = { id: "me", displayName: "Me" };
const SOURCE_OWNER_ID = SOURCE_OWNER.id;

/** Error text for data health and the MCP: shape errors name only field paths, never values. */
export function safeErrorText(error: unknown): string {
  if (error instanceof z.ZodError) return `unexpected response shape at ${error.issues.slice(0, 3).map((i) => i.path.join(".") || "(root)").join(", ")}`;
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function failed(source: SourceId, error: unknown): StepOutcome[] {
  const label = SOURCES[source].label;
  if (error instanceof NeedsConnect && !error.expired) return [{ source, ok: true, rows: 0, skipped: true, detail: `not connected: connect ${label} under Data` }];
  if (error instanceof NeedsConnect) return [{ source, ok: false, rows: 0, detail: `access expired: reconnect ${label} under Data` }];
  return [{ source, ok: false, rows: 0, detail: safeErrorText(error) }];
}

const TOOL_NAME = /^[\w.-]{1,64}$/;
/** Settings key of a connector's tools: each name with the day it first appeared ("" for those there from the start). */
export const toolsKey = (source: SourceId) => `tools_${source}`;

/** Remembers what each connector offers, so a new tool (say, INDmoney's US orders) is noticed. Never fails a pull. */
export async function recordTools(db: D1Database, source: SourceId, mcp: SourceClient, asOf: string): Promise<void> {
  try {
    const names = (await mcp.toolNames()).filter((n) => TOOL_NAME.test(n)).sort();
    if (names.length === 0) return;
    const before = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(toolsKey(source)).first<string>("value");
    const known = before === null ? null : (JSON.parse(before) as Record<string, string>);
    const value = JSON.stringify(Object.fromEntries(names.map((n) => [n, known ? (known[n] ?? asOf) : ""])));
    if (value === before) return;
    await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(toolsKey(source), value, nowIso()).run();
  } catch (error) {
    console.warn(JSON.stringify({ event: "tools_not_read", source, error: safeErrorText(error) }));
  }
}

async function withSource(db: D1Database, source: SourceId, fetchFn: FetchLike | undefined, run: (mcp: SourceClient) => Promise<StepOutcome[]>): Promise<StepOutcome[]> {
  let mcp: SourceClient;
  try {
    // Owner rows are foreign keys of everything a pull writes; prod may not have them yet.
    await ensurePeople(db, [SOURCE_OWNER]);
    mcp = await connectSource(db, source, fetchFn);
  } catch (error) {
    return failed(source, error);
  }
  try {
    return await run(mcp);
  } catch (error) {
    return failed(source, error);
  } finally {
    await mcp.close().catch(() => undefined);
  }
}

export function pullIndmoney(db: D1Database, asOf: string, fetchFn?: FetchLike): Promise<StepOutcome[]> {
  return withSource(db, "indmoney", fetchFn, async (mcp) => {
    const outcome = await syncIndmoney(db, new IndmoneyClient(mcp), { asOf, personId: SOURCE_OWNER_ID });
    await recordTools(db, "indmoney", mcp, asOf);
    return [outcome];
  });
}

/** Fund facts and analyst views for what the family holds; its own step, so a market-data failure never blocks holdings. */
export async function pullIndmoneyMarket(db: D1Database, asOf: string, fetchFn?: FetchLike): Promise<StepOutcome[]> {
  const outcomes = await withSource(db, "indmoney", fetchFn, async (mcp) => [await syncIndmoneyMarket(db, new IndmoneyClient(mcp), asOf)]);
  return outcomes.map((o) => ({ ...o, source: "indmoney_market" }));
}
