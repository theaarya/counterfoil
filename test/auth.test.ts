import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placed } from "../src/ai/decide";
import { handleFetch } from "../src/auth/oauth";
import { ACCESS_VARS, accessJwt, stubAccessCerts } from "./helpers/access";
import { createTestDb } from "./helpers/d1";
import { createTestKv } from "./helpers/kv";

// The prod path end to end: requests go through the Worker's fetch (OAuth provider in front of the app).
// Every secret here is a test value.

const ORIGIN = "https://finance.example.com";
const REDIRECT = "https://client.example/callback";
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const FORM = { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN };
const MCP = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
const TOOLS_LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

function prodEnv(extra: Partial<Env> = {}): Env {
  const env = { DB: createTestDb(), OAUTH_KV: createTestKv(), ENVIRONMENT: "prod", ...ACCESS_VARS, ...extra };
  return env as unknown as Env;
}

type Init = { method?: string; headers?: Record<string, string>; body?: BodyInit; cookie?: string; jwt?: string };
function send(env: Env, path: string, init: Init = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.jwt) headers.set("cf-access-jwt-assertion", init.jwt);
  return handleFetch(new Request(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers, body: init.body }), env, ctx);
}

beforeEach(() => stubAccessCerts());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Cloudflare Access check", () => {
  it("lets in a token signed by the team, for this app and the allowed email", async () => {
    const env = prodEnv();
    expect((await send(env, "/wealth", { jwt: await accessJwt() })).status).toBe(200);
    // Email case doesn't matter; Access may send it as typed at sign-in.
    expect((await send(env, "/wealth", { jwt: await accessJwt({ email: ACCESS_VARS.ACCESS_EMAIL.toUpperCase() }) })).status).toBe(200);
  });

  it("refuses a missing, malformed, wrong-audience, wrong-email, wrong-issuer, expired or foreign-signed token", async () => {
    const env = prodEnv();
    const past = Math.floor(Date.now() / 1000) - 60;
    const refused = {
      missing: undefined,
      malformed: "not.a.jwt",
      wrongAud: await accessJwt({ aud: ["another-app-aud"] }),
      wrongEmail: await accessJwt({ email: "someone@example.com" }),
      noEmail: await accessJwt({ email: undefined }),
      wrongIssuer: await accessJwt({ iss: "https://other.cloudflareaccess.com" }),
      expired: await accessJwt({ iat: past - 3600, exp: past }),
      noExpiry: await accessJwt({ exp: undefined }),
      foreignKey: await accessJwt({}, "stranger"),
    };
    for (const [name, jwt] of Object.entries(refused)) expect({ name, status: (await send(env, "/wealth", { jwt })).status }).toEqual({ name, status: 403 });
  });

  it("keeps the team's keys a day at most for a Worker that just started, and still checks every token against them", async () => {
    const env = prodEnv() as Parameters<typeof import("../src/auth/guard").accessAllows>[0];
    const answer = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      asked++;
      return answer(input);
    });
    const justStarted = async () => {
      vi.resetModules();
      return (await import("../src/auth/guard")).accessAllows;
    };
    expect(await (await justStarted())(env, await accessJwt())).toBe(true);
    expect(asked).toBe(1);
    const again = await justStarted();
    expect(await again(env, await accessJwt())).toBe(true);
    expect(await again(env, await accessJwt({}, "stranger"))).toBe(false);
    expect(await again(env, await accessJwt({ email: "someone@example.com" }))).toBe(false);
    expect(asked).toBe(1);
    // Another team's keys, or ones a day old, are asked for anew.
    await env.DB.prepare("UPDATE settings SET updated_at = ? WHERE key = 'access_certs'").bind(new Date(Date.now() - 25 * 3_600_000).toISOString()).run();
    expect(await (await justStarted())(env, await accessJwt())).toBe(true);
    expect(asked).toBe(2);
    await env.DB.prepare("UPDATE settings SET value = replace(value, 'team.example', 'other.example') WHERE key = 'access_certs'").run();
    expect(await (await justStarted())(env, await accessJwt())).toBe(true);
    expect(asked).toBe(3);
  });

  it("guards the consent page, connections and every page too, and fails closed without its vars", async () => {
    const env = prodEnv();
    for (const path of ["/authorize", "/data", "/connections/indmoney/callback"]) expect((await send(env, path)).status).toBe(403);
    const bare = prodEnv({ ACCESS_AUD: undefined });
    expect((await send(bare, "/", { jwt: await accessJwt() })).status).toBe(503);
    expect((await send(bare, "/authorize", { jwt: await accessJwt() })).status).toBe(503);
    expect((await send(env, "/healthz")).status).toBe(200);
  });
});

