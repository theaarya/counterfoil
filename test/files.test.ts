import { beforeEach, describe, expect, it } from "vitest";
import { addFile, brokerName, parsePdfRead, personNamed } from "../src/db/files";
import { storeSnapshot } from "../src/db/holdings";
import { ensurePeople } from "../src/db/ingest";
import { type CasFile, keepOfCas } from "../src/importers/cas-shape";
import { parseHoldingsGrid } from "../src/importers/holdings";
import { istDate } from "../src/lib/dates";
import { valuePortfolio } from "../src/valuation/run";
import { createTestDb } from "./helpers/d1";

// Files as people get them, with made-up companies, funds and amounts.

// Holdings files carry no date, so they count from the day they are added.
const TODAY = istDate(new Date());
let db: D1Database;
let n = 0;
const add = (content: string, platform = "Zerodha", currency: "INR" | "USD" = "INR", personId = "me") =>
  addFile(db, { file: { content: new TextEncoder().encode(content) }, sha256: `s${n++}`, personId, platform, currency, fetcher: async () => new Response(NSE_LIST) });
const addPdf = (pdf: CasFile, personId = "me") => addFile(db, { file: { pdf: parsePdfRead(JSON.stringify(pdf)) }, sha256: `s${n++}`, personId, platform: "", currency: "INR" });
const worth = async () => {
  await valuePortfolio(db, TODAY);
  return (await db.prepare("SELECT SUM(value_inr_paise) AS v FROM holdings_daily WHERE as_of = ?").bind(TODAY).first<number>("v")) ?? 0;
};
const active = async () =>
  (await db.prepare("SELECT i.isin, i.symbol, i.kind, i.ticker, m.quantity AS units, m.cost_minor AS cost, a.platform FROM manual_assets m JOIN instruments i ON i.id = m.instrument_id JOIN accounts a ON a.id = m.account_id WHERE m.status = 'active' ORDER BY i.symbol, a.platform").all<Record<string, unknown>>()).results;

const SHARE = "INE000A01001";
const NSE_LIST = `SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE\nEXAMPLE,Example Company Limited,EQ,01-JAN-2000,1,1,${SHARE},1\n`;
const FUND = "INF000A01001";
const cas = (over: Partial<CasFile> = {}): CasFile => ({ kind: "cas", to: "2026-11-30", funds: [], demats: [], notes: 0, ...over });
const fund = (over: Partial<CasFile["funds"][number]> = {}): CasFile["funds"][number] => ({
  folio: "1234/5", isin: FUND, name: "Example Fund Direct Growth", open: 0, units: 150, nav: 12, cost: 1500, trades: [{ date: "2026-01-05", units: 100, amount: 1000, nav: 10 }, { date: "2026-06-05", units: 50, amount: 500, nav: 10 }], ...over,
});
const demat = (units = 10): CasFile["demats"][number] => ({ broker: "ZERODHA BROKING LIMITED", last4: "4321", holdings: [{ isin: SHARE, name: "EXAMPLE COMPANY LIMITED", units, price: 200, cost: null }] });

beforeEach(async () => {
  db = createTestDb();
  await ensurePeople(db, [{ id: "me", displayName: "Me" }, { id: "mum", displayName: "Mum" }]);
});

