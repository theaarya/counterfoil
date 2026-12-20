import { beforeEach, describe, expect, it } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { pickAlerts } from "../src/alerts/rules";
import { insuranceView, overInsuredLimit, premiumPerYearMinor } from "../src/analysis/insurance";
import { app } from "../src/app";
import { mergeDues, taxDues, upcomingDues } from "../src/dashboard/attention";
import { addDeposit, addGoldItem, addIou, addPolicy } from "../src/db/assets";
import { ensurePeople } from "../src/db/ingest";
import { assetsView, dataHealth, nextPremium, paymentsCsv, type AccountView } from "../src/db/queries";
import { taxPosition, type PersonTax, type TaxPosition } from "../src/db/tax";
import { istDate } from "../src/lib/dates";
import type { SourceClient } from "../src/sources/connection";
import { recordTools } from "../src/sources/pull";
import { depositValueMinor, interestBetweenMinor, type DepositTerms } from "../src/valuation/deposits";
import { createTestDb } from "./helpers/d1";

const people = [{ id: "me", displayName: "Me" }, { id: "parent1", displayName: "Parent 1" }];
const env = (db: D1Database) => ({ DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" }) as unknown as Env;
const post = (db: D1Database, path: string, fields: Record<string, string>) =>
  app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) }, env(db));
const get = (db: D1Database, path: string) => app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, env(db));
const said = (r: Response) => decodeURIComponent(r.headers.get("location") ?? "");

