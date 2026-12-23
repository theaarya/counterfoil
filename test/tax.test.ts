import { describe, expect, it } from "vitest";
import { cards, type AdviceFacts } from "../src/analysis/advice";
import { advanceTaxPlan, ageAtYearEnd, minorInYear, NO_GROSS, NO_INCOME, oldRegimeDeductions, payerKey, roomFor, slabIncome, stillToCome, taxFor, taxIfSold, taxYearOf } from "../src/analysis/tax";
import { app } from "../src/app";
import { addTaxEntry, saleOf, savePayers, taxPosition, taxSheet } from "../src/db/tax";
import { assetClassForCategory, taxClassForCategory } from "../src/prices/sources";
import { createTestDb } from "./helpers/d1";

const newRegime = { regime: "new" as const, age: 40 };

describe("income by head", () => {
  it("takes the standard deduction off salary, half of professional receipts, 6% or 8% of business receipts and 30% off rent", () => {
    const g = { ...NO_GROSS, salary: 900_000, professional: 2_000_000, businessDigital: 100_000, businessOther: 100_000, rent: 200_000, other: 10_000 };
    expect(slabIncome(g, "new")).toMatchObject({ salary: 825_000, professional: 1_000_000, business: 14_000, rent: 140_000, other: 10_000, total: 1_989_000, booksNeeded: false });
    expect(slabIncome(g, "old").salary).toBe(850_000);
    // Past the presumptive limits the whole receipts count, and books are needed.
    expect(slabIncome({ ...NO_GROSS, professional: 8_000_000 }, "new")).toMatchObject({ professional: 8_000_000, booksNeeded: true });
    // Business turnover of ₹2.5 crore stays presumptive only when cash is at most 5%.
    expect(slabIncome({ ...NO_GROSS, businessDigital: 24_000_000, businessOther: 1_000_000 }, "new")).toMatchObject({ business: 1_440_000 + 80_000, booksNeeded: false });
    expect(slabIncome({ ...NO_GROSS, businessDigital: 20_000_000, businessOther: 5_000_000 }, "new")).toMatchObject({ business: 25_000_000, booksNeeded: true });
  });

  it("caps old-regime deductions, with higher caps for seniors", () => {
    expect(oldRegimeDeductions({ ded_80c: 200_000, ded_nps: 80_000, ded_health: 40_000, ded_interest: 15_000 }, 40, false)).toBe(150_000 + 50_000 + 25_000 + 10_000);
    // HRA is typed as the exempt part of it, so it has no cap; interest on a home you live in stops at ₹2 lakh.
    expect(oldRegimeDeductions({ ded_hra: 240_000, ded_home_loan: 310_000 }, 40, false)).toBe(240_000 + 200_000);
    expect(oldRegimeDeductions({ ded_health: 40_000, ded_interest: 15_000, ded_health_parents: 60_000 }, 65, true)).toBe(40_000 + 15_000 + 50_000);
  });

  it("taxes crypto gains at 30% flat, with no basic exemption and no rebate", () => {
    expect(taxFor({ ...NO_INCOME, vda: 100_000 }, newRegime).total).toBeCloseTo(31_200, 6);
    // Slab income under ₹12L is rebated to nil; the crypto tax stays.
    expect(taxFor({ ...NO_INCOME, normal: 500_000, vda: 100_000 }, newRegime)).toMatchObject({ slabTax: 5_000, rebate: 5_000 });
    expect(taxFor({ ...NO_INCOME, normal: 500_000, vda: 100_000 }, newRegime).total).toBeCloseTo(31_200, 6);
  });
});

