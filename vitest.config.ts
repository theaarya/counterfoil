import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests run in Node: importers and valuation are pure, and D1 queries
// run against node:sqlite (test/helpers/d1.ts) with the real migrations.
// The OAuth provider imports workerd's `cloudflare:workers`, so it is bundled with a stand-in for that module.
export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "hono/jsx" } },
  resolve: { alias: { "cloudflare:workers": join(import.meta.dirname, "test/helpers/cloudflare-workers.ts") } },
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    environment: "node",
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
});
