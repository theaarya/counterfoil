import type { FetchLike } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleFetch } from "../src/auth/oauth";
import { ensurePeople } from "../src/db/ingest";
import { IndmoneyClient } from "../src/indmoney/client";
import { syncIndmoney } from "../src/indmoney/sync";
import { matchKey, parseRank, syncIndmoneyMarket } from "../src/indmoney/market";
import { ConnectError, connectSource, finishConnect, listConnections, startConnect, type SourceId } from "../src/sources/connection";
import { pullIndmoney, safeErrorText } from "../src/sources/pull";
import { valuePortfolio } from "../src/valuation/run";
import { ACCESS_VARS, accessJwt, stubAccessCerts } from "./helpers/access";
import { createTestDb } from "./helpers/d1";
import { createTestKv } from "./helpers/kv";

// The Worker's OAuth client against this same Worker standing in for INDmoney: it serves
// discovery, registration, PKCE, consent and refresh with a real OAuth library. Requests keep the real
// hosts so the SDK's resource checks hold, and none of them leaves the process. All values are synthetic.

const AS_OF = "2026-12-07";
const callback = (source: SourceId) => `https://finance.example.com/connections/${source}/callback`;
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function standIn(): FetchLike {
  const env = { DB: createTestDb(), OAUTH_KV: createTestKv(), ENVIRONMENT: "prod", ...ACCESS_VARS } as unknown as Env;
  return async (url, init) => {
    const request = new Request(url, init);
    const host = new URL(request.url).hostname;
    if (host !== "mcp.indmoney.com") throw new Error(`unexpected host ${host}`);
    return handleFetch(request, env, ctx);
  };
}

/** What the owner's browser does on the source's site: sign in (an Access token here), then Allow. Returns the redirect back to us. */
async function approve(fetchFn: FetchLike, authorizationUrl: URL): Promise<URL> {
  const origin = authorizationUrl.origin;
  const signedIn = { "cf-access-jwt-assertion": await accessJwt() };
  const form = { "content-type": "application/x-www-form-urlencoded", origin, ...signedIn };
  const page = await fetchFn(authorizationUrl.href, { headers: signedIn });
  const handle = /name="handle" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  const cookie = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const approved = await fetchFn(authorizationUrl.href, { method: "POST", headers: { ...form, cookie }, body: new URLSearchParams({ handle, decision: "approve" }) });
  return new URL(approved.headers.get("location") ?? "");
}

async function connect(db: D1Database, source: SourceId, fetchFn: FetchLike): Promise<void> {
  const url = await startConnect(db, source, callback(source), fetchFn);
  const back = await approve(fetchFn, url);
  const param = (name: string) => back.searchParams.get(name) ?? undefined;
  await finishConnect(db, source, { code: param("code"), state: param("state"), iss: param("iss") }, fetchFn);
}

const tokensOf = async (db: D1Database, source: SourceId) => {
  const text = await db.prepare("SELECT tokens_json FROM source_connections WHERE source = ?").bind(source).first<string | null>("tokens_json");
  return text ? z.looseObject({ access_token: z.string(), refresh_token: z.string().optional() }).parse(JSON.parse(text)) : null;
};
const setTokens = (db: D1Database, source: SourceId, tokens: object) =>
  db.prepare("UPDATE source_connections SET tokens_json = ? WHERE source = ?").bind(JSON.stringify(tokens), source).run();

beforeEach(() => stubAccessCerts());
afterEach(() => vi.unstubAllGlobals());