describe("a holdings file", () => {
  it.each([
    ["Zerodha's sheet, with units given as security", `Client ID,XX\n\nSymbol,ISIN,Sector,Quantity Available,Quantity Discrepant,Quantity Long Term,Quantity Pledged (Margin),Quantity Pledged (Loan),Average Price,Previous Closing Price,Unrealized P&L\nEXAMPLE,${SHARE},Tech,8,0,5,2,0,100,200,1000`, "EXAMPLE.NS"],
    ["Groww's sheet", `Name,Someone\nStock Name,ISIN,Quantity,Average buy price,Buy value,Closing price,Closing value,Unrealised P&L\nExample Company,${SHARE},10,100,1000,200,2000,1000`, null],
    ["a bare one", `Instrument,Qty.,Avg. cost,LTP,Invested,Cur. val,P&L\nEXAMPLE,10,100,200,1000,2000,1000`, "EXAMPLE.NS"],
  ])("reads %s", async (_, text, ticker) => {
    const { said } = await add(text);
    expect(said[0]).toBe("Zerodha: 1 holding.");
    expect((await active()).map((h) => [h.units, h.cost, h.ticker, h.kind])).toEqual([[10, 100_000, ticker, "stock"]]);
    expect(await worth()).toBe(200_000);
  });

  it("closes what a newer file no longer lists, and says so", async () => {
    await add(`ISIN,Quantity,LTP\n${SHARE},10,200\nINE000B01009,5,10`);
    const { said } = await add(`ISIN,Quantity,LTP\n${SHARE},12,200`);
    expect(said[0]).toBe("Zerodha: 1 holding, 1 no longer held.");
    expect((await active()).map((h) => h.units)).toEqual([12]);
  });

  it("takes US shares in dollars, with every decimal", async () => {
    await add("Ticker,Name,Shares,Average Cost,Current Price\nMSFT,Microsoft Corp,0.123456,400,500", "Vested", "USD");
    expect(await active()).toMatchObject([{ symbol: "MSFT", units: 0.123456, cost: 4938, ticker: "MSFT", platform: "Vested" }]);
  });

  it("won't guess: a fund without its ISIN, a file it doesn't know, no name for the broker, nobody chosen", async () => {
    await expect(add("Scheme Name,Units,Invested Value,Current Value\nExample Fund Direct Growth,10,100,120", "Groww")).rejects.toThrow("Add your CAS instead");
    await expect(add("Colour,Size\nRed,4")).rejects.toThrow("wasn't recognised");
    await expect(add(`ISIN,Quantity\n${SHARE},1`, "")).rejects.toThrow("Say which broker");
    await expect(add(`ISIN,Quantity\n${SHARE},1`, "Zerodha", "INR", "nobody")).rejects.toThrow("Choose whose");
  });

  it("tells units apart from units already in the total by the row's own gain", () => {
    const read = (gain: number) => parseHoldingsGrid([["ISIN", "quantity", "t1 quantity", "average price", "last price", "pnl"], [SHARE, "10", "5", "100", "110", String(gain)]], "INR").holdings[0]!.units;
    expect([read(150), read(100)]).toEqual([15, 10]);
  });
});

describe("a trades file", () => {
  const ORDERS = `Name,Someone\nStock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Exchange Order Id,Execution date and time,Order status\nExample,EXAMPLE,${SHARE},BUY,10,1000,NSE,1,01-01-2026 10:05 AM,Executed\nExample,EXAMPLE,${SHARE},BUY,5,600,NSE,2,02-01-2026 10:05 AM,Cancelled\nExample,EXAMPLE,${SHARE},SELL,4,800,NSE,3,03-02-2026 10:05 AM,Executed`;
  it("keeps the orders that went through, once, and takes over from a snapshot of the same broker", async () => {
    await addPdf(cas({ demats: [demat(6)] }));
    expect((await add(ORDERS)).said).toEqual(["Zerodha 4321: 2 trades added, 2026-01-01 to 2026-02-03.", "1 holding now counted from its trades."]);
    expect(await active()).toEqual([]);
    expect((await add(ORDERS)).said[0]).toContain("0 trades added, 2 already here");
    expect(await db.prepare("SELECT SUM(quantity_open) AS q FROM lots").first("q")).toBe(6);
    // And the next statement of the same demat doesn't count them again.
    expect((await addPdf(cas({ demats: [demat(6)] }))).said.join(" ")).toContain("Already counted from another place");
    expect(await worth()).toBe(6 * 200_00);
  });
});

