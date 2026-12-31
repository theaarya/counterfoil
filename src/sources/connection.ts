import type { FetchLike, OAuthClientMetadata, OAuthClientProvider, StoredOAuthClientInformation, StoredOAuthTokens } from "@modelcontextprotocol/client";
import type { McpToolCaller } from "./mcp";
import { nowIso } from "../lib/dates";

// The Worker as an MCP client of INDmoney and the brokers. The owner connects each once from /connections
// (dynamic client registration, PKCE, consent on their site); the nightly collector then refreshes the
// token on its own. OAuth state lives in D1 (source_connections). Read scopes only.
// Another broker is one more entry in SOURCES with what to read from it (src/sources/brokers.ts).

/** The MCP client, loaded only when a source is really talked to: no page needs it. */
const mcpClient = () => import("./client");

interface Source {
  label: string;
  serverUrl: string;
  /** Read scopes only, where the source has scopes; undefined asks for none. */
  scope?: string;
  authMethod: "client_secret_post" | "client_secret_basic" | "none";
  /** What it brings, for Settings. */
  brings: string;
}

export const SOURCES = {
  // market:read: analyst targets, fund details and holdings, news. Both scopes are read-only;
  // INDmoney's third scope, insights:write, lets a client save analyses into INDmoney and is never asked for.
  indmoney: { label: "INDmoney", serverUrl: "https://mcp.indmoney.com/mcp", scope: "portfolio:read market:read", authMethod: "client_secret_post", brings: "US shares and dollar cash" },
  zerodha: { label: "Zerodha", serverUrl: "https://mcp.kite.trade/mcp", authMethod: "none", brings: "Shares, ETFs and Coin funds" },
  groww: { label: "Groww", serverUrl: "https://mcp.groww.in/mcp/", authMethod: "client_secret_basic", brings: "Shares and ETFs" },
  upstox: { label: "Upstox", serverUrl: "https://mcp.upstox.com/mcp", authMethod: "none", brings: "Shares, ETFs and funds" },
  fyers: { label: "Fyers", serverUrl: "https://mcp.fyers.in/mcp", authMethod: "none", brings: "Shares, ETFs and funds" },
  // Its market_data and trade scopes are never asked for. The market mood is read from Tickertape's site under the plain name.
  tickertape_portfolio: { label: "Tickertape", serverUrl: "https://mcp.tickertape.in/mcp", scope: "portfolio", authMethod: "none", brings: "Shares and funds from the brokers linked there" },
} as const satisfies Record<string, Source>;
export type SourceId = keyof typeof SOURCES;
export const SOURCE_IDS = Object.keys(SOURCES) as readonly SourceId[];
export type BrokerId = Exclude<SourceId, "indmoney">;
export const BROKER_IDS = SOURCE_IDS.filter((id): id is BrokerId => id !== "indmoney");
const sourceOf = (id: SourceId): Source => SOURCES[id];

const CLIENT_INFO = { name: "family-finance", version: "0.1.0" };
const CLIENT_NAME = "Family finance (personal, read-only)";

export function isSourceId(value: string): value is SourceId {
  return (SOURCE_IDS as readonly string[]).includes(value);
}

export const isBrokerId = (value: string): value is BrokerId => isSourceId(value) && value !== "indmoney";

/** The source has no usable token: the owner has to connect it (again) from /connections. */
export class NeedsConnect extends Error {
  constructor(
    source: SourceId,
    /** true when a token existed but the source refused to refresh it. */
    readonly expired: boolean,
  ) {
    super(`${SOURCES[source].label} ${expired ? "access expired" : "is not connected"}`);
    this.name = "NeedsConnect";
  }
}

/** A connect attempt that can't go on; the message is safe to show. */
export class ConnectError extends Error {
  override name = "ConnectError";
}

interface ConnectionRow {
  redirect_url: string;
  client_json: string | null;
  /** The registration made by a sign-in still in progress. */
  new_client_json: string | null;
  tokens_json: string | null;
  code_verifier: string | null;
  state: string | null;
  connected_at: string | null;
}
type Column = keyof ConnectionRow;


function parsed<T>(text: string | null): T | undefined {
  if (!text) return undefined;
  const value: T = JSON.parse(text);
  return value;
}