describe("dates", () => {
  it("asks presumptive income for one instalment by 15 March and others for four", () => {
    expect(advanceTaxPlan(100_000, 0, true, "2026-12-13")).toEqual({ required: true, next: { date: "2027-03-15", byThen: 100_000 } });
    expect(advanceTaxPlan(100_000, 20_000, false, "2026-12-13")).toEqual({ required: true, next: { date: "2026-12-15", byThen: 55_000 } });
    expect(advanceTaxPlan(9_000, 0, false, "2026-12-13")).toEqual({ required: false, next: null });
    expect(advanceTaxPlan(100_000, 0, true, "2027-03-20").next).toBeNull();
    // A resident 60 or over with no business income pays none in advance.
    expect(advanceTaxPlan(100_000, 0, false, "2026-12-13", true).required).toBe(false);
  });

  it("knows a May 2012 birthday is a minor all of 2026-27 and 14 on 31 March", () => {
    const year = taxYearOf("2026-12-13");
    expect(minorInYear(2012, 5, year)).toBe(true);
    expect(minorInYear(2008, 3, year)).toBe(false);
    expect(ageAtYearEnd(2012, 5, year)).toBe(14);
    expect(ageAtYearEnd(1972, null, year)).toBe(55);
  });
});

describe("tax position", () => {
  const seeded = async () => {
    const db = createTestDb();
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name, birth_year, tax_regime, income_basis) VALUES ('me', 'Me', 1990, 'new', 'none')"),
      db.prepare("INSERT INTO people (id, display_name, birth_year, is_parent) VALUES ('parent1', 'Parent 1', 1972, 1)"),
      db.prepare("INSERT INTO people (id, display_name, birth_year, is_parent) VALUES ('parent2', 'Parent 2', 1970, 1)"),
      db.prepare("INSERT INTO people (id, display_name, birth_year, birth_month) VALUES ('sibling', 'Sibling', 2012, 5)"),
    ]);
    await addTaxEntry(db, { personId: "me", kind: "professional", amount: 3_600_000 }, "2026-12-13");
    await addTaxEntry(db, { personId: "me", kind: "ded_80c", amount: 200_000 }, "2026-12-13");
    await addTaxEntry(db, { personId: "me", kind: "advance", amount: 20_000, paidOn: "2026-12-01" }, "2026-12-13");
    await addTaxEntry(db, { personId: "parent1", kind: "business", amount: 300_000, digitalShare: 50, label: "Shop sales" }, "2026-12-13");
    await addTaxEntry(db, { personId: "sibling", kind: "other", amount: 50_000 }, "2026-12-13");
    return db;
  };

  it("works out each person under both regimes, clubs the minor's income with the parent who earns more, and plans advance tax", async () => {
    const { people } = await taxPosition(await seeded(), "2026-12-13", "roles");
    const by = Object.fromEntries(people.map((p) => [p.id, p]));
    // ₹36L receipts × 50% = ₹18L; new regime 20k + 40k + 60k + 40k, plus 4% cess.
    expect(by.me!.taxNew.total).toBeCloseTo(166_400, 6);
    // Old regime: ₹18L less ₹1.5L (capped 80C) = ₹16.5L.
    expect(by.me!.taxOld.total).toBeCloseTo((12_500 + 100_000 + 195_000) * 1.04, 6);
    expect(by.me).toMatchObject({ lower: "new", paid: { tds: 0, advance: 20_000 }, advance: { required: true, next: { date: "2027-03-15" } } });
    expect(by.me!.due).toBeCloseTo(146_400, 6);
    expect(by.me!.advance.next!.byThen).toBeCloseTo(146_400, 6);
    // Business: 6% of ₹1.5L + 8% of ₹1.5L; all of Sibling's ₹50,000 comes in on top in the new regime (the ₹1,500 is old
    // regime only), and Parent 1 still pays nothing.
    expect(by.parent1!.income.normal).toBeCloseTo(21_000 + 50_000, 6);
    expect(by.parent1!.clubbedFrom).toEqual([{ id: "sibling", name: "Sibling", amount: 50_000 }]);
    expect(by.parent1!.tax.total).toBe(0);
    expect(by.sibling).toMatchObject({ minor: true, clubbedInto: "parent1", eligible: false });
    expect(by.sibling!.tax.total).toBe(0);
    expect(by.parent1!.taxOld.total).toBe(0);
    expect(by.parent2!.tax.total).toBe(0);
  });

  it("adds and removes lines from the Tax page", async () => {
    const db = await seeded();
    const post = (path: string, fields: Record<string, string>) =>
      app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" });
    const added = await post("/quick-add/tax_entry", { personId: "parent2", kind: "rent", amount: "120000", label: "Shop" });
    expect(added.headers.get("location")).toBe("/tax/typed?added=tax_entry#entries");
    const id = (await db.prepare("SELECT id FROM tax_entries WHERE person_id = 'parent2'").first<number>("id"))!;
    expect((await post("/tax/entries/remove", { id: String(id) })).headers.get("location")).toBe("/tax/typed?added=removed#entries");
    expect(await db.prepare("SELECT status FROM tax_entries WHERE id = ?").bind(id).first<string>("status")).toBe("removed");
    expect((await post("/tax/entries/remove", { id: String(id) })).headers.get("location")).toContain("error=");
    expect((await post("/quick-add/tax_entry", { personId: "parent2", kind: "lottery", amount: "1" })).headers.get("location")).toContain("error=");
    const page = await (await app.request("http://localhost/tax/typed?person=all", { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" })).text();
    for (const text of ["Income, deductions, tax paid", "Other income (interest, small side income)", "Parent of the family"]) expect(page).toContain(text);
    const names = await (await app.request("http://localhost/tax/names", { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" })).text();
    expect(names).toContain("Sibling counts as Parent 1");
  });
});

describe("tax regressions", () => {
  const TODAY = "2026-12-13";
  const seededTrades = async () => {
    const db = createTestDb();
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name, birth_year, tax_regime, income_basis) VALUES ('me', 'Me', 1990, 'new', 'none')"),
      db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('demat', 'demat', 'X', 'Demat', 'manual'), ('wallet', 'crypto', 'X', 'Wallet', 'manual')"),
      db.prepare("INSERT INTO account_owners (account_id, person_id) VALUES ('demat', 'me'), ('wallet', 'me')"),
      db.prepare(
        `INSERT INTO instruments (id, symbol, kind, asset_class, currency, tax_class) VALUES (1, 'EQ', 'stock', 'equity', 'INR', 'equity'),
           (2, 'GOLDETF', 'etf', 'gold', 'INR', 'other'), (3, 'BTC', 'crypto', 'crypto', 'INR', 'other'), (4, 'ETH', 'crypto', 'crypto', 'INR', 'other'),
           (5, 'OVERSEASFOF', 'mf', 'equity', 'INR', 'other'), (6, 'GOLDFOF', 'mf', 'gold', 'INR', 'other')`,
      ),
    ]);
    let n = 0;
    /** One sale of one lot, `gain` rupees. */
    const sell = async (account: string, instrument: number, acquired: string, sold: string, gain: number) => {
      n++;
      const id = await db
        .prepare("INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, amount_minor, source, dedupe_key) VALUES (?, ?, ?, 'sell', 1, 1, 'manual', ?) RETURNING id")
        .bind(account, instrument, sold, `sale-${n}`)
        .first<number>("id");
      await db
        .prepare("INSERT INTO realised_gains (account_id, instrument_id, sell_txn_id, quantity, acquired_on, sold_on, cost_minor, proceeds_minor, currency) VALUES (?, ?, ?, 1, ?, ?, 1000000000, ?, 'INR')")
        .bind(account, instrument, id, acquired, sold, 1_000_000_000 + gain * 100)
        .run();
    };
    return { db, sell };
  };
  const me = async (db: D1Database, today = TODAY) => (await taxPosition(db, today)).people.find((p) => p.id === "me")!;

  it("sets a short-term equity loss off against long-term equity gains", async () => {
    const { db, sell } = await seededTrades();
    await addTaxEntry(db, { personId: "me", kind: "professional", amount: 3_600_000 }, TODAY);
    await sell("demat", 1, "2025-01-01", "2026-08-01", 300_000);
    await sell("demat", 1, "2026-06-01", "2026-11-01", -100_000);
    const p = await me(db);
    expect(p.income).toMatchObject({ ltcgEquity: 200_000, stcgEquity: 0 });
    // Slab ₹18L: 1,60,000; long-term (2L − 1.25L) × 12.5% = 9,375; plus 4% cess.
    expect(p.tax.total).toBeCloseTo((160_000 + 9_375) * 1.04, 6);
  });

  it("never sets a capital loss off against professional income", async () => {
    const { db, sell } = await seededTrades();
    await addTaxEntry(db, { personId: "me", kind: "professional", amount: 3_600_000 }, TODAY);
    await sell("demat", 2, "2026-06-01", "2026-11-01", -200_000);
    const p = await me(db);
    expect(p.income.normal).toBe(1_800_000);
    expect(p.tax.total).toBeCloseTo(166_400, 6);
  });

  it("doesn't set one coin's loss off against another coin's gain", async () => {
    const { db, sell } = await seededTrades();
    await sell("wallet", 3, "2026-05-01", "2026-07-01", 100_000);
    await sell("wallet", 4, "2026-05-01", "2026-07-01", -100_000);
    const p = await me(db);
    expect(p.booked.vda).toBe(100_000);
    expect(p.tax.total).toBeCloseTo(31_200, 6);
  });

  it("taxes fund units that aren't equity-oriented, and gold FoFs, at slab rates until 24 months", async () => {
    const { db, sell } = await seededTrades();
    await sell("demat", 5, "2025-06-01", "2026-08-01", 100_000);
    await sell("demat", 6, "2025-06-01", "2026-08-01", 50_000);
    await sell("demat", 2, "2025-06-01", "2026-08-01", 40_000);
    const p = await me(db);
    // 14 months: the overseas FoF and the gold FoF are short-term at slab; the listed gold ETF is long-term.
    expect(p.booked).toMatchObject({ normal: 150_000, ltcgEquity: 0, ltcgOther: 40_000 });
  });

  it("old regime: the rebate covers tax on equity STCG but not on equity LTCG", () => {
    const old = { regime: "old" as const, age: 50 };
    // Shortfall 10,000 → STCG 1.9L × 20% = 38,000; income 4.4L ≤ 5L → rebate 12,500 → 25,500 + 4% cess.
    expect(taxFor({ ...NO_INCOME, normal: 240_000, stcgEquity: 200_000 }, old).total).toBeCloseTo(25_500 * 1.04, 6);
    // LTCG (198(7)): (2.9L − 1.25L − 50,000 shortfall) × 12.5% = 14,375, no rebate.
    expect(taxFor({ ...NO_INCOME, normal: 200_000, ltcgEquity: 290_000 }, old).total).toBeCloseTo(14_375 * 1.04, 6);
  });

  it("new regime: marginal relief counts special-rate tax, capped at the slab tax (156(2)(b), 156(3))", () => {
    const person = { regime: "new" as const, age: 40 };
    // Slab 6.4L: 12,000; STCG 6.5L: 1,30,000. Over ₹12L by 90,000: relief min(1,42,000 − 90,000, 12,000) = 12,000.
    expect(taxFor({ ...NO_INCOME, normal: 640_000, stcgEquity: 650_000 }, person).total).toBeCloseTo(130_000 * 1.04, 6);
    // Slab income alone: tax is at most the excess over ₹12L.
    expect(taxFor({ ...NO_INCOME, normal: 1_210_000 }, person).total).toBeCloseTo(10_400, 6);
  });

  it("asks no advance tax of a resident 60 or over with only salary or pension", async () => {
    const db = createTestDb();
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name, birth_year, tax_regime) VALUES ('a', 'A', 1960, 'new')"),
      db.prepare("INSERT INTO people (id, display_name, birth_year, tax_regime) VALUES ('b', 'B', 1960, 'new')"),
    ]);
    await addTaxEntry(db, { personId: "a", kind: "salary", amount: 2_000_000 }, TODAY);
    await addTaxEntry(db, { personId: "b", kind: "professional", amount: 4_000_000 }, TODAY);
    const { people } = await taxPosition(db, TODAY);
    expect(people.find((p) => p.id === "a")!.advance.required).toBe(false);
    expect(people.find((p) => p.id === "b")!.advance.required).toBe(true);
  });

  it("old regime: deductions come off the minor's clubbed income too", async () => {
    const db = createTestDb();
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name, birth_year, tax_regime, is_parent) VALUES ('parent1', 'Parent 1', 1972, 'old', 1)"),
      db.prepare("INSERT INTO people (id, display_name, birth_year, birth_month) VALUES ('sibling', 'Sibling', 2012, 5)"),
    ]);
    await addTaxEntry(db, { personId: "parent1", kind: "other", amount: 50_000 }, TODAY);
    await addTaxEntry(db, { personId: "parent1", kind: "ded_80c", amount: 150_000 }, TODAY);
    await addTaxEntry(db, { personId: "sibling", kind: "other", amount: 600_000 }, TODAY);
    const parent1 = (await taxPosition(db, TODAY)).people.find((p) => p.id === "parent1")!;
    // 50,000 + (6L − 1,500) − 1.5L = 4,98,500: under ₹5L, so the rebate leaves nothing.
    expect(parent1.income.normal).toBe(498_500);
    expect(parent1.taxOld.total).toBe(0);
  });

  it("marks the rebate cliff past the room in both regimes", () => {
    expect(roomFor("normal", NO_INCOME, { regime: "old", age: 50 }).cliff).toBe(true);
    expect(roomFor("normal", NO_INCOME, { regime: "new", age: 50 }).cliff).toBe(true);
    expect(roomFor("normal", { ...NO_INCOME, normal: 1_500_000 }, { regime: "new", age: 35 }).cliff).toBe(false);
  });

  it("counts cess in the tax a harvest saves", () => {
    const facts: AdviceFacts = {
      today: "2027-01-10", asOf: "2027-01-09", personId: null, people: [{ id: "me", name: "Me", eligible: true, harvestable: 100_000 }], savings: 0, keepMonths: 6, monthlySpend: null, duesSoon: 0,
      savingsRate: null, depositRate: null, ratesAsOf: null, liquid: 0, holdings: [], policies: [], target: null,
    };
    expect(cards(facts).find((c) => c.kind === "Tax")!.impact).toBeCloseTo(13_000, 6);
  });

  it("rolls over to the next tax year on 1 April", async () => {
    const { db, sell } = await seededTrades();
    await sell("demat", 1, "2026-01-01", "2027-04-02", 50_000);
    const position = await taxPosition(db, "2027-04-05");
    expect(position.year).toEqual({ label: "2027-28", start: "2027-04-01", end: "2028-03-31" });
    expect(position.people[0]!.booked.ltcgEquity).toBe(50_000);
    expect(advanceTaxPlan(100_000, 0, true, "2027-04-05").next).toEqual({ date: "2028-03-15", byThen: 100_000 });
    expect((await taxPosition(db, "2027-03-31")).year.label).toBe("2026-27");
  });

  it("classifies debt index funds and FoFs as debt, and only equity-oriented funds as equity for tax", () => {
    expect(assetClassForCategory("Other Scheme - Index Funds", "Nifty SDL Apr 2027 Index Fund - Direct Plan - Growth")).toBe("debt");
    expect(assetClassForCategory("Other Scheme - FoF Domestic", "Bharat Bond FOF - April 2030 - Direct Plan Growth")).toBe("debt");
    expect(assetClassForCategory("Other Scheme - Index Funds", "Nifty PSU Bank Index Fund - Direct Plan - Growth")).toBe("equity");
    expect(assetClassForCategory("Other Scheme - FoF Overseas", "Nasdaq 100 FOF - Direct Plan Growth")).toBe("equity");
    expect(taxClassForCategory("Other Scheme - FoF Overseas", "Nasdaq 100 FOF - Direct Plan Growth")).toBe("other");
    expect(taxClassForCategory("Other Scheme - FoF Domestic", "Gold Fund of Fund - Direct Plan Growth")).toBe("other");
    expect(taxClassForCategory("Other Scheme - Index Funds", "Nifty SDL Apr 2027 Index Fund - Direct Plan - Growth")).toBe("debt");
    expect(taxClassForCategory("Other Scheme - Index Funds", "Nifty 50 Index Fund - Direct Plan - Growth")).toBe("equity");
    expect(taxClassForCategory("Other Scheme - Index Funds", "Nasdaq 100 Index Fund - Direct Plan - Growth")).toBe("other");
    expect(taxClassForCategory("Equity Scheme - Flexi Cap Fund", "Flexi Cap Fund - Direct Plan - Growth")).toBe("equity");
    expect(taxClassForCategory("Hybrid Scheme - Arbitrage Fund", "Arbitrage Fund - Direct Plan - Growth")).toBe("equity");
    expect(taxClassForCategory("Hybrid Scheme - Conservative Hybrid Fund", "Conservative Hybrid Fund - Direct Plan - Growth")).toBe("debt");
    expect(taxClassForCategory("Hybrid Scheme - Multi Asset Allocation", "Multi Asset Fund - Direct Plan - Growth")).toBe("other");
  });
});