describe("a consolidated statement", () => {
  it("brings funds as trades and shares as holdings, and the same file again changes nothing", async () => {
    const file = cas({ funds: [fund()], demats: [demat()] });
    const { said } = await addPdf(file);
    expect(said[0]).toContain("Mutual funds: 2 buys and sales added");
    expect(await db.prepare("SELECT SUM(quantity_open) AS q, SUM(quantity_open * cost_per_unit) AS c FROM lots").first()).toEqual({ q: 150, c: 150_000 });
    expect((await active()).map((h) => [h.isin, h.platform])).toEqual([[SHARE, "Zerodha"]]);
    const before = await worth();
    await addPdf(file);
    expect(await worth()).toBe(before);
  });

  it("carries on from an earlier statement, and says when there is a gap", async () => {
    await addPdf(cas({ funds: [fund()] }));
    const next = (open: number) => cas({ to: "2026-12-05", funds: [fund({ open, units: open + 10, trades: [{ date: "2026-12-01", units: 10, amount: 130, nav: 13 }] })] });
    expect((await addPdf(next(150))).said.join(" ")).not.toContain("differ");
    expect(await db.prepare("SELECT SUM(quantity_open) AS q FROM lots").first("q")).toBe(160);
    expect((await addPdf({ ...next(300), to: "2026-12-06" })).said.join(" ")).toContain("Units differ from the trades here for Example Fund");
  });

  it("keeps a fund as it stands when its history isn't all there, two folios as one", async () => {
    const { said } = await addPdf(cas({ funds: [fund({ open: 50, units: 60, trades: [{ date: "2026-11-01", units: 10, amount: 120, nav: 12 }], cost: 600 }), fund({ folio: "9", open: 40, units: 40, trades: [], cost: 400 })] }));
    expect(said.join(" ")).toContain("add a Detailed statement");
    expect((await active()).map((h) => [h.units, h.cost, h.kind])).toEqual([[100, 100_000, "mf"]]);
  });

  it("never counts one holding twice, whichever came first", async () => {
    await addPdf(cas({ demats: [demat()] }));
    const live = { account: { id: "zerodha", kind: "demat" as const, platform: "Zerodha", label: "Zerodha", source: "linked" as const, owners: [{ personId: "me", share: 1 }], ownersIfNew: true }, asOf: TODAY, source: "zerodha", live: true, whole: true, holdings: parseHoldingsGrid([["isin", "symbol", "quantity", "last price"], [SHARE, "EXAMPLE", "10", "200"]], "INR").holdings };
    await storeSnapshot(db, live);
    expect(await worth()).toBe(200_000);
    expect((await addPdf(cas({ demats: [demat()] }))).said.join(" ")).toContain("not added again");
    expect(await worth()).toBe(200_000);
    // Somebody else's holding of the same share is their own.
    await addPdf(cas({ demats: [demat()] }), "mum");
    expect(await worth()).toBe(400_000);
  });

  it("drops who it is about on the device, and reads the reader's own words", () => {
    const kept = keepOfCas({
      statement_period: { from: "01-Jan-2026", to: "30-Nov-2026" }, investor_info: { name: "Someone", email: "someone@example.test" }, parse_warnings: ["x"],
      folios: [{ folio: "1234 / 5", PAN: "ABCDE1234F", schemes: [{ scheme: "Example Fund", isin: FUND, open: "0", close: "10.5", valuation: { nav: "12.1", cost: "100", value: "127.05" }, transactions: [{ date: "2026-01-05", units: "10.5", amount: "100", nav: "9.52" }, { date: "2026-01-05", units: null, amount: "0.01", nav: null }] }] }],
      accounts: [{ name: "ZERODHA BROKING LIMITED", dp_id: "12081600", client_id: "00004321", owners: [{ PAN: "ABCDE1234F" }], equities: [{ isin: SHARE, name: "EXAMPLE", num_shares: "5", price: "10" }], mutual_funds: [], bonds: [] }],
    });
    expect(kept.to).toBe("2026-11-30");
    expect(kept.funds[0]).toMatchObject({ folio: "1234/5", units: 10.5, trades: [{ units: 10.5, amount: 100 }] });
    expect(kept.demats[0]).toMatchObject({ last4: "4321", holdings: [{ units: 5, price: 10 }] });
    expect(JSON.stringify(kept)).not.toMatch(/ABCDE1234F|Someone|someone@/);
    expect(() => parsePdfRead('{"kind":"cas"}')).toThrow("didn't arrive whole");
  });
});

describe("a bank statement", () => {
  const text = (last: string) => `Account No : 00001234${last}\nDate,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/12/26,UPI-SHOP,100.00,,900.00\n02/12/26,SALARY,,500.00,1400.00`;
  it("finds its own account by the last digits, and starts another for other digits", async () => {
    expect((await add(text("5678"), "HDFC Bank")).said[0]).toBe("HDFC 5678: 2 payments added, 2026-12-01 to 2026-12-02.");
    expect((await add(text("5678"), "HDFC")).said[0]).toContain("0 payments added, 2 already here");
    await add(text("9999"), "HDFC");
    expect((await db.prepare("SELECT masked_number AS m FROM accounts ORDER BY m").all<{ m: string }>()).results.map((r) => r.m)).toEqual(["XXXX5678", "XXXX9999"]);
    await expect(add(text("1"), "")).rejects.toThrow("Say which bank");
  });
});

