// Bindings and secrets for every environment in wrangler.jsonc.
// Hand-written because `wrangler types` marks per-env bindings optional; keep in step with wrangler.jsonc.
interface Env {
  DB: D1Database;
  COLLECTOR: Workflow<import("./collector/params").CollectorParams>;
  // Workers AI (prod only: local dev has no AI, and must never reach for the global wrangler login's account).
  AI?: import("./ai/model").AiRunner;
  // OAuth clients, grants and token hashes for /mcp (src/auth/oauth.ts).
  OAUTH_KV: KVNamespace;
  // Added by the OAuth provider to the requests it hands on; absent in the localhost stub.
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
  /** "demo" only while scripts/build-demo.ts works out the demo's pages: no Worker runs with it. */
  ENVIRONMENT: "dev" | "mine" | "prod" | "demo";
  AUTH_MODE: "local-stub" | "access";
  // Cloudflare Access (prod vars): team domain as an origin, the counterfoil app's AUD tag, and the one email let in.
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_EMAIL?: string;
  // Secrets, set with `wrangler secret put <NAME>`; never logged.
  // Google's decision model for sorting public headlines (src/ai/decide.ts); without it, rules sort them.
  GEMINI_API_KEY?: string;
  /** This Worker itself, for the one question that has to be asked from where it is placed (src/ai/decide.ts); prod only. */
  SELF?: Fetcher;
}