describe("pay for work", () => {
  const TODAY = "2026-12-20";
  it("knows a payer through the ways banks write it", () => {
    expect(payerKey("ybp-XX803-ACMECORPOR")).toBe(payerKey("ACMECORPORATION H"));
    expect(payerKey("ACMECORPORATION H")).not.toBe(payerKey("Cousin Gift"));
    expect(payerKey("X1")).toBe("x1");
  });

  it("expects an average full month for what is left, and never less than none for this one", () => {
    const pay = new Map([["2026-04", 100_000], ["2026-05", 100_000], ["2026-10", 200_000], ["2026-12", 30_000]]);
    // April to November average 50,000; January to March, and 20,000 still to come this month.
    expect(stillToCome(pay, TODAY)).toEqual({ amount: 3 * 50_000 + 20_000, perMonth: 50_000, months: 8 });
    expect(stillToCome(new Map([...pay, ["2026-12", 90_000]]), TODAY).amount).toBe(150_000);
    expect(stillToCome(pay, "2027-03-31").amount).toBe(0);
  });

  const paid = async () => {
    const db = createTestDb();
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name, birth_year, tax_regime, income_basis) VALUES ('me', 'Me', 1999, 'new', 'presumptive_professional')"),
      db.prepare("INSERT INTO accounts (id, kind, platform, label, currency, source) VALUES ('b', 'bank', 'B', 'Bank', 'INR', 'linked')"),
      db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES ('b', 'me', 1)"),
      ...[["2026-03-31", 900_000, "ACMECORPORATION H", "Earnings"], ["2026-05-30", 100_000, "ACMECORPORATION H", "Earnings"], ["2026-06-30", 100_000, "ybp-XX803-ACMECORPOR", "Earnings"], ["2026-07-01", 5_000, "Cousin Gift", "Earnings"], ["2026-07-02", 70_000, "ACMECORPORATION H", "Refund"]].map(([date, rupees, payer, tag], i) =>
        db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, merchant, category, source, source_ref, dedupe_key) VALUES ('b', ?, ?, ?, ?, 'linked', ?, ?)").bind(date, (rupees as number) * 100, payer, tag, `p${i}`, `p${i}`),
      ),
    ]);
    return db;
  };
  const me = async (db: D1Database) => (await taxPosition(db, TODAY)).people.find((p) => p.id === "me")!;

  it("counts only payers said to be work, from 1 April, and says who it leaves out", async () => {
    const db = await paid();
    const before = await me(db);
    expect(before.payers.map((p) => [p.name, p.amount, p.count, p.work])).toEqual([["Acmecorporation H", 200_000, 2, null], ["Cousin Gift", 5_000, 1, null]]);
    expect([before.receiptsYtd, before.income.normal]).toEqual([0, 0]);
    expect(before.leftOut.join(" ")).toContain("₹2,05,000 tagged Earnings or Salary from 2 payers not yet said to be work or not");
    await savePayers(db, { personId: "me", payer: before.payers.map((p) => p.key), work: [before.payers[0]!.key] });
    const after = await me(db);
    expect(after.receiptsYtd).toBe(200_000);
    // 2,00,000 over eight full months is 25,000 a month: December to March still to come. Half of it is income.
    expect(after.receiptsAhead).toBeCloseTo(100_000, 6);
    expect(after.slab.professional).toBeCloseTo(150_000, 6);
    expect(after.leftOut.join(" ")).toContain("₹5,000 tagged Earnings or Salary from 1 payer you said is not work");
    await expect(savePayers(db, { personId: "me", payer: [], work: [] })).rejects.toThrow();
  });

  it("names what else came in, so no pay under another tag goes unsaid", async () => {
    const db = await paid();
    const add = (date: string, rupees: number, tag: string | null) =>
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, merchant, category, source, dedupe_key) VALUES ('b', ?, ?, 'X', ?, 'sbi_xlsx', ?)").bind(date, rupees * 100, tag, `${date}:${tag}`);
    await db.batch([add("2026-05-01", 120_000, "Business"), add("2026-06-01", 45_000, "pension"), add("2026-06-02", 700, null), add("2026-03-30", 99_000, "Business"), add("2026-06-03", 5_000, "Refund"), add("2026-06-04", 300, "Interest")]);
    const p = await me(db);
    expect(p.otherIn.map((o) => [o.category, o.amount])).toEqual([["Business", 120_000], ["pension", 45_000], [null, 700]]);
    expect(p.leftOut.join(" ")).toContain("₹1,20,000 tagged Business, ₹45,000 tagged Pension, ₹700 without a tag");
  });

  it("gives a CA sheet for this year or the last, April to March", async () => {
    const db = await paid();
    await savePayers(db, { personId: "me", payer: [payerKey("ACMECORPORATION H")], work: [payerKey("ACMECORPORATION H")] });
    expect((await taxSheet(db, "me", TODAY))!.person.receiptsYtd).toBe(200_000);
    // As of 31 March 2026, only what came by then.
    const last = (await taxSheet(db, "me", "2026-03-31"))!.person;
    expect([last.receiptsYtd, last.receiptsAhead]).toEqual([900_000, 0]);
  });
});