/** The SDK's OAuth client storage, written through to this source's D1 row. */
class D1OAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | undefined;

  constructor(
    private readonly db: D1Database,
    private readonly source: SourceId,
    readonly row: ConnectionRow,
    // A sign-in the owner started. Only then may they be sent to the source's page, and the token and client already
    // held are left alone until a new token arrives: a source can refuse a new sign-in while the old one still works.
    private readonly signingIn: boolean,
  ) {}

  get redirectUrl(): string {
    return this.row.redirect_url;
  }

  get clientMetadata(): OAuthClientMetadata {
    const { scope, authMethod } = sourceOf(this.source);
    return { client_name: CLIENT_NAME, redirect_uris: [this.row.redirect_url], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: authMethod, scope };
  }

  async state(): Promise<string> {
    const state = crypto.randomUUID();
    await this.save({ state });
    return state;
  }

  clientInformation(): StoredOAuthClientInformation | undefined {
    return parsed((this.signingIn ? this.row.new_client_json : null) ?? this.row.client_json);
  }

  async saveClientInformation(info: StoredOAuthClientInformation): Promise<void> {
    const client = JSON.stringify(info);
    await this.save(this.signingIn ? { new_client_json: client } : { client_json: client });
  }

  tokens(): StoredOAuthTokens | undefined {
    if (this.signingIn) return undefined;
    return parsed(this.row.tokens_json);
  }

  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    const held = JSON.stringify(tokens);
    if (this.signingIn) await this.save({ tokens_json: held, connected_at: nowIso(), client_json: this.row.new_client_json ?? this.row.client_json, new_client_json: null });
    else await this.save({ tokens_json: held, connected_at: this.row.connected_at ?? nowIso() });
  }

  redirectToAuthorization(url: URL): void {
    if (!this.signingIn) throw new NeedsConnect(this.source, true);
    this.authorizationUrl = url;
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.save({ code_verifier: codeVerifier });
  }

  codeVerifier(): string {
    if (!this.row.code_verifier) throw new ConnectError("This sign-in has no PKCE verifier. Connect again.");
    return this.row.code_verifier;
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): Promise<void> {
    const client: Partial<ConnectionRow> = this.signingIn && this.row.new_client_json ? { new_client_json: null } : { client_json: null };
    const tokens: Partial<ConnectionRow> = this.signingIn ? {} : { tokens_json: null, connected_at: null };
    const cleared: Record<typeof scope, Partial<ConnectionRow>> = {
      all: { ...client, ...tokens, code_verifier: null },
      client,
      tokens,
      verifier: { code_verifier: null },
      discovery: {},
    };
    await this.save(cleared[scope]);
  }

  async save(fields: Partial<ConnectionRow>): Promise<void> {
    const columns = Object.keys(fields).filter((key): key is Column => key in this.row);
    if (columns.length === 0) return;
    Object.assign(this.row, fields);
    await this.db
      .prepare(`UPDATE source_connections SET ${columns.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE source = ?`)
      .bind(...columns.map((c) => this.row[c]), nowIso(), this.source)
      .run();
  }
}

async function loadProvider(db: D1Database, source: SourceId, signingIn: boolean): Promise<D1OAuthProvider | null> {
  const row = await db
    .prepare("SELECT redirect_url, client_json, new_client_json, tokens_json, code_verifier, state, connected_at FROM source_connections WHERE source = ?")
    .bind(source)
    .first<ConnectionRow>();
  return row ? new D1OAuthProvider(db, source, row, signingIn) : null;
}

/**
 * Starts a fresh sign-in and returns the source's authorization URL to send the browser to. Connect
 * always asks again, but the old token stays in use until finishConnect has a new one; the client
 * registration is kept while the callback URL is unchanged.
 */
