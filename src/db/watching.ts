import { z } from "zod";
import { nowIso } from "../lib/dates";
import { parseSubject } from "./decisions";

// What someone is keeping an eye on without holding it: funds and shares looked up under Before you buy. Only which ones is
// kept; each opens its live record, so nothing here goes stale.

const KEY = "watching";
const list = z.array(z.object({ subject: z.string(), name: z.string() })).catch([]);
export type Watched = z.infer<typeof list>[number];
/** More than this is a market, not a watch list. */
const MOST = 30;

export async function readWatching(db: D1Database): Promise<Watched[]> {
  const value = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(KEY).first<string>("value");
  return value ? list.parse(JSON.parse(value)) : [];
}

/** Adds one, or takes it off. False when the subject isn't one that can be looked up, or the list is full. */
export async function saveWatching(db: D1Database, input: { subject?: unknown; name?: unknown; off?: unknown }): Promise<boolean> {
  const found = parseSubject(typeof input.subject === "string" ? input.subject : undefined);
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  if (!found || (!input.off && name === "")) return false;
  const others = (await readWatching(db)).filter((w) => w.subject !== found.subject);
  if (!input.off && others.length >= MOST) return false;
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(KEY, JSON.stringify(input.off ? others : [...others, { subject: found.subject, name }]), nowIso())
    .run();
  return true;
}