describe("correcting what was typed in", () => {
  let db: D1Database;
  beforeEach(async () => {
    db = createTestDb();
    await ensurePeople(db, people);
  });

  it("saves a deposit's corrected terms, keeps its number and note, and takes it off", async () => {
    const id = await addDeposit(db, { personId: "me", kind: "FD", institution: "Bank A", accountNumber: "000011112222", principal: 100_000, ratePct: 7, compounding: "quarterly", startDate: "2026-06-01", maturityDate: "2027-06-01", notes: "kept" });
    const terms = { id: String(id), personId: "parent1", kind: "FD", institution: "Bank A", principal: "150000", ratePct: "7.25", compounding: "quarterly", startDate: "2026-06-01", maturityDate: "2028-06-01" };
    expect(said(await post(db, "/wealth/typed/deposit", terms))).toBe("/wealth/assets?added=typed#saved");
    expect(await db.prepare("SELECT person_id AS p, principal_minor AS m, rate_pct AS r, maturity_date AS d, masked_number LIKE '%2222' AS n, notes FROM deposits").first()).toEqual({ p: "parent1", m: 15_000_000, r: 7.25, d: "2028-06-01", n: 1, notes: "kept" });
    expect(said(await post(db, "/wealth/typed/deposit", { ...terms, maturityDate: "2026-05-01" }))).toContain("must come after the start date");
    expect(said(await post(db, "/wealth/typed/deposit", { id: String(id), off: "1" }))).toBe("/wealth/assets?added=typed_off#saved");
    expect((await assetsView(db)).deposits).toEqual([]);
    expect(said(await post(db, "/wealth/typed/deposit", terms))).toContain("already taken off");
  });

  it("never touches what a linked source reports, nor another kind's row", async () => {
    const id = await addDeposit(db, { personId: "me", kind: "FD", institution: "Bank A", principal: 100_000, ratePct: 7, compounding: "quarterly", startDate: "2026-06-01", maturityDate: "2027-06-01" });
    await db.prepare("UPDATE deposits SET source = 'linked', external_id = 'x'").run();
    expect(said(await post(db, "/wealth/typed/deposit", { id: String(id), off: "1" }))).toContain("comes from a linked source");
    const policy = await addPolicy(db, { insurer: "Insurer", kind: "health", insured: ["me"] });
    await db.prepare("UPDATE policies SET source = 'linked', external_id = 'y'").run();
    expect(said(await post(db, "/wealth/typed/policy", { id: String(policy), insurer: "Other", kind: "health", insured: "parent1" }))).toContain("comes from a linked source");
    expect((await assetsView(db)).policies).toMatchObject([{ insurer: "Insurer", insured: "me" }]);
    const gold = await addGoldItem(db, { personId: "me", label: "Coin", weightG: 10, purity: 24 });
    expect(said(await post(db, "/wealth/typed/cash", { id: String(gold), off: "1" }))).toContain("already taken off");
    expect((await post(db, "/wealth/typed/own_balance", { id: "1", off: "1" })).status).toBe(404);
    expect(said(await post(db, "/wealth/typed/cash", { id: "x", off: "1" }))).toContain("error=");
  });

  it("takes a part payment off a loan, and settles it once all of it is back", async () => {
    const id = String(await addIou(db, { personId: "me", counterparty: "Friend", direction: "lent", principal: 10_000, startDate: "2026-06-01" }));
    const loan = { id, personId: "me", counterparty: "Friend", direction: "lent", principal: "10000", currency: "INR", startDate: "2026-06-01" };
    await post(db, "/wealth/typed/loan", { ...loan, paidBack: "4000", paidOn: "2026-07-01" });
    expect((await assetsView(db)).ious).toMatchObject([{ outstandingMinor: 600_000, status: "open" }]);
    await post(db, "/wealth/typed/loan", loan);
    expect((await assetsView(db)).ious).toMatchObject([{ outstandingMinor: 600_000, status: "open" }]);
    await post(db, "/wealth/typed/loan", { ...loan, paidBack: "6000" });
    expect((await assetsView(db)).ious).toMatchObject([{ outstandingMinor: 0, status: "settled" }]);
  });

  it("replaces who a policy covers", async () => {
    const id = await addPolicy(db, { insurer: "Insurer", kind: "health", cover: 500_000, premium: 20_000, premiumFrequency: "yearly", renewalDate: "2027-01-10", insured: ["me", "parent1"] });
    await post(db, "/wealth/typed/policy", { id: String(id), insurer: "Insurer", kind: "health", cover: "1000000", premium: "22000", premiumFrequency: "yearly", renewalDate: "2028-01-10", insured: "parent1" });
    expect((await assetsView(db)).policies).toMatchObject([{ coverMinor: 100_000_000, premiumMinor: 2_200_000, renewalDate: "2028-01-10", insured: "parent1" }]);
  });

  it("opens each typed entry into its own filled-in form under Other assets", async () => {
    await seedSampleData(db, istDate(new Date()));
    const html = await (await get(db, "/wealth/assets?person=all")).text();
    expect(html).toContain('action="/wealth/typed/cash"');
    expect(html).toMatch(/name="label"[^>]*value="Cash at home"/);
    expect(html).toMatch(/name="amount"[^>]*value="15000"/);
  });
});