describe("MCP OAuth", () => {
  async function pkce() {
    const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    return { verifier, challenge: Buffer.from(digest).toString("base64url") };
  }

  async function register(env: Env): Promise<string> {
    const body = JSON.stringify({ client_name: "Test client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] });
    const res = await send(env, "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(res.status).toBe(201);
    return ((await res.json()) as { client_id: string }).client_id;
  }

  async function consentPage(env: Env, path: string, jwt: string) {
    const page = await send(env, path, { jwt });
    expect(page.status).toBe(200);
    const html = await page.text();
    const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const cookies = page.headers.getSetCookie().map((c) => c.split(";")[0]);
    return { html, handle, cookie: cookies.join("; "), frameHeaders: page.headers.get("content-security-policy") ?? page.headers.get("x-frame-options") };
  }

  it("connects a client through Access and the consent page", async () => {
    const env = prodEnv();
    const challenge = await send(env, "/mcp", { method: "POST", headers: MCP, body: TOOLS_LIST });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
    const metadata = (await (await send(env, "/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
    expect(metadata.authorization_endpoint).toBe(`${ORIGIN}/authorize`);

    const clientId = await register(env);
    const { verifier, challenge: codeChallenge } = await pkce();
    const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: codeChallenge, code_challenge_method: "S256", state: "s1", scope: "finance", resource: `${ORIGIN}/mcp` });
    const authorize = `/authorize?${query}`;

    expect((await send(env, authorize)).status).toBe(403);
    const jwt = await accessJwt();
    const consent = await consentPage(env, authorize, jwt);
    expect(consent.html).toContain("Test client");
    expect(consent.html).toContain("client.example");
    expect(consent.frameHeaders).toBeTruthy();

    const noAccess = await send(env, authorize, { method: "POST", headers: FORM, cookie: consent.cookie, body: new URLSearchParams({ handle: consent.handle, decision: "approve" }) });
    expect(noAccess.status).toBe(403);
    const approved = await send(env, authorize, { method: "POST", headers: FORM, cookie: consent.cookie, jwt, body: new URLSearchParams({ handle: consent.handle, decision: "approve" }) });
    expect(approved.status).toBe(302);
    const back = new URL(approved.headers.get("location") ?? "");
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("s1");

    const tokenBody = new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code") ?? "", redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: `${ORIGIN}/mcp` });
    const token = await send(env, "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: tokenBody });
    expect(token.status).toBe(200);
    const { access_token: accessToken, refresh_token: refreshToken, scope } = (await token.json()) as Record<string, string>;
    expect(refreshToken).toBeTruthy();
    expect(scope).toBe("finance");

    const tools = await send(env, "/mcp", { method: "POST", headers: { ...MCP, authorization: `Bearer ${accessToken}` }, body: TOOLS_LIST });
    expect(tools.status).toBe(200);
    expect(await tools.text()).toContain("get_net_worth");
    const forged = await send(env, "/mcp", { method: "POST", headers: { ...MCP, authorization: `Bearer ${accessToken}x` }, body: TOOLS_LIST });
    expect(forged.status).toBe(401);
  });

  it("sends a denial back to the client", async () => {
    const env = prodEnv();
    const clientId = await register(env);
    const { challenge } = await pkce();
    const authorize = `/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s2" })}`;
    const jwt = await accessJwt();
    const consent = await consentPage(env, authorize, jwt);
    const denied = await send(env, authorize, { method: "POST", headers: FORM, cookie: consent.cookie, jwt, body: new URLSearchParams({ handle: consent.handle, decision: "deny" }) });
    expect(denied.status).toBe(302);
    const back = new URL(denied.headers.get("location") ?? "");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("s2");
  });
});

describe("the question asked from where the Worker is placed", () => {
  const google = (seen: { url: string; key: string | null; body: string }[]) =>
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, key: new Headers(init.headers).get("x-goog-api-key"), body: String(init.body) });
      return Response.json({ answers: {} });
    });
  const ask = { method: "POST", headers: { "x-goog-api-key": "callers-key" }, body: '{"q":1}' };

  it("goes through the Worker itself to Google's one address, with the caller's key and body", async () => {
    const seen: Parameters<typeof google>[0] = [];
    google(seen);
    const env = prodEnv({ GEMINI_API_KEY: "own-key" });
    const self = { fetch: (url: string, init?: RequestInit) => handleFetch(new Request(url, init), env, ctx) };
    const fromHere = async () => {
      throw new Error("asked from the nightly run's place");
    };
    expect((await placed(self, fromHere)("https://elsewhere.example", ask)).status).toBe(200);
    expect(seen).toEqual([{ url: "https://generativelanguage.googleapis.com/v1beta/decisions", key: "callers-key", body: '{"q":1}' }]);
    // Without the binding, as in local work, it is asked directly.
    await expect(placed(undefined, fromHere)("https://elsewhere.example", ask)).rejects.toThrow("nightly run's place");
  });

  it("lends nobody the app's key, and is not there at the app's own address", async () => {
    const seen: Parameters<typeof google>[0] = [];
    google(seen);
    const env = prodEnv({ GEMINI_API_KEY: "own-key" });
    await handleFetch(new Request("https://placed.internal/", { method: "POST", body: "{}" }), env, ctx);
    expect(seen.map((s) => s.key)).toEqual([""]);
    seen.length = 0;
    expect((await send(env, "/", ask)).status).not.toBe(200);
    expect(seen.filter((s) => s.url.includes("googleapis"))).toEqual([]);
  });
});
