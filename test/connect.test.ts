import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { resolveTickers } from "../src/collector/steps";
import { ensurePeople } from "../src/db/ingest";
import { waitingFiles } from "../src/db/inbox";
import { handleEmail } from "../src/email";
import { nseIsinIn, nseSymbolIn } from "../src/prices/nse";
import { findCalls, listsIn, readBroker } from "../src/sources/brokers";
import { listConnections, type SourceClient, type ToolOffered } from "../src/sources/connection";
import { createTestDb } from "./helpers/d1";

// Money coming in through the page, by email and from brokers. Everything here is made up.

let db: D1Database;
const SHARE = "INE000A01001";
const request = (path: string, body?: FormData | Record<string, string>, over: Partial<Env> = {}) =>
  app.request(
    `http://localhost${path}`,
    body ? { method: "POST", headers: { host: "localhost", origin: "http://localhost" }, body: body instanceof FormData ? body : new URLSearchParams(body) } : { headers: { host: "localhost" } },
    { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub", ...over } as unknown as Env,
  );
const form = (fields: Record<string, string>, file?: { name: string; text: string }) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (file) f.set("file", new File([file.text], file.name));
  return f;
};
const errorOf = (res: Response) => new URL(res.headers.get("location") ?? "", "http://localhost").searchParams.get("error");
const HOLDINGS = { name: "holdings.csv", text: `Symbol,ISIN,Quantity,Average Price,LTP\nEXAMPLE,${SHARE},10,100,200` };

beforeEach(() => {
  db = createTestDb();
});