describe("connecting a source", () => {
  it("signs in with PKCE, calls tools, refreshes an expired token and reports a refused one", async () => {
    const fetchFn = standIn();
    const db = createTestDb();
    const url = await startConnect(db, "indmoney", callback("indmoney"), fetchFn);
    expect(`${url.origin}${url.pathname}`).toBe("https://mcp.indmoney.com/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(callback("indmoney"));

    const back = await approve(fetchFn, url);
    expect(`${back.origin}${back.pathname}`).toBe(callback("indmoney"));
    await expect(finishConnect(db, "indmoney", { code: back.searchParams.get("code") ?? "", state: "forged" }, fetchFn)).rejects.toThrow(ConnectError);
    await finishConnect(db, "indmoney", { code: back.searchParams.get("code") ?? "", state: back.searchParams.get("state") ?? "", iss: back.searchParams.get("iss") ?? undefined }, fetchFn);
    expect((await listConnections(db)).map((c) => [c.source, Boolean(c.connectedAt)])).toContainEqual(["indmoney", true]);
    expect(await db.prepare("SELECT state, code_verifier FROM source_connections").first()).toEqual({ state: null, code_verifier: null });

    const mcp = await connectSource(db, "indmoney", fetchFn);
    const people = await mcp.callTool({ name: "list_people", arguments: {} });
    expect(people.isError).toBeFalsy();
    await mcp.close();

    const issued = await tokensOf(db, "indmoney");
    await setTokens(db, "indmoney", { ...issued, access_token: "expired" });
    const refreshed = await connectSource(db, "indmoney", fetchFn);
    expect((await refreshed.callTool({ name: "list_people", arguments: {} })).isError).toBeFalsy();
    await refreshed.close();
    const after = await tokensOf(db, "indmoney");
    expect(after?.access_token).not.toBe("expired");
    expect(after?.refresh_token).not.toBe(issued?.refresh_token);

    await setTokens(db, "indmoney", { ...after, access_token: "expired", refresh_token: "revoked" });
    const [outcome] = await pullIndmoney(db, AS_OF, fetchFn);
    expect(outcome).toMatchObject({ source: "indmoney", ok: false, detail: expect.stringMatching(/sign in to INDmoney again/) });
  });

  it("connects a source that issues a client secret", async () => {
    const fetchFn = standIn();
    const db = createTestDb();
    await connect(db, "indmoney", fetchFn);
    const client = z.looseObject({ client_id: z.string(), client_secret: z.string() }).parse(JSON.parse((await db.prepare("SELECT client_json FROM source_connections").first<string>("client_json")) ?? "{}"));
    expect(client.client_secret.length).toBeGreaterThan(10);
    const mcp = await connectSource(db, "indmoney", fetchFn);
    expect((await mcp.callTool({ name: "list_people", arguments: {} })).isError).toBeFalsy();
    await mcp.close();
  });

  it("records a declined sign-in and skips sources that were never connected", async () => {
    const fetchFn = standIn();
    const db = createTestDb();
    const url = await startConnect(db, "indmoney", callback("indmoney"), fetchFn);
    const state = url.searchParams.get("state") ?? "";
    await expect(finishConnect(db, "indmoney", { state, error: "access_denied" }, fetchFn)).rejects.toThrow(/did not connect \(access_denied\)/);
    await expect(finishConnect(db, "indmoney", { state, code: "x" }, fetchFn)).rejects.toThrow(/expired or was already used/);
    expect(await pullIndmoney(db, AS_OF, fetchFn)).toEqual([{ source: "indmoney", ok: true, rows: 0, skipped: true, detail: "not connected: connect INDmoney in Settings" }]);
    // A pull on an empty D1 creates the owner row its writes point at.
    expect(await db.prepare("SELECT id, display_name AS name, first_name AS first FROM people ORDER BY id").all().then((r) => r.results)).toEqual([
      { id: "me", name: "Me", first: null },
    ]);
  });

  it("keeps the working sign-in until a new one succeeds", async () => {
    const fetchFn = standIn();
    const db = createTestDb();
    await connect(db, "indmoney", fetchFn);
    const row = () => db.prepare("SELECT tokens_json, client_json, connected_at FROM source_connections").first();
    const held = await row();
    const elsewhere = "https://other.example.com/connections/indmoney/callback";
    const start = async (address: string) => (await startConnect(db, "indmoney", address, fetchFn)).searchParams;
    const stateOf = async (address: string) => (await start(address)).get("state") ?? "";

    // Started and left, declined, and a code the source refuses, at the same address and at a new one that registers again.
    for (const address of [callback("indmoney"), elsewhere]) {
      await start(address);
      expect(await row()).toEqual(held);
      await expect(finishConnect(db, "indmoney", { state: await stateOf(address), error: "access_denied" }, fetchFn)).rejects.toThrow(ConnectError);
      expect(await row()).toEqual(held);
      await expect(finishConnect(db, "indmoney", { state: await stateOf(address), code: "wrong" }, fetchFn)).rejects.toThrow();
      expect(await row()).toEqual(held);
    }

    // An address the source won't register is refused each time, never sent on with the old address's client.
    const refusing: FetchLike = async (url, init) =>
      new URL(url).pathname.endsWith("/register") ? Response.json({ error: "invalid_redirect_uri" }, { status: 400 }) : fetchFn(url, init);
    for (let i = 0; i < 2; i++) await expect(startConnect(db, "indmoney", "https://refused.example.com/callback", refusing)).rejects.toThrow();
    expect(await row()).toEqual(held);

    // The old sign-in still reads, and still renews itself once its token runs out.
    await setTokens(db, "indmoney", { ...(await tokensOf(db, "indmoney")), access_token: "expired" });
    const mcp = await connectSource(db, "indmoney", fetchFn);
    expect((await mcp.callTool({ name: "list_people", arguments: {} })).isError).toBeFalsy();
    await mcp.close();

    // A new one that succeeds takes its place, client and all.
    const back = await approve(fetchFn, await startConnect(db, "indmoney", elsewhere, fetchFn));
    const param = (name: string) => back.searchParams.get(name) ?? undefined;
    await finishConnect(db, "indmoney", { code: param("code"), state: param("state"), iss: param("iss") }, fetchFn);
    const now = await row();
    expect([now?.client_json === held?.client_json, now?.tokens_json === held?.tokens_json]).toEqual([false, false]);
    await setTokens(db, "indmoney", { ...(await tokensOf(db, "indmoney")), access_token: "expired" });
    const renewed = await connectSource(db, "indmoney", fetchFn);
    expect((await renewed.callTool({ name: "list_people", arguments: {} })).isError).toBeFalsy();
    await renewed.close();
  });

  it("names only field paths in shape errors", () => {
    const error = z.object({ amount: z.number() }).safeParse({ amount: "12345.67" }).error;
    expect(safeErrorText(error)).toBe("unexpected response shape at amount");
  });
});

describe("INDmoney", () => {
  const holding = (code: string, units: number, unitPrice: number, invested: number) => ({
    investment_code: code, investment: `${code} Sample Inc`, asset_type: "US_STOCK", assetclass_l2: "global_equity", total_units: units, unit_price: unitPrice,
    invested_amount: invested, market_value: units * unitPrice, invested_value_usd: invested / 90, current_value_usd: (units * unitPrice) / 90,
  });
  // networth_holdings as a text block, networth_snapshot as structuredContent: both envelopes carry the JSON string in `result`.
  function fakeIndmoney(holdings: object[], wallet = 900, status = "success") {
    const calls: string[] = [];
    return {
      calls,
      async callTool(params: { name: string; arguments?: Record<string, unknown> }) {
        calls.push(params.name);
        if (params.name === "networth_holdings") {
          return { content: [{ type: "text", text: JSON.stringify({ result: JSON.stringify({ holdings, asset_summary: {}, source_status: { holdings: status } }) }) }] };
        }
        const investments = [{ asset_type: "US_STOCK", invested_value: 1, current_value: 1 }, { asset_type: "US_STOCK_WALLET", invested_value: wallet, current_value: wallet }];
        return { structuredContent: { result: JSON.stringify({ investments }) } };
      },
    };
  }

  it("stores US holdings and the wallet, values them, and closes a sold holding", async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    const first = await syncIndmoney(db, new IndmoneyClient(fakeIndmoney([holding("SMPA", 0.5, 15_000, 7_000), holding("LSE~SMPB", 2, 1_000, 1_900)])), { asOf: AS_OF, personId: "me" });
    expect(first).toEqual({ source: "indmoney", ok: true, rows: 2, detail: "2 US holdings" });
    const held = await db.prepare("SELECT i.symbol, m.quantity, m.cost_minor AS cost FROM manual_assets m JOIN instruments i ON i.id = m.instrument_id WHERE m.status = 'active' ORDER BY i.symbol").all();
    expect(held.results).toEqual([{ symbol: "LSE~SMPB", quantity: 2, cost: 190_000 }, { symbol: "SMPA", quantity: 0.5, cost: 700_000 }]);

    await valuePortfolio(db, AS_OF);
    const total = await db.prepare("SELECT value_inr_paise AS v FROM net_worth_daily WHERE as_of = ? AND dimension = 'total'").bind(AS_OF).first<number>("v");
    expect(total).toBe((0.5 * 15_000 + 2 * 1_000 + 900) * 100);

    const second = await syncIndmoney(db, new IndmoneyClient(fakeIndmoney([holding("SMPA", 0.6, 15_500, 8_500)])), { asOf: "2026-12-08", personId: "me" });
    expect(second.detail).toBe("1 US holdings, 1 closed");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM manual_assets WHERE status = 'active'").first<number>("n")).toBe(1);
  });

  it("stores fund facts and analyst views for the holdings INDmoney matches exactly", async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    await syncIndmoney(db, new IndmoneyClient(fakeIndmoney([holding("SMPA", 0.5, 15_000, 7_000), holding("LSE~SMPB", 2, 1_000, 1_900)])), { asOf: AS_OF, personId: "me" });
    const add = async (symbol: string, name: string, kind: string) => {
      const id = (await db.prepare("INSERT INTO instruments (symbol, name, kind, asset_class, currency) VALUES (?, ?, ?, 'equity', 'INR') RETURNING id").bind(symbol, name, kind).first<number>("id"))!;
      await db.prepare("INSERT INTO lots (account_id, instrument_id, acquired_on, quantity_open, cost_per_unit, currency) VALUES ('indmoney-us', ?, ?, 1, 1, 'INR')").bind(id, AS_OF).run();
      return id;
    };
    const fund = await add("SAMPLE FLEXI CAP FUNDDIRECT GR", "Sample Flexi Cap Fund", "mf");
    await add("SAMPLE VALUE FUND - REGULAR PLAN", "Sample Value Fund", "mf"); // INDmoney lists direct plans only
    const stock = await add("SAMPLE", "Sample Industries Limited", "stock");
    const smpa = (await db.prepare("SELECT id FROM instruments WHERE symbol = 'SMPA'").first<number>("id"))!;

    // Shapes as INDmoney's market tools answered (values made up). Lookup answers one flat list.
    const reply = (payload: unknown) => ({ content: [{ type: "text", text: JSON.stringify({ result: JSON.stringify(payload) }) }] });
    const calls: string[] = [];
    const market = {
      async callTool(params: { name: string; arguments?: Record<string, unknown> }) {
        calls.push(params.name);
        if (params.name === "lookup_ind_keys") {
          return reply(
            params.arguments?.filter_type === "MF"
              ? [{ ind_key: "901", name: "Sample Flexi Cap Plus Fund Direct" }, { ind_key: "900", name: "Sample Flexi Cap Direct Fund" }]
              : [{ ind_key: "INDS1", name: "Sample Industries" }, { ind_key: null, name: "x", error: "too long" }],
          );
        }
        if (params.name === "get_mf_funds_details") {
          return reply({
            success: true,
            data: [{ fund_id: 900, data: {
              fund_detail: { name: "Sample Flexi Cap Direct Fund", category: "flexi cap", expense_ratio: 0.69, benchmark_name: "Nifty 500 TR INR", ind_ranking: {} },
              fund_performance: { benchmark_returns: { "1Y": 2.5, "3Y": 9, "5Y": 10 }, category_returns: { "3Y": 11 }, category_rank: { "3Y": "1/18" } },
            } }],
          });
        }
        if (params.name === "get_indian_stocks_details") {
          return reply({ INDS1: { entity_class: "STOCK", analyst_forecast: { consensus: { num_analysts: 2, sentiment: "BUY", buy_per: 100, hold_per: 0, sell_per: 0 }, target_price: { upside_per: 40 } } } });
        }
        if (params.name === "get_us_stocks_details") {
          return reply({ SMPA: { entity_class: "STOCK", analyst_forecast: { consensus: { num_analysts: 30, consensus: "StrongBuy", buy_per: 90, hold_per: 10, sell_per: 0 }, target_price: { upside_per: 30 } } } });
        }
        throw new Error(`unexpected tool ${params.name}`);
      },
    };
    const outcome = await syncIndmoneyMarket(db, new IndmoneyClient(market), AS_OF);
    expect(outcome).toEqual({ source: "indmoney_market", ok: true, rows: 3 });
    expect(calls).not.toContain("save_analysis");

    const facts = await db.prepare("SELECT * FROM fund_facts").all();
    expect(facts.results).toEqual([
      {
        instrument_id: fund, ind_key: "900", expense_ratio: 0.69, category: "flexi cap", category_rank_3y: 1, category_count_3y: 18, category_return_3y: 0.11,
        benchmark_name: "Nifty 500 TR INR", benchmark_tri_1y: 0.025, benchmark_tri_3y: 0.09, benchmark_tri_5y: 0.1, as_of: AS_OF,
      },
    ]);
    const views = await db.prepare("SELECT instrument_id AS id, consensus, analysts, buy_share AS buy, target_upside AS upside FROM analyst_views ORDER BY id").all();
    expect(views.results).toEqual(
      [
        { id: smpa, consensus: "StrongBuy", analysts: 30, buy: 0.9, upside: 0.3 },
        { id: stock, consensus: "BUY", analysts: 2, buy: 1, upside: 0.4 },
      ].sort((a, b) => a.id - b.id),
    );
  });

  it("reads an index fund's missing category rank as unranked", () => {
    expect(parseRank("1/18")).toEqual([1, 18]);
    expect(parseRank("--")).toEqual([null, null]);
    expect(matchKey("Example Flexi Cap Fund")).toBe(matchKey("Example Flexi Cap Direct Fund"));
    expect(matchKey("Example Nifty Midcap 150 Index Fund")).not.toBe(matchKey("Example Nifty Midcap150 Plus 8 13 yr G Sec 70:30 Index Fund Direct"));
  });

  it("refuses an incomplete holdings list instead of closing everything", async () => {
    const fake = fakeIndmoney([], 0, "partial");
    await expect(new IndmoneyClient(fake).usStockHoldings()).rejects.toThrow(/status: partial/);
    expect(fake.calls).toEqual(["networth_holdings"]);
  });
});