describe("insurance in rupees", () => {
  const policy = (over: object) => ({ id: 1, insurer: "I", kind: "health", planName: null, coverMinor: 50_000_000, premiumMinor: 1_000_000, premiumFrequency: "yearly", renewalDate: null, insured: "me", ...over });
  it("adds up covers per person and premiums per year", () => {
    const v = insuranceView([policy({ insured: "me,parent1" }), policy({ id: 2, kind: "term", coverMinor: 100_000_000, premiumMinor: 300_000, premiumFrequency: "quarterly" }), policy({ id: 3, kind: "life", coverMinor: null, premiumMinor: 9_000_000, premiumFrequency: "single" })], people);
    expect(v.people).toEqual([
      { id: "me", name: "Me", health: { policies: 1, coverMinor: 50_000_000 }, life: { policies: 2, coverMinor: 100_000_000 } },
      { id: "parent1", name: "Parent 1", health: { policies: 1, coverMinor: 50_000_000 }, life: { policies: 0, coverMinor: 0 } },
    ]);
    expect(v.premiumsMinor).toBe(1_000_000 + 4 * 300_000);
    expect(v.shared).toBe(true);
    expect(premiumPerYearMinor({ premiumMinor: 500, premiumFrequency: null })).toBe(500);
  });

  it("moves a typed premium to its next date once the grace is over", () => {
    const due = (renewalDate: string | null, premiumFrequency: string | null, today: string, source = "manual") => nextPremium({ renewalDate, premiumFrequency, source }, today);
    expect(due("2027-02-08", "half_yearly", "2027-03-10")).toBe("2027-02-08");
    expect(due("2027-02-08", "half_yearly", "2027-03-11")).toBe("2027-08-08");
    expect(due("2025-08-31", "half_yearly", "2026-08-01")).toBe("2026-08-31");
    expect(due("2024-02-29", "yearly", "2026-12-19")).toBe("2027-02-28");
    expect(due("2026-01-01", "single", "2026-12-19")).toBe("2026-01-01");
    expect(due("2026-01-01", "yearly", "2026-12-19", "linked")).toBe("2026-01-01");
    expect(due(null, "yearly", "2026-12-19")).toBeNull();
  });

  it("finds money past ₹5 lakh per person per bank, savings and deposits together", () => {
    const account = (platform: string, balance: number, owners: [string, number][]): AccountView => ({ id: platform, label: platform, platform, kind: "bank", source: "linked", maskedNumber: null, currency: "INR", owners: owners.map(([personId, share]) => ({ personId, share })), balanceInrPaise: balance, balanceDate: null });
    const fd = (institution: string, principalMinor: number, maturityDate = "2028-01-01") => ({ id: 1, personId: "me", kind: "FD", institution, maskedNumber: null, principalMinor, installmentMinor: null, ratePct: 0, compounding: "yearly", startDate: "2026-01-01", maturityDate, status: "active" });
    const accounts = [account("HDFC", 30_000_000, [["me", 1]]), account("SBI", 80_000_000, [["me", 0.5], ["parent1", 0.5]])];
    expect(overInsuredLimit(accounts, [fd("HDFC Bank", 25_000_000), fd("Post Office", 90_000_000), fd("HDFC Bank", 90_000_000, "2026-05-01")], "2026-12-19", null)).toEqual([{ personId: "me", bank: "HDFC", minor: 55_000_000 }]);
    expect(overInsuredLimit(accounts, [fd("HDFC Bank", 25_000_000)], "2026-12-19", "parent1")).toEqual([]);
    expect(overInsuredLimit(accounts, [fd("HDFC Bank", 20_000_000)], "2026-12-19", null)).toEqual([]);
  });
});

describe("interest building up in deposits", () => {
  const fd: DepositTerms = { kind: "FD", principalMinor: 10_000_000, installmentMinor: null, ratePct: 8, compounding: "yearly", startDate: "2025-04-01", maturityDate: "2028-04-01" };
  it("counts a year's share of it, not the money put in", () => {
    expect(interestBetweenMinor(fd, "2025-04-01", "2026-04-01")).toBe(800_000);
    expect(interestBetweenMinor(fd, "2026-04-01", "2027-04-01")).toBe(864_000);
    expect(interestBetweenMinor({ ...fd, paysOut: 1 }, "2025-04-01", "2026-04-01")).toBe(0);
    expect(interestBetweenMinor(fd, "2029-04-01", "2030-04-01")).toBe(0);
    const rd: DepositTerms = { kind: "RD", principalMinor: null, installmentMinor: 100_000, ratePct: 6, compounding: "quarterly", startDate: "2026-01-10", maturityDate: "2027-01-10" };
    const all = interestBetweenMinor(rd, "2026-01-01", "2027-12-31");
    expect(all).toBe(depositValueMinor(rd, "2027-01-10") - 12 * 100_000);
    expect(all).toBeGreaterThan(0);
    expect(interestBetweenMinor(rd, "2026-01-01", "2026-04-01") + interestBetweenMinor(rd, "2026-04-01", "2027-12-31")).toBe(all);
  });

  it("goes into the year's other income", async () => {
    const db = createTestDb();
    await ensurePeople(db, people);
    await addDeposit(db, { personId: "parent1", kind: "FD", institution: "Bank", principal: 100_000, ratePct: 8, compounding: "yearly", startDate: "2026-04-01", maturityDate: "2028-04-01" });
    const parent1 = (await taxPosition(db, "2026-12-19")).people.find((p) => p.id === "parent1")!;
    expect(parent1.depositInterest).toBeCloseTo(8_000, -2);
    expect(parent1.gross.other).toBe(parent1.depositInterest);
    expect((await taxPosition(db, "2026-12-19")).people.find((p) => p.id === "me")!.depositInterest).toBe(0);
  });
});

