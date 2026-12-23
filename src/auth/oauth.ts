import { askGoogle, isPlaced } from "../ai/decide";
import { app, mcpApi } from "../app";

// /mcp for claude.ai and other MCP clients: OAuth 2.1 through workers-oauth-provider. A client registers
// itself (dynamic registration or a Client ID Metadata Document) and sends the owner to /authorize, where the
// Access sign-in plus a consent page grant it a token for this Worker's /mcp only. Clients, grants and
// token hashes live in KV (OAUTH_KV); tokens, codes and client secrets are stored only as hashes.

/** What the OAuth provider answers itself or has to prepare: /mcp, the consent page, the token endpoints and discovery. */
const PROVIDER_PATHS = /^\/(mcp|authorize|oauth|\.well-known)(\/|$)/;

/**
 * The Worker's fetch. With AUTH_MODE=access the provider owns /mcp, /oauth/* and discovery; every other path goes to the
 * app, which checks the Access sign-in itself, so a page never waits for the provider's code to load.
 */
export async function handleFetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (isPlaced(url)) return askGoogle(request, (input, init) => fetch(input, init));
  if (env.AUTH_MODE !== "access" || !PROVIDER_PATHS.test(url.pathname)) return app.fetch(request, env, ctx);
  const { providerFor } = await import("./provider");
  return providerFor(url.origin, app, mcpApi).fetch(request, env, ctx);
}