describe("tax if a holding is sold today", () => {
  const person = { regime: "new" as const, age: 40 };
  const income = { ...NO_INCOME, normal: 500_000 };
  const lot = (gain: number, group: "equity" | "gold" | "crypto" | "debt", acquiredOn: string) => ({ gain, group, acquiredOn });
  const sold = (...lots: ReturnType<typeof lot>[]) => taxIfSold(lots, income, person, "2026-12-20");
  it("taxes each part by how long it was held, after the yearly allowance", () => {
    // ₹2 lakh long-term less ₹1.25 lakh free, at 12.5% and 4% cess.
    expect(sold(lot(200_000, "equity", "2025-01-01")).tax).toBeCloseTo(9_750, 6);
    expect(sold(lot(100_000, "equity", "2025-01-01")).tax).toBe(0);
    expect(sold(lot(50_000, "equity", "2026-06-01"))).toMatchObject({ gain: 50_000, longGain: 0, nextLong: "2027-06-01" });
    expect(sold(lot(50_000, "equity", "2026-06-01")).tax).toBeCloseTo(10_400, 6);
    // Gold has no allowance; crypto is 30% whatever was held for how long.
    expect(sold(lot(100_000, "gold", "2025-01-01")).tax).toBeCloseTo(13_000, 6);
    expect(sold(lot(100_000, "crypto", "2020-01-01")).tax).toBeCloseTo(31_200, 6);
  });
  it("sets a loss off against a gain, but never a coin's, and never below nothing", () => {
    expect(sold(lot(50_000, "equity", "2026-06-01"), lot(-50_000, "equity", "2026-07-01")).tax).toBe(0);
    expect(sold(lot(-80_000, "equity", "2026-06-01")).tax).toBe(0);
    expect(sold(lot(100_000, "crypto", "2026-06-01"), lot(-100_000, "equity", "2026-07-01")).tax).toBeCloseTo(31_200, 6);
  });
  it("is nothing known for a holding without buy dates", async () => {
    expect(saleOf(await taxPosition(createTestDb(), "2026-12-20"), 1, null)).toBeNull();
  });
});
