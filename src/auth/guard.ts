import type { MiddlewareHandler } from "hono";
import { decode, verifyWithJwks } from "hono/jwt";
import { z } from "zod";
import { nowIso } from "../lib/dates";

// Who may reach the dashboard and /mcp.
// access (prod): Cloudflare Access signs the owner in at the edge and sends its signed JWT in
//       Cf-Access-Jwt-Assertion. Every page checks it here (signature against the team's certs, aud, iss, exp,
//       email), so a request that did not come through Access gets 403. /mcp takes OAuth tokens granted at the
//       Access-guarded consent page (src/auth/oauth.ts). Missing vars fail closed.
// local-stub (dev, mine): no auth, honoured only when the request itself is for a loopback host, so a deploy
//       that accidentally carries AUTH_MODE=local-stub still refuses public traffic.

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";
const ACCESS_CERTS_PATH = "/cdn-cgi/access/certs";
// Access signs with RS256 and lists the current and previous key together; it rotates them every few weeks.
const ACCESS_ALGORITHMS = ["RS256"] as const;
const KEYS_MAX_AGE_MS = 3_600_000;
// A token naming a key we don't hold refetches the certs, at most this often, so junk tokens can't hammer them.
const KEYS_REFETCH_GAP_MS = 60_000;
// A Worker that just started holds no keys, and asking Access for them can take half a second of the first page after a
// quiet spell. So the last answer is kept in the database beside it, and trusted for a day at most.
const KEYS_KEPT_AS = "access_certs";
const KEYS_KEPT_MS = 24 * 3_600_000;

export function localStubAllows(env: Env, requestUrl: string): boolean {
  return env.AUTH_MODE === "local-stub" && LOOPBACK_HOSTNAMES.has(new URL(requestUrl).hostname);
}

export type AccessEnv = Env & { ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string; ACCESS_EMAIL: string };

export function accessConfigured(env: Env): env is AccessEnv {
  return env.AUTH_MODE === "access" && !!env.ACCESS_TEAM_DOMAIN && !!env.ACCESS_AUD && !!env.ACCESS_EMAIL;
}

const certsBody = z.object({ keys: z.array(z.looseObject({ kid: z.string(), kty: z.string() })) });
const keptBody = certsBody.extend({ url: z.string() });
// Per isolate; each request fetches for itself rather than waiting on another request's fetch.
type AccessKey = z.infer<typeof certsBody>["keys"][number];
let heldKeys: { url: string; keys: AccessKey[]; fetchedAt: number } | null = null;

/** The keys kept from an earlier fetch, if they are from this team, not a day old and name the one asked for. */
async function keptKeys(db: D1Database, certsUrl: string, kid: unknown, now: number): Promise<AccessKey[] | null> {
  const row = await db.prepare("SELECT value, updated_at AS at FROM settings WHERE key = ?").bind(KEYS_KEPT_AS).first<{ value: string; at: string }>();
  if (!row || !(now - Date.parse(row.at) < KEYS_KEPT_MS)) return null;
  const { url, keys } = keptBody.parse(JSON.parse(row.value));
  return url === certsUrl && keys.some((key) => key.kid === kid) ? keys : null;
}

async function accessKeys(db: D1Database, certsUrl: string, kid: unknown): Promise<AccessKey[]> {
  const now = Date.now();
  if (heldKeys?.url === certsUrl) {
    const age = now - heldKeys.fetchedAt;
    const known = heldKeys.keys.some((key) => key.kid === kid);
    if ((known && age < KEYS_MAX_AGE_MS) || age < KEYS_REFETCH_GAP_MS) return heldKeys.keys;
  }
  const kept = heldKeys === null ? await keptKeys(db, certsUrl, kid, now) : null;
  if (kept) {
    heldKeys = { url: certsUrl, keys: kept, fetchedAt: now };
    return kept;
  }
  const res = await fetch(certsUrl);
  if (!res.ok) throw new Error(`Access certs answered ${res.status}`);
  const { keys } = certsBody.parse(await res.json());
  heldKeys = { url: certsUrl, keys, fetchedAt: now };
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(KEYS_KEPT_AS, JSON.stringify({ url: certsUrl, keys }), nowIso())
    .run();
  return keys;
}

function refuse(reason: string): false {
  console.log(JSON.stringify({ event: "access_refused", reason }));
  return false;
}

/** True when the token is an unexpired Access JWT signed by the team, for this app, for the allowed email. */
export async function accessAllows(env: AccessEnv, token: string | undefined): Promise<boolean> {
  if (!token) return refuse("no_token");
  let kid: unknown;
  try {
    kid = decode(token).header.kid;
  } catch {
    return refuse("malformed");
  }
  const keys = await accessKeys(env.DB, `${env.ACCESS_TEAM_DOMAIN}${ACCESS_CERTS_PATH}`, kid);
  let payload: Record<string, unknown>;
  try {
    payload = await verifyWithJwks(token, { keys, allowedAlgorithms: ACCESS_ALGORITHMS, verification: { iss: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD } });
  } catch (error) {
    // Only the error's name: Hono's messages quote the token.
    return refuse(error instanceof Error ? error.name : "verify_failed");
  }
  // Hono checks exp only when present; an Access token always carries it.
  if (typeof payload.exp !== "number") return refuse("no_exp");
  if (typeof payload.email !== "string" || payload.email.toLowerCase() !== env.ACCESS_EMAIL.toLowerCase()) return refuse("email");
  return true;
}

export const requireAccess: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (localStubAllows(c.env, c.req.url)) return next();
  if (!accessConfigured(c.env)) return c.text("Access is not configured for this environment", 503);
  if (await accessAllows(c.env, c.req.header(ACCESS_JWT_HEADER))) return next();
  return c.text("Forbidden", 403);
};

/** /mcp reached through the app: only the localhost stub. With AUTH_MODE=access the OAuth provider checks the token first. */
export const requireMcpAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (localStubAllows(c.env, c.req.url)) return next();
  return c.json({ error: "unauthorized", detail: "/mcp needs an OAuth token" }, 401);
};

/**
 * MCP clients don't send Origin; browsers do. A page on another site (or a DNS-rebound name)
 * must not reach /mcp, so any request whose Origin differs from its own host is refused.
 * The MCP spec asks servers to validate Origin for this reason.
 */
export const rejectCrossOrigin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "forbidden origin" }, 403);
  return next();
};
