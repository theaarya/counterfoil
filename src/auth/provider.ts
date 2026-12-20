import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { MCP_SCOPE } from "./login";

// The OAuth side of /mcp, loaded only when a request needs it (src/auth/oauth.ts).

type Handler = { fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> };
const providers = new Map<string, OAuthProvider<Env>>();

/** One provider per origin: the token audience is this Worker's own /mcp URL, so no hostname is hard-coded. `api` answers /mcp once a token is checked, `app` the rest. */
export function providerFor(origin: string, app: Handler, api: Handler): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: { fetch: (request, env, ctx) => api.fetch(request, env, ctx) },
      defaultHandler: { fetch: (request, env, ctx) => app.fetch(request, env, ctx) },
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: [MCP_SCOPE],
      requiredScopes: [MCP_SCOPE],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: "Family finance" },
    });
    providers.set(origin, provider);
  }
  return provider;
}
