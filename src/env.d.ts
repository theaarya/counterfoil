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
  ENVIRONMENT: "dev" | "mine" | "prod";
  AUTH_MODE: "local-stub" | "access";
  // Cloudflare Access (prod vars): team domain as an origin, the counterfoil app's AUD tag, and the one email let in.
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_EMAIL?: string;
  // The app's public origin (prod var): the contact push services ask senders for.
  APP_ORIGIN?: string;
  // Secrets, set with `wrangler secret put <NAME>`; never logged.
  INGEST_TOKEN?: string;
  // Phone notifications: a P-256 private key as JWK JSON, set by `npm run push:keys` (scripts/vapid-keys.ts).
  VAPID_PRIVATE_KEY?: string;
  // Google's decision model for sorting public headlines (src/ai/decide.ts); without it, rules sort them.
  GEMINI_API_KEY?: string;
}