describe("adding a file on the page", () => {
  it("starts from nothing: the first name typed is me, and the page says what was added", async () => {
    expect(await (await request("/settings/connect")).text()).toContain("Your name");
    const res = await request("/settings/connect/file", form({ newPerson: "Asha", platform: "Zerodha", currency: "INR", pdf: "" }, HOLDINGS));
    expect([res.status, res.headers.get("location")]).toEqual([303, "/settings/connect?added=1"]);
    const page = await (await request("/settings/connect?added=1")).text();
    expect(page).toContain("Zerodha: 1 holding.");
    expect(await db.prepare("SELECT id FROM people").all().then((r) => r.results)).toEqual([{ id: "me" }]);
  });

  it("takes what the browser read from a PDF, and says what is wrong in words", async () => {
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    const pdf = JSON.stringify({ kind: "lines", lines: ["Account No : 00001234", "Opening Balance 1,000.00", "01-12-2026 SHOP 100.00 900.00"] });
    expect((await request("/settings/connect/file", form({ personId: "me", platform: "SBI", pdf }))).headers.get("location")).toBe("/settings/connect?added=1");
    expect(await db.prepare("SELECT amount_minor AS a FROM bank_txns").first("a")).toBe(-10_000);
    expect(errorOf(await request("/settings/connect/file", form({ personId: "me", platform: "", pdf })))).toContain("Say which bank");
    expect(errorOf(await request("/settings/connect/file", form({ personId: "me", platform: "SBI", pdf: "" }, { name: "a.pdf", text: "%PDF-1.7" })))).toContain("needs JavaScript");
    expect(errorOf(await request("/settings/connect/file", form({ personId: "me", platform: "SBI", pdf: "" })))).toBe("Choose a file first.");
    expect(errorOf(await request("/settings/connect/file", form({ personId: "me", platform: "SBI", pdf: "{" })))).toContain("didn't arrive whole");
  });

  it("is only for its owner", async () => {
    for (const path of ["/settings/connect", "/settings/connect/inbox/1"]) expect((await request(path, undefined, { AUTH_MODE: "access" } as never)).status).toBe(503);
    const res = await app.request("http://localhost/settings/connect/file", { method: "POST", headers: { host: "localhost", origin: "https://elsewhere.example" }, body: form({ personId: "me" }, HOLDINGS) }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" } as unknown as Env);
    expect(res.status).toBe(403);
  });

  it("starts one run however often it is asked", async () => {
    const create = vi.fn().mockResolvedValueOnce({ id: "x" }).mockRejectedValueOnce(new Error("instance.already_exists: already exists"));
    for (let i = 0; i < 2; i++) expect((await request("/settings/connect/run", { a: "1" }, { COLLECTOR: { create } } as never)).headers.get("location")).toBe("/settings/connect?started=1");
  });
});

describe("statements by email", () => {
  const mail = (from: string, subject: string, body: string, file?: { name: string; text: string }) => {
    const raw = [`From: ${from}`, "To: statements@example.test", `Subject: ${subject}`, "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b"', "", "--b", "Content-Type: text/plain", "", body, ...(file ? ["--b", `Content-Type: application/octet-stream; name="${file.name}"`, `Content-Disposition: attachment; filename="${file.name}"`, "Content-Transfer-Encoding: base64", "", Buffer.from(file.text).toString("base64")] : []), "--b--", ""].join("\r\n");
    return { raw: new Response(raw).body as ReadableStream<Uint8Array<ArrayBuffer>>, rawSize: raw.length, from, setReject: vi.fn() };
  };

  it("keeps a statement once, waiting, and counts nothing until it is added", async () => {
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    for (let i = 0; i < 2; i++) await handleEmail(mail("bank@example.test", "Your statement", "Attached", HOLDINGS), db);
    await handleEmail(mail("bank@example.test", "Offers", "Buy now", { name: "offer.png", text: "x" }), db);
    const [file, ...more] = await waitingFiles(db);
    expect([file!.fileName, file!.sender, more.length]).toEqual(["holdings.csv", "bank@example.test", 0]);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM manual_assets").first("n")).toBe(0);
    expect(await (await request(`/settings/connect/inbox/${file!.id}`)).text()).toBe(HOLDINGS.text);
    expect((await request("/settings/connect/file", form({ inboxId: String(file!.id), personId: "me", platform: "Zerodha", pdf: "" }))).headers.get("location")).toContain("added=1");
    expect(await waitingFiles(db)).toEqual([]);
    expect(await db.prepare("SELECT content, status FROM inbox_files").first()).toEqual({ content: null, status: "added" });
    // The same mail again is known.
    await handleEmail(mail("bank@example.test", "Your statement", "Attached", HOLDINGS), db);
    expect(await waitingFiles(db)).toEqual([]);
  });

  it("shows Gmail's code, but only from Gmail and only a link to Gmail", async () => {
    await handleEmail(mail("someone@example.test", "(#111111111) Forwarding", "https://evil.example/x"), db);
    expect(await (await request("/settings/connect")).text()).not.toContain("111111111");
    await handleEmail(mail("forwarding-noreply@google.com", "(#123456789) Gmail Forwarding Confirmation", "Click https://evil.example/ or https://mail-settings.google.com/mail/vf-abc"), db);
    const page = await (await request("/settings/connect")).text();
    expect(page).toContain("123456789");
    expect(page).toContain('href="https://mail-settings.google.com/mail/vf-abc"');
    expect(page).not.toContain("evil.example");
  });

  it("turns away a huge mail without reading it", async () => {
    const big = { ...mail("a@example.test", "x", "y"), rawSize: 20_000_000 };
    await handleEmail(big, db);
    expect(big.setReject).toHaveBeenCalled();
  });
});

describe("a broker's own answer", () => {
  const broker = (answers: Record<string, unknown>, tools: ToolOffered[] = []) => {
    const asked: { name: string; arguments?: Record<string, unknown> }[] = [];
    const client = { callTool: async (p: (typeof asked)[number]) => {
      asked.push(p);
      return { content: [{ type: "text", text: JSON.stringify(answers[p.name]) }] };
    }, tools: async () => tools, close: async () => undefined } as unknown as SourceClient;
    return { client, asked };
  };
  const row = { tradingsymbol: "EXAMPLE", exchange: "NSE", isin: SHARE, quantity: 10, t1_quantity: 0, average_price: 100, last_price: 200, pnl: 1000 };

  it("reads Zerodha's shares and Coin funds, whose symbol is their ISIN", async () => {
    const { client, asked } = broker({ portfolio: { data: [row], pagination: { total: 1 } }, mutual_funds: [{ folio: "1", fund: "Example Fund", tradingsymbol: "INF000A01001", quantity: 12.345, average_price: 10, last_price: 11 }] });
    const { holdings } = await readBroker("zerodha", client);
    expect(holdings.map((h) => [h.isin, h.units, h.kind, h.ticker])).toEqual([[SHARE, 10, "stock", "EXAMPLE.NS"], ["INF000A01001", 12.345, "mf", null]]);
    expect(asked.map((a) => [a.name, a.arguments?.mode])).toEqual([["portfolio", "holdings"], ["mutual_funds", "holdings"]]);
  });

  it("calls nothing but a tool that reads holdings", () => {
    const tool = (name: string, needs: string[] = [], readOnly: boolean | null = null) => ({ name, needs, readOnly });
    expect(findCalls([tool("get_holdings"), tool("place_order"), tool("sell_holdings"), tool("get_holdings_for", ["id"]), tool("holdings_sync", [], false), tool("get_mf_holdings", [], true)]).map((c) => c.name)).toEqual(["get_holdings", "get_mf_holdings"]);
  });

  it("never takes an answer it can't read for having sold everything", async () => {
    await expect(readBroker("fyers", broker({ get_holdings: { message: "try later" }, get_mutual_fund_holdings: [] }).client)).rejects.toThrow("no list of holdings");
    await expect(readBroker("fyers", broker({ get_holdings: [{ foo: 1, bar: "secret" }], get_mutual_fund_holdings: [] }).client)).rejects.toThrow(/aren't known: foo, bar$/);
    await expect(readBroker("upstox", broker({}, []).client)).rejects.toThrow("no way to read holdings");
    expect((await readBroker("fyers", broker({ get_holdings: { holdings: [] }, get_mutual_fund_holdings: { data: [] } }).client)).holdings).toEqual([]);
    expect(listsIn({ a: { result: '{"data":[{"x":1}]}' }, b: "text", c: [] })).toEqual([[{ x: 1 }]]);
    expect(listsIn({ a: "text" })).toBeNull();
    const apart = { stocks: [{ isin: SHARE, quantity: 1 }], mutual_funds: [{ isin: "INF000A01001", units: 2 }] };
    expect((await readBroker("upstox", broker({ get_holdings: apart }, [{ name: "get_holdings", needs: [], readOnly: true }]).client)).holdings.map((h) => h.units)).toEqual([1, 2]);
  });
});

describe("a sign-in that ended", () => {
  it("is the only one worth a reminder: never a broker nobody signed in to", async () => {
    await db.batch([
      db.prepare("INSERT INTO source_connections (source, redirect_url) VALUES ('groww', 'x'), ('upstox', 'x')"),
      db.prepare("INSERT INTO source_runs (source, run_date, status, started_at, finished_at) VALUES ('groww', '2026-12-01', 'ok', '2026-12-01', '2026-12-01'), ('groww', '2026-12-02', 'skipped', '2026-12-02', '2026-12-02')"),
    ]);
    expect((await listConnections(db)).filter((c) => c.ended).map((c) => c.source)).toEqual(["groww"]);
    const settings = await (await request("/settings")).text();
    expect([settings.includes("Groww"), settings.includes("Upstox")]).toEqual([true, false]);
  });
});

describe("share symbols", () => {
  const LIST = `SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE\nOTHER,Other Limited,EQ,01-JAN-2000,1,1,INE000B01009,1\nEXAMPLE,Example Company Limited,EQ,01-JAN-2000,1,1,${SHARE},1\n`;
  it("finds a share's symbol by its ISIN, for what is held only", async () => {
    expect([nseSymbolIn(LIST, SHARE), nseSymbolIn(LIST, "INE999Z01011")]).toEqual(["EXAMPLE", null]);
    expect([nseIsinIn(LIST, "example"), nseIsinIn(LIST, "OTHER"), nseIsinIn(LIST, "EXAM"), nseIsinIn(LIST, "SYMBOL")]).toEqual([SHARE, "INE000B01009", null, null]);
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    await request("/settings/connect/file", form({ personId: "me", platform: "Groww", pdf: "" }, { name: "g.csv", text: `Stock Name,ISIN,Quantity,Closing price\nExample Company,${SHARE},10,200` }));
    expect(await resolveTickers(db, async () => new Response(LIST))).toMatchObject({ ok: true, rows: 1 });
    expect(await db.prepare("SELECT symbol, name, ticker FROM instruments").first()).toEqual({ symbol: "EXAMPLE", name: "Example Company", ticker: "EXAMPLE.NS" });
  });
});
