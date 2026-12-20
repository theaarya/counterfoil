import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { app } from "../src/app";
import { createTestDb } from "./helpers/d1";

const localEnv = (db: D1Database) => ({ DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" });

async function rpc(env: object, method: string, params: object = {}, url = "http://localhost/mcp") {
  const res = await app.request(
    url,
    {
      method: "POST",
      headers: { host: new URL(url).host, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    env,
  );
  return res;
}

async function body(res: Response) {
  const text = await res.text();
  // Streamable HTTP may answer as SSE; take the data line.
  const data = text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) : text;
  return JSON.parse(data ?? "null");
}

describe("/mcp", () => {
  it("lists read and quick-add tools", async () => {
    const res = await rpc(localEnv(createTestDb()), "tools/list");
    expect(res.status).toBe(200);
    const names = (await body(res)).result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual([
      "add_cash", "add_claim", "add_deposit", "add_gold_item", "add_loan",
      "get_assets", "get_data_health", "get_fund_scorecard", "get_market_signals", "get_net_worth", "get_net_worth_history", "get_returns", "get_tax_position",
      "list_holdings", "list_people", "list_transactions",
    ]);
  });

  it("refuses the GET stream, and an MCP client still connects and calls tools", async () => {
    const env = localEnv(await createTestDb());
    const get = await app.request("http://localhost/mcp", { method: "GET", headers: { host: "localhost", accept: "text/event-stream" } }, env);
    expect(get.status).toBe(405);
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      // app.request skips the network, so the Host header a real request carries is added here.
      fetch: async (input, init) => app.request(String(input), { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), host: "localhost" } }, env),
    });
    const client = new Client({ name: "test", version: "1" });
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("get_net_worth");
    expect((await client.callTool({ name: "list_people", arguments: {} })).isError).toBeFalsy();
    await client.close();
  });

  it("refuses requests without auth outside localhost", async () => {
    const res = await rpc(localEnv(createTestDb()), "tools/list", {}, "https://finance.example.com/mcp");
    expect(res.status).toBe(401);
    const prod = await rpc({ ...localEnv(createTestDb()), AUTH_MODE: "access" }, "tools/list");
    expect(prod.status).toBe(401);
  });

  it("refuses browser requests from another origin", async () => {
    const res = await app.request(
      "http://localhost/mcp",
      { method: "OPTIONS", headers: { host: "localhost", origin: "https://evil.example", "access-control-request-method": "POST" } },
      localEnv(createTestDb()),
    );
    expect(res.status).toBe(403);
  });

  it("adds cash through a quick-add tool and withholds narrations", async () => {
    const db = createTestDb();
    await db.prepare("INSERT INTO people (id, display_name) VALUES ('me', 'Me')").run();
    await db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('bank-b', 'bank', 'Bank B', 'Bank B', 'statement')").run();
    await db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, narration, source, dedupe_key) VALUES ('bank-b', '2026-12-01', -25000, 'UPI:DR:000123456789/SAMPLE PERSON/PAY', 'dcb_pdf', 'k1')").run();

    const added = await body(await rpc(localEnv(db), "tools/call", { name: "add_cash", arguments: { personId: "me", label: "Wallet", amount: 1500 } }));
    expect(JSON.parse(added.result.content[0].text)).toEqual({ added: "cash", id: 1 });
    expect(await db.prepare("SELECT amount_minor FROM manual_assets").first<number>("amount_minor")).toBe(150_000);

    const txns = await body(await rpc(localEnv(db), "tools/call", { name: "list_transactions", arguments: {} }));
    const text: string = txns.result.content[0].text;
    expect(JSON.parse(text)).toEqual([{ date: "2026-12-01", account: "Bank B", platform: "Bank B", amount: -250, currency: "INR", category: "uncategorised", rail: "UPI", flow: "spent" }]);
    expect(text).not.toContain("SAMPLE PERSON");

    const bad = await body(await rpc(localEnv(db), "tools/call", { name: "add_cash", arguments: { personId: "me", label: "Wallet", amount: -5 } }));
    expect(bad.result?.isError ?? bad.error).toBeTruthy();
  });

  it("answers with role labels while the dashboard shows first names", async () => {
    const db = createTestDb();
    await db.prepare("INSERT INTO people (id, display_name, first_name) VALUES ('me', 'Me', NULL), ('parent1', 'Parent 1', 'Firstname-A')").run();
    await db.prepare("INSERT INTO net_worth_daily (as_of, dimension, dim_key, value_inr_paise) VALUES ('2026-12-07', 'total', '', 300), ('2026-12-07', 'person', 'parent1', 200), ('2026-12-07', 'person', 'me', 100)").run();

    const people = await body(await rpc(localEnv(db), "tools/call", { name: "list_people", arguments: {} }));
    const worth = await body(await rpc(localEnv(db), "tools/call", { name: "get_net_worth", arguments: {} }));
    for (const answer of [people, worth]) {
      expect(answer.result.content[0].text).toContain("Parent 1");
      expect(answer.result.content[0].text).not.toContain("Firstname-A");
    }
    const html = await (await app.request("http://localhost/?person=all", { headers: { host: "localhost" } }, localEnv(db))).text();
    expect(html).toContain("Firstname-A");
    expect(html).toContain("Me");
  });
});