describe("tax dates in the calendar", () => {
  const person = (over: object): PersonTax =>
    ({ id: "me", name: "Me", minor: false, regime: "new", age: 30, basis: "presumptive_professional", income: { normal: 900_000, stcgEquity: 0, ltcgEquity: 0, ltcgOther: 0, vda: 0 }, gross: { businessDigital: 0, businessOther: 0 }, paid: { tds: 0, advance: 0 }, advance: { required: true, next: { date: "2027-03-15", byThen: 12_345 } }, ...over }) as unknown as PersonTax;
  const position = (...list: PersonTax[]) => ({ people: list }) as TaxPosition;
  it("lists advance tax and the return, by kind of income", () => {
    const dues = taxDues(position(person({}), person({ id: "parent2", basis: "salary", advance: { required: false, next: null } })), "2026-12-19", 366);
    expect(dues.map((d) => [d.id, d.date, d.amount])).toEqual([["adv-me", "2027-03-15", "₹12,345"], ["itr-me", "2027-08-31", null], ["itr-parent2", "2027-07-31", null]]);
    expect(taxDues(position(person({})), "2026-12-19", 30)).toEqual([]);
    expect(taxDues(null, "2026-12-19", 366)).toEqual([]);
  });

  it("asks no return of someone under the exemption, unless tax was paid, nor of a minor", () => {
    const low = { advance: { required: false, next: null }, income: { normal: 240_000, stcgEquity: 0, ltcgEquity: 0, ltcgOther: 0, vda: 0 } };
    expect(taxDues(position(person(low), person({ ...low, minor: true, paid: { tds: 10, advance: 0 } })), "2026-12-19", 366)).toEqual([]);
    expect(taxDues(position(person({ ...low, paid: { tds: 500, advance: 0 } })), "2027-08-31", 366).map((d) => d.date)).toEqual(["2027-08-31"]);
    expect(taxDues(position(person({ ...low, paid: { tds: 500, advance: 0 } })), "2027-09-01", 366).map((d) => d.date)).toEqual(["2028-08-31"]);
  });

  it("sits between the other dues by date", async () => {
    const db = createTestDb();
    await ensurePeople(db, people);
    await addPolicy(db, { insurer: "I", kind: "term", premium: 1_000, renewalDate: "2027-05-01", insured: ["me"] });
    const merged = mergeDues(upcomingDues(await assetsView(db), (id) => id, "2026-12-19", 366), taxDues(position(person({})), "2026-12-19", 366));
    expect(merged.map((d) => d.kind)).toEqual(["tax", "policy", "tax"]);
  });
});

describe("what a connector offers", () => {
  it("remembers its tools, and names one it added", async () => {
    const db = createTestDb();
    let names = ["networth_snapshot", "networth_holdings"];
    const mcp = { toolNames: async () => names } as unknown as SourceClient;
    await recordTools(db, "indmoney", mcp, "2026-12-19");
    expect((await dataHealth(db)).newTools).toEqual([]);
    names = [...names, "us_orders", "bad name <b>"];
    await recordTools(db, "indmoney", mcp, "2026-12-25");
    await recordTools(db, "indmoney", mcp, "2026-12-26");
    expect((await dataHealth(db)).newTools).toEqual([{ source: "indmoney", name: "us_orders", since: "2026-12-25" }]);
    await recordTools(db, "indmoney", { toolNames: async () => Promise.reject(new Error("down")) } as unknown as SourceClient, "2026-12-27");
    expect((await dataHealth(db)).newTools).toHaveLength(1);
  });
});