export async function startConnect(db: D1Database, source: SourceId, redirectUrl: string, fetchFn?: FetchLike): Promise<URL> {
  await db
    .prepare(
      `INSERT INTO source_connections (source, redirect_url) VALUES (?, ?)
       ON CONFLICT (source) DO UPDATE SET
         redirect_url = excluded.redirect_url, new_client_json = NULL, code_verifier = NULL, state = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    )
    .bind(source, redirectUrl)
    .run();
  const provider = await loadProvider(db, source, true);
  if (!provider) throw new Error(`${source}: connection row missing`);
  // A client registered for another address or other scopes registers again. Not every source names the scopes it
  // registered; none named means none refused.
  const { scope } = sourceOf(source);
  const registered = parsed<{ redirect_uris?: string[]; scope?: string }>(provider.row.client_json);
  if (!registered?.redirect_uris?.includes(redirectUrl) || (scope && (registered.scope ?? scope) !== scope)) provider.row.client_json = null;
  const { auth } = await mcpClient();
  const result = await auth(provider, { serverUrl: SOURCES[source].serverUrl, scope, fetchFn });
  if (result !== "REDIRECT" || !provider.authorizationUrl) throw new ConnectError(`${SOURCES[source].label} did not ask for a sign-in.`);
  return provider.authorizationUrl;
}

/** The callback: checks state, swaps the code for tokens, and clears the one-time values. */
export async function finishConnect(
  db: D1Database,
  source: SourceId,
  params: { code?: string; state?: string; iss?: string; error?: string },
  fetchFn?: FetchLike,
): Promise<void> {
  const provider = await loadProvider(db, source, true);
  const label = SOURCES[source].label;
  if (!provider?.row.state || params.state !== provider.row.state) throw new ConnectError(`This ${label} sign-in expired or was already used. Connect again.`);
  if (params.error) {
    await provider.save({ state: null, code_verifier: null, new_client_json: null });
    throw new ConnectError(`${label} did not connect (${params.error}).`);
  }
  if (!params.code) throw new ConnectError(`${label} sent no authorization code. Connect again.`);
  const { auth } = await mcpClient();
  const result = await auth(provider, { serverUrl: SOURCES[source].serverUrl, authorizationCode: params.code, iss: params.iss, fetchFn });
  await provider.save({ state: null, code_verifier: null });
  if (result !== "AUTHORIZED") throw new ConnectError(`${label} did not issue a token. Connect again.`);
}

/** True for a row of source_connections that was read before and has no sign-in now. */
export const ENDED_SQL = "(tokens_json IS NULL AND EXISTS (SELECT 1 FROM source_runs r WHERE r.source = source_connections.source AND r.status IN ('ok', 'partial')))";

export interface SourceConnection {
  source: SourceId;
  connectedAt: string | null;
  /** It was read before, and its sign-in has ended since: the only kind worth a reminder. */
  ended: boolean;
}

export async function listConnections(db: D1Database): Promise<SourceConnection[]> {
  const { results } = await db
    .prepare(`SELECT source, CASE WHEN tokens_json IS NOT NULL THEN connected_at END AS connectedAt, ${ENDED_SQL} AS ended FROM source_connections`)
    .all<{ source: string; connectedAt: string | null; ended: number }>();
  const known = new Map(results.map((r) => [r.source, r]));
  return SOURCE_IDS.map((source) => ({ source, connectedAt: known.get(source)?.connectedAt ?? null, ended: known.get(source)?.ended === 1 }));
}

export interface ToolOffered {
  name: string;
  /** Inputs it can't be called without. */
  needs: string[];
  readOnly: boolean | null;
}
export type SourceClient = McpToolCaller & { tools(): Promise<ToolOffered[]>; close(): Promise<void> };

/** An MCP client for the collector. The SDK refreshes an expired token and saves the new one; throws NeedsConnect when there is none. */
export async function connectSource(db: D1Database, source: SourceId, fetchFn?: FetchLike): Promise<SourceClient> {
  const provider = await loadProvider(db, source, false);
  if (!provider?.row.tokens_json) throw new NeedsConnect(source, false);
  const { Client, StreamableHTTPClientTransport } = await mcpClient();
  const client = new Client(CLIENT_INFO);
  await client.connect(new StreamableHTTPClientTransport(new URL(SOURCES[source].serverUrl), { authProvider: provider, fetch: fetchFn }));
  return {
    callTool: (params) => client.callTool(params),
    tools: async () => (await client.listTools()).tools.map((t) => ({ name: t.name, needs: t.inputSchema.required ?? [], readOnly: t.annotations?.readOnlyHint ?? null })),
    close: () => client.close(),
  };
}
