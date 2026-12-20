import type { FetchLike, OAuthClientMetadata, OAuthClientProvider, StoredOAuthClientInformation, StoredOAuthTokens } from "@modelcontextprotocol/client";
import type { McpToolCaller } from "./mcp";
import { nowIso } from "../lib/dates";

// The Worker as an MCP client of INDmoney. The owner connects it once from /connections
// (dynamic client registration, PKCE, consent on their site); the nightly collector then refreshes the
// token on its own. OAuth state lives in D1 (source_connections). Read scopes only.
// Another MCP source is one more entry in SOURCES, its id in the source_connections check (migrations/),
// and a pull in src/sources/pull.ts.

/** The MCP client, loaded only when a source is really talked to: no page needs it. */
const mcpClient = () => import("./client");

export const SOURCES = {
  // market:read: analyst targets, fund details and holdings, news. Both scopes are read-only;
  // INDmoney's third scope, insights:write, lets a client save analyses into INDmoney and is never asked for.
  indmoney: { label: "INDmoney", serverUrl: "https://mcp.indmoney.com/mcp", scope: "portfolio:read market:read", authMethod: "client_secret_post" },
} as const;
export type SourceId = keyof typeof SOURCES;
export const SOURCE_IDS: readonly SourceId[] = ["indmoney"];

const CLIENT_INFO = { name: "family-finance", version: "0.1.0" };
const CLIENT_NAME = "Family finance (personal, read-only)";

export function isSourceId(value: string): value is SourceId {
  return (SOURCE_IDS as readonly string[]).includes(value);
}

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
    // Only the connect route may send the owner to the source's sign-in page; the collector can't.
    private readonly interactive: boolean,
  ) {}

  get redirectUrl(): string {
    return this.row.redirect_url;
  }

  get clientMetadata(): OAuthClientMetadata {
    const { scope, authMethod } = SOURCES[this.source];
    return { client_name: CLIENT_NAME, redirect_uris: [this.row.redirect_url], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: authMethod, scope };
  }

  async state(): Promise<string> {
    const state = crypto.randomUUID();
    await this.save({ state });
    return state;
  }

  clientInformation(): StoredOAuthClientInformation | undefined {
    return parsed(this.row.client_json);
  }

  async saveClientInformation(info: StoredOAuthClientInformation): Promise<void> {
    await this.save({ client_json: JSON.stringify(info) });
  }

  tokens(): StoredOAuthTokens | undefined {
    return parsed(this.row.tokens_json);
  }

  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    await this.save({ tokens_json: JSON.stringify(tokens), connected_at: this.row.connected_at ?? nowIso() });
  }

  redirectToAuthorization(url: URL): void {
    if (!this.interactive) throw new NeedsConnect(this.source, true);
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
    const cleared: Record<typeof scope, Partial<ConnectionRow>> = {
      all: { client_json: null, tokens_json: null, code_verifier: null, connected_at: null },
      client: { client_json: null },
      tokens: { tokens_json: null, connected_at: null },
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

async function loadProvider(db: D1Database, source: SourceId, interactive: boolean): Promise<D1OAuthProvider | null> {
  const row = await db
    .prepare("SELECT redirect_url, client_json, tokens_json, code_verifier, state, connected_at FROM source_connections WHERE source = ?")
    .bind(source)
    .first<ConnectionRow>();
  return row ? new D1OAuthProvider(db, source, row, interactive) : null;
}

/**
 * Starts a fresh sign-in and returns the source's authorization URL to send the browser to. Any old
 * token is dropped first, so Connect always asks again; the client registration is kept while the
 * callback URL is unchanged.
 */
export async function startConnect(db: D1Database, source: SourceId, redirectUrl: string, fetchFn?: FetchLike): Promise<URL> {
  await db
    .prepare(
      `INSERT INTO source_connections (source, redirect_url) VALUES (?, ?)
       ON CONFLICT (source) DO UPDATE SET
         -- A client registered for other scopes may not be granted these, so it registers again.
         client_json = CASE WHEN redirect_url = excluded.redirect_url AND json_extract(client_json, '$.scope') = ? THEN client_json END,
         redirect_url = excluded.redirect_url, tokens_json = NULL, connected_at = NULL, code_verifier = NULL, state = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    )
    .bind(source, redirectUrl, SOURCES[source].scope)
    .run();
  const provider = await loadProvider(db, source, true);
  if (!provider) throw new Error(`${source}: connection row missing`);
  const { auth } = await mcpClient();
  const result = await auth(provider, { serverUrl: SOURCES[source].serverUrl, scope: SOURCES[source].scope, fetchFn });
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
  const provider = await loadProvider(db, source, false);
  const label = SOURCES[source].label;
  if (!provider?.row.state || params.state !== provider.row.state) throw new ConnectError(`This ${label} sign-in expired or was already used. Connect again.`);
  if (params.error) {
    await provider.save({ state: null, code_verifier: null });
    throw new ConnectError(`${label} did not connect (${params.error}).`);
  }
  if (!params.code) throw new ConnectError(`${label} sent no authorization code. Connect again.`);
  const { auth } = await mcpClient();
  const result = await auth(provider, { serverUrl: SOURCES[source].serverUrl, authorizationCode: params.code, iss: params.iss, fetchFn });
  await provider.save({ state: null, code_verifier: null });
  if (result !== "AUTHORIZED") throw new ConnectError(`${label} did not issue a token. Connect again.`);
}

export interface SourceConnection {
  source: SourceId;
  connectedAt: string | null;
}

export async function listConnections(db: D1Database): Promise<SourceConnection[]> {
  const { results } = await db
    .prepare("SELECT source, connected_at AS connectedAt FROM source_connections WHERE tokens_json IS NOT NULL")
    .all<{ source: string; connectedAt: string | null }>();
  const connected = new Map(results.map((r) => [r.source, r.connectedAt]));
  return SOURCE_IDS.map((source) => ({ source, connectedAt: connected.get(source) ?? null }));
}

export type SourceClient = McpToolCaller & { toolNames(): Promise<string[]>; close(): Promise<void> };

/** An MCP client for the collector. The SDK refreshes an expired token and saves the new one; throws NeedsConnect when there is none. */
export async function connectSource(db: D1Database, source: SourceId, fetchFn?: FetchLike): Promise<SourceClient> {
  const provider = await loadProvider(db, source, false);
  if (!provider?.row.tokens_json) throw new NeedsConnect(source, false);
  const { Client, StreamableHTTPClientTransport } = await mcpClient();
  const client = new Client(CLIENT_INFO);
  await client.connect(new StreamableHTTPClientTransport(new URL(SOURCES[source].serverUrl), { authProvider: provider, fetch: fetchFn }));
  return {
    callTool: (params) => client.callTool(params),
    toolNames: async () => (await client.listTools()).tools.map((t) => t.name),
    close: () => client.close(),
  };
}