describe("a night that fails", () => {
  const base = { today: "2026-12-19", dues: [], words: [], moves: [], week: null, off: [], dueDays: 30, needs: null };
  const broker = { source: "indmoney", label: "INDmoney", detail: "access expired: reconnect INDmoney under Data" };
  it("says a sign-in ran out, once a week while it lasts", () => {
    const { alerts } = pickAlerts({ ...base, failed: [broker, { source: "valuation", label: "Valuation", detail: null }], state: new Map() });
    expect(alerts.map((a) => [a.message.title, a.message.url])).toEqual([["INDmoney needs signing in again", "/settings#connections"], ["Valuation could not be read last night", "/settings/data#src-valuation"]]);
    expect(pickAlerts({ ...base, failed: [broker], state: new Map([["sent:failed:indmoney", "2026-12-15"]]) }).alerts).toEqual([]);
    expect(pickAlerts({ ...base, failed: [broker], state: new Map([["sent:failed:indmoney", "2026-12-12"]]) }).alerts).toHaveLength(1);
  });
});

describe("on paper and in a file", () => {
  it("lists every row of the year, safe to open in a spreadsheet", async () => {
    const db = createTestDb();
    await ensurePeople(db, people);
    await db.prepare("INSERT INTO accounts (id, label, platform, kind, source, currency) VALUES ('b', 'Bank \"One\"', 'B', 'bank', 'linked', 'INR')").run();
    await db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES ('b', 'me', 1)").run();
    const add = (key: string, date: string, narration: string, minor: number) =>
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, narration, category, source, source_ref, dedupe_key) VALUES ('b', ?, ?, ?, 'Food', 'linked', ?, ?)").bind(date, minor, narration, key, key).run();
    await add("1", "2026-04-02", "=SUM(A1)", -12_345);
    await add("2", "2026-05-02", "Shop, the \"big\" one", 5_000);
    await add("3", "2026-03-31", "Last year", -1);
    expect((await paymentsCsv(db, "2026-04-01", "2027-03-31", null)).split("\n")).toEqual([
      "Date,Account,Payee,Amount,Currency,Tag,Note,Not counted",
      `2026-04-02,"Bank ""One""","'=SUM(A1)",-123.45,INR,"Food","",`,
      `2026-05-02,"Bank ""One""","Shop, the ""big"" one",50.00,INR,"Food","",`,
    ]);
    expect((await paymentsCsv(db, "2026-04-01", "2027-03-31", "parent1")).split("\n")).toHaveLength(1);
    const file = await get(db, "/cash/payments.csv?year=2025");
    expect(file.headers.get("content-disposition")).toContain("payments-2025-26.csv");
    expect(await file.text()).toContain("Last year");
  });

  it("puts the whole family on the sheet, and the new pieces on the pages", async () => {
    const db = createTestDb();
    await seedSampleData(db, istDate(new Date()));
    const sheet = await (await get(db, "/wealth/sheet")).text();
    for (const text of ["Family sheet", "Sample Bank", "Sample Health Insurer", "Friend A", "Necklace (sample)", "Print or save as PDF"]) expect(sheet).toContain(text);
    const wealth = await (await get(db, "/wealth/insurance?person=all")).text();
    expect(wealth).toContain("Covered for");
    expect(wealth).toContain('action="/wealth/typed/policy"');
    const cash = await (await get(db, "/cash/coming?person=all")).text();
    expect(cash).toContain("File the tax return");
  });
});
