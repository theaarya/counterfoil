import { type Context, Hono } from "hono";
import { rejectCrossOrigin, requireAccess, requireMcpAuth } from "./auth/guard";
import { dashboard, notFoundPage } from "./dashboard/routes";
import { ingest } from "./routes/ingest";
import { connections } from "./sources/routes";

export const app = new Hono<{ Bindings: Env }>();

// No data here; lets uptime checks and the local scripts see the Worker is up.
app.get("/healthz", (c) => c.json({ ok: true, environment: c.env.ENVIRONMENT }));

// Stateless MCP: a fresh server per request, bound to this request's D1. With AUTH_MODE=access the OAuth
// provider (src/auth/oauth.ts) checks the token and calls mcpApi itself; through `app` it is the localhost stub only.
export const mcpApi = new Hono<{ Bindings: Env }>();
// Stateless, so nothing is ever pushed to a client: the optional GET stream is refused, as the MCP spec allows
// (405). Clients otherwise held one open for about four minutes at a time, an invocation and its CPU each.
mcpApi.get("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
// The connector's code is large and no page needs it, so it loads with the first call to it, not when the Worker starts.
mcpApi.all("/mcp", rejectCrossOrigin, async (c) => (await import("./mcp/server")).serveMcp(c.req.raw, c.env.DB));
app.use("/mcp", requireMcpAuth);
app.route("/", mcpApi);

// /authorize (the OAuth consent page, behind Access): registered before the dashboard catches every other path.
app.all("/authorize", async (c: Context<{ Bindings: Env }>) => (await import("./auth/login")).login.fetch(c.req.raw, c.env));
// Connecting INDmoney (behind Access).
app.route("/connections", connections);

// The invoice hook authenticates with INGEST_TOKEN; the statement upload comes from the dashboard, behind Access.
app.use("/ingest/statement", requireAccess);
app.route("/ingest", ingest);

app.route("/", dashboard);
// The dashboard's requireAccess runs on every path first, so a 404 page with the tabs shows only to the signed-in family.
app.notFound(notFoundPage);