describe("records that disagree", () => {
  const trades = (rows: string[], isin = SHARE) => `Stock name,Symbol,ISIN,Type,Quantity,Value,Exchange,Execution date and time,Order status\n${rows.map((r) => `Example,EXAMPLE,${isin},${r},NSE,05-01-2026 10:00 AM,Executed`).join("\n")}`;
  const units = async () =>
    (await db.prepare("SELECT SUM(u) AS u FROM (SELECT quantity_open AS u FROM lots UNION ALL SELECT quantity FROM manual_assets WHERE kind = 'fixed_holding' AND status = 'active')").first<number>("u")) ?? 0;
  const list = (n: number, isin = SHARE) => `ISIN,Quantity,LTP\n${isin},${n},200`;

  it("counts a fund once, whichever of a broker's list and a CAS came first and whatever units they give", async () => {
    await add(list(100, FUND), "Groww");
    expect((await addPdf(cas({ funds: [fund()] }))).said.join(" ")).toContain("units are different from before");
    expect(await units()).toBe(150);
    expect((await add(list(100, FUND), "Groww")).said.join(" ")).toContain("units there are different");
    expect(await units()).toBe(150);
  });

  it("keeps a list of holdings when the trades behind it aren't all there", async () => {
    await add(list(100), "Groww");
    await expect(add(trades(["BUY,10,1000"]), "Groww")).rejects.toThrow("so some are missing");
    expect(await units()).toBe(100);
    expect((await add(trades(["BUY,100,10000", "SELL,40,5000"]), "Groww")).said.join(" ")).toContain("now counted from its trades");
    expect(await units()).toBe(60);
  });

  it("keeps the shares when the same broker's funds come in a file of their own, and ignores an older statement", async () => {
    await add(list(10), "Groww");
    await add(list(5, FUND), "Groww");
    expect(await units()).toBe(15);
    await addPdf(cas({ demats: [demat(12)] }));
    const older = await addPdf(cas({ to: "2026-10-31", demats: [demat(7)] }));
    expect(older.said).toEqual(["Zerodha 4321: a newer list is already here, so this one changed nothing."]);
    expect(await units()).toBe(27);
  });

  it("counts two real accounts as two: at two brokers, or two numbers at one, again and again", async () => {
    await add(list(10), "Groww");
    await add(list(10), "Upstox");
    expect(await units()).toBe(20);
    const both = cas({ demats: [demat(10), { ...demat(25), last4: "8765" }] });
    await addPdf(both);
    expect(await units()).toBe(55);
    await addPdf(both);
    expect(await units()).toBe(55);
  });

  it("knows a share given by symbol alone, and leaves out a total and what it can't look up", async () => {
    const { said } = await add("Instrument,Qty.,LTP,Cur. val\nEXAMPLE,10,200,2000\nNOTLISTED,5,1,5\nTotal,15,,2005", "Someplace");
    expect(said.join(" ")).toContain("Left out, as no share on the NSE goes by that name: NOTLISTED");
    await addPdf(cas({ demats: [demat(10)] }));
    expect(await units()).toBe(10);
  });

  it("makes nobody new for a file that can't be read", async () => {
    const as = (content: string) => addFile(db, { file: { content: new TextEncoder().encode(content) }, sha256: `p${n++}`, personId: "", newPerson: "Asha", platform: "Groww", currency: "INR" });
    await expect(as("nothing,here\n1,2")).rejects.toThrow("wasn't recognised");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM people").first("n")).toBe(2);
    await as(list(1));
    expect(await db.prepare("SELECT COUNT(*) AS n FROM people").first("n")).toBe(3);
  });

  it("asks which account a statement is for when it doesn't say", async () => {
    const bare = "Date,Narration,Debit,Credit,Balance\n01/12/26,SHOP,100,,900\n02/12/26,PAY,,500,1400";
    await expect(add(bare, "HDFC Bank")).rejects.toThrow('like "HDFC 1234"');
    expect((await add(bare, "HDFC Bank 7001")).said[0]).toContain("HDFC 7001: 2 payments added");
  });
});

describe("names", () => {
  it("knows a broker by its registered name", () => {
    expect(["ZERODHA BROKING LIMITED", "NEXTBILLION TECHNOLOGY PRIVATE LIMITED", "ANGEL ONE LIMITED", "ICICI BANK LIMITED", "SOMEPLACE SECURITIES LTD", "Zerodha"].map(brokerName)).toEqual(["Zerodha", "Groww", "Angel One", "ICICI Direct", "Someplace", "Zerodha"]);
  });
  it("adds a person once", async () => {
    expect([await personNamed(db, "Asha Rao"), await personNamed(db, "asha rao")]).toEqual(["asha-rao", "asha-rao"]);
    expect(await personNamed(createTestDb(), "Asha")).toBe("me");
  });
});
