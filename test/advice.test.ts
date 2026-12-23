import { describe, expect, it } from "vitest";
import { cards, checkup, periodOf, verdictFor, type AdviceFacts, type FundFact, type HoldingFact, type PeriodFacts } from "../src/analysis/advice";
import { buildAdvice, parseMix, readAdvice, type AdviceContext } from "../src/db/advice";
import { createTestDb } from "./helpers/d1";
import type { NetWorthSnapshot } from "../src/db/queries";

const fund = (f: Partial<FundFact>): FundFact => ({ plan: "direct", category: null, expenseRatio: null, return1y: 0.1, index1y: 0.1, indexName: null, beatShare: null, windows: null, ...f });
const holding = (h: Partial<HoldingFact>): HoldingFact => ({ instrumentId: 1, name: "Fund", kind: "mf", assetClass: "equity", currency: "INR", value: 100_000, fund: null, ...h });
const facts = (f: Partial<AdviceFacts>): AdviceFacts => ({
  today: "2026-12-13",
  asOf: "2026-12-12",
  personId: null,
  people: [],
  savings: 0,
  keepMonths: 6,
  monthlySpend: 50_000,
  duesSoon: 0,
  savingsRate: 0.025,
  depositRate: 0.06,
  ratesAsOf: "2026-12-10",
  liquid: 0,
  holdings: [],
  policies: [],
  target: null,
  ...f,
});

describe("one word per holding", () => {
  it("judges an index fund on tracking its index, allowing its fee plus half a point", () => {
    const index = (return1y: number) => holding({ name: "Nifty Midcap 150 Index Fund", fund: fund({ category: "index funds", expenseRatio: 0.39, return1y, index1y: 0.03 }) });
    expect(verdictFor(index(0.026), 1e6).word).toBe("continue");
    // Trails by 1.2 points: more than 0.39% + 0.5%.
    expect(verdictFor(index(0.018), 1e6)).toMatchObject({ word: "watch", reason: expect.stringContaining("trails its index by 1.2%") });
  });

  it("only watches an active fund that trailed its index, and reviews a regular plan", () => {
    expect(verdictFor(holding({ fund: fund({ beatShare: 0.25, windows: 12 }) }), 1e6)).toMatchObject({ word: "watch", reason: expect.stringContaining("25% of 3-year periods") });
    expect(verdictFor(holding({ fund: fund({ beatShare: 0.8, windows: 10 }) }), 1e6).word).toBe("continue");
    expect(verdictFor(holding({ fund: fund({ plan: "regular", beatShare: 0.8, windows: 10 }) }), 1e6).word).toBe("review");
  });

  it("has no verdict for single stocks and crypto unless one stock is too large a share", () => {
    expect(verdictFor(holding({ kind: "stock", value: 50_000 }), 1e6).word).toBe("none");
    expect(verdictFor(holding({ kind: "stock", value: 150_000 }), 1e6)).toMatchObject({ word: "watch", reason: "15.0% of investments in one stock" });
    expect(verdictFor(holding({ kind: "crypto", assetClass: "crypto", value: 500_000 }), 1e6).word).toBe("none");
  });

  it("says why a fund has no verdict: no fund figures, or under a year of prices", () => {
    // An ETF with a year of prices and no scorecard row read "not enough price history" beside its 1Y change.
    expect(verdictFor(holding({ kind: "etf" }), 1e6)).toEqual({ word: "none", reason: "no fund figures to check yet" });
    expect(verdictFor(holding({ fund: fund({ return1y: null }) }), 1e6)).toEqual({ word: "none", reason: "under a year of prices" });
  });
});

describe("To do cards", () => {
  it("shows idle cash past the months you keep and bills due, worth the rate gap", () => {
    const [card, ...rest] = cards(facts({ savings: 400_000, duesSoon: 20_000, keepMonths: 2 }));
    expect(rest).toHaveLength(0);
    // 4,00,000 − 2 × 50,000 − 20,000 = 2,80,000 at 3.5% more.
    expect(card).toMatchObject({ kind: "Cash", id: "idle:2026-12", title: "₹2,80,000 is sitting idle in savings" });
    expect(card!.impact).toBeCloseTo(9_800, 6);
    expect(cards(facts({ savings: 140_000, keepMonths: 2 }))).toHaveLength(0);
    // Keeping eight months leaves none of it idle.
    expect(cards(facts({ savings: 400_000, duesSoon: 20_000, keepMonths: 8 }))).toHaveLength(0);
    expect(cards(facts({ savings: 400_000, keepMonths: 2, savingsRate: null }))).toHaveLength(0);
  });

  it("offers the gains harvest from January to March to adults with room, largest saving first", () => {
    const people = [
      { id: "me", name: "Me", eligible: true, harvestable: 80_000 },
      { id: "sibling", name: "Sibling", eligible: false, harvestable: 50_000 },
      { id: "parent1", name: "Parent 1", eligible: true, harvestable: 5_000 },
    ];
    expect(cards(facts({ people }))).toHaveLength(0);
    const january = cards(facts({ people, today: "2027-01-05", savings: 300_000, keepMonths: 2 }));
    expect(january.map((c) => c.id)).toEqual(["harvest:me:2026-27", "idle:2027-01"]);
    // 12.5% of ₹80,000 plus 4% cess.
    expect(january[0]).toMatchObject({ impact: 10_400, personIds: ["me"] });
  });

  it("steers new money to the sleeve furthest below the target, and sells back only in April past five points", () => {
    const holdings = [holding({ value: 700_000 }), holding({ instrumentId: 2, kind: "etf", assetClass: "gold", value: 50_000 }), holding({ instrumentId: 3, kind: "stock", currency: "USD", value: 250_000 })];
    const target = { india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 };
    const december = cards(facts({ holdings, target, savingsRate: null }));
    expect(december).toHaveLength(1);
    expect(december[0]).toMatchObject({ kind: "Mix", title: "Put this month's new money into Debt" });
    const april = cards(facts({ holdings, target, savingsRate: null, today: "2027-04-02" }));
    expect(april[0]!.title).toBe("India equity is 10.0% over your target: move the extra to Debt");
    expect(cards(facts({ holdings: [holding({ value: 600_000 }), holding({ instrumentId: 3, currency: "USD", value: 200_000 }), holding({ instrumentId: 2, assetClass: "gold", value: 100_000 }), holding({ instrumentId: 4, assetClass: "debt", value: 100_000 })], target, savingsRate: null }))).toHaveLength(0);
  });
});

describe("checkup and the week", () => {
  it("counts months of spending in cash and deposits, fees, spread and cover", () => {
    const checks = checkup(facts({ liquid: 420_000, policies: [{ kind: "health" }], holdings: [holding({ kind: "stock", value: 30_000 }), holding({ instrumentId: 2, value: 70_000, fund: fund({ plan: "regular" }) })] }));
    const by = Object.fromEntries(checks.map((c) => [c.key, c]));
    expect(by.emergency).toMatchObject({ pass: true, value: "8.4 months" });
    expect(by.fees).toMatchObject({ pass: false, value: "1 regular plan" });
    expect(by.spread).toMatchObject({ pass: false, value: "top stock 30.0%" });
    expect(by.health!.pass).toBe(true);
    expect(by.life!.pass).toBe(false);
    expect(by.mix).toMatchObject({ pass: null, value: "not set" });
  });

  it("splits a change into prices, money in, money out, what is on its way and the rest, which always add up to it", () => {
    const facts: PeriodFacts = { from: "2026-12-05", to: "2026-12-12", netWorth: 1_030_000, netWorthBefore: 1_000_000, earned: 50_000, spent: 26_000, added: 0, marketMove: 6_000, heldBefore: 400_000, settling: 0, loans: 0, own: 0, nifty: 25_922, niftyBefore: 25_691, moves: [{ name: "A", move: 900 }, { name: "B", move: -2_200 }, { name: "C", move: 100 }], dividends: 0 };
    // A loan added this week is new to Counterfoil, not a loss.
    const withLoan = periodOf({ ...facts, netWorth: 630_000, added: -400_000 });
    expect([withLoan.change, withLoan.added, withLoan.other]).toEqual([-370_000, -400_000, 0]);
    const w = periodOf(facts);
    expect(w).toMatchObject({ change: 30_000, prices: 6_000, other: 0, investments: 0.015 });
    expect(w.nifty).toBeCloseTo(0.009, 3);
    expect(w.moves.map((m) => m.name)).toEqual(["B", "A"]);
    // A loan paid back, money on its way into a fund and a sweep into the bank's deposit each have a line of their own.
    const busy = periodOf({ ...facts, netWorth: 895_000, loans: -80_000, settling: -5_000, own: -50_000 });
    expect(busy).toMatchObject({ change: -105_000, loans: -80_000, settling: -5_000, own: -50_000, other: 0 });
    // What nothing explains shows as the rest.
    expect(periodOf({ ...facts, netWorth: 1_130_000 })).toMatchObject({ change: 130_000, prices: 6_000, other: 100_000 });
    expect(periodOf({ ...facts, netWorthBefore: null })).toMatchObject({ change: null, other: null });
  });

  it("reads a target mix as percentages or fractions, and refuses one that doesn't add up", () => {
    expect(parseMix({ india: "60", us: "20", gold: "10", debt: "10" })).toEqual({ india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 });
    expect(parseMix({ india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 })).toEqual({ india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 });
    expect(parseMix({ india: "60", us: "20", gold: "10", debt: "5" })).toBeNull();
  });
});

describe("facts from the database", () => {
  it("counts FDs and RDs as emergency money and leaves PPF, EPF and NPS out without taking them off twice", () => {
    const lakh = (n: number) => n * 100_000 * 100;
    const snapshot = { byAssetClass: [{ key: "cash", valueInrPaise: lakh(1) }, { key: "deposits", valueInrPaise: lakh(3) }, { key: "debt", valueInrPaise: lakh(1) }, { key: "retirement", valueInrPaise: lakh(9) }, { key: "equity", valueInrPaise: lakh(20) }] } as unknown as NetWorthSnapshot;
    const ctx: AdviceContext = {
      keepMonths: 6,
      today: "2026-12-13",
      asOf: "2026-12-12",
      personId: null,
      people: [],
      accounts: [],
      assets: { manual: [], own: [], deposits: [], ious: [], policies: [], reported: [] },
      snapshot,
      flows: ["2026-09", "2026-10", "2026-11"].map((month) => ({ month, flow: "spent" as const, category: "", totalMinor: 50_000 * 100, byTodayMinor: 50_000 * 100, netMinor: -(50_000 * 100), count: 1 })),
    };
    const { facts } = buildAdvice({ batch: [], tax: null }, ctx);
    expect(facts.liquid).toBe(500_000);
    expect(checkup(facts).find((c) => c.key === "emergency")).toMatchObject({ pass: true, value: "10.0 months" });
  });

  it("reads a split during the week as no move, and a price change as one", async () => {
    const db = createTestDb();
    await db.batch([
      db.prepare("INSERT INTO people (id, display_name) VALUES ('me', 'Me')"),
      db.prepare("INSERT INTO accounts (id, kind, platform, label, source) VALUES ('demat', 'demat', 'Zerodha', 'Zerodha', 'linked')"),
      db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES ('demat', 'me', 1)"),
      db.prepare("INSERT INTO instruments (id, symbol, name, kind, asset_class) VALUES (1, 'SPLIT', 'Split Co', 'stock', 'equity'), (2, 'PLAIN', 'Plain Co', 'stock', 'equity')"),
      // 10 units at 200, split 1:2 on 9 Dec, 20 units at 100 after; Plain Co goes from 100 to 110.
      ...[["2026-12-06", 1, 10, 200], ["2026-12-13", 1, 20, 100], ["2026-12-06", 2, 10, 100], ["2026-12-13", 2, 10, 110]].map(([d, i, q, px]) =>
        db
          .prepare("INSERT INTO holdings_daily (as_of, account_id, instrument_id, quantity, price, price_date, currency, fx_to_inr, value_inr_paise, cost_inr_paise) VALUES (?, 'demat', ?, ?, ?, ?, 'INR', 1, ?, 0)")
          .bind(d, i, q, px, d, Number(q) * Number(px) * 100),
      ),
      db.prepare("INSERT INTO inv_txns (account_id, instrument_id, trade_date, kind, quantity, amount_minor, source, dedupe_key) VALUES ('demat', 1, '2026-12-09', 'split', 10, 0, 'linked', 's')"),
    ]);
    const rows = await readAdvice(db, "2026-12-13", "2026-12-13", null);
    const moved = (rows.batch[2]!.results as { name: string; move: number }[]).map((m) => [m.name, m.move]);
    expect(moved).toEqual(expect.arrayContaining([["Split Co", 0], ["Plain Co", 100]]));
  });

  it("measures one person's cover, bills and spending by what is theirs, and keeps the family mix family-wide", () => {
    const lakh = (n: number) => n * 100_000 * 100;
    const snapshot = { byAssetClass: [{ key: "cash", valueInrPaise: lakh(3) }] } as unknown as NetWorthSnapshot;
    const policy = { id: 1, insurer: "Insurer", kind: "Health floater", planName: null, coverMinor: lakh(5), premiumMinor: 24_000_00, premiumFrequency: "yearly", insured: "parent2,parent1" };
    const ctx = (personId: string | null): AdviceContext => ({
      keepMonths: 6,
      today: "2026-12-13",
      asOf: "2026-12-12",
      personId,
      people: [],
      accounts: [],
      assets: { manual: [], own: [], deposits: [], ious: [], reported: [], policies: [{ ...policy, renewalDate: "2026-12-01" }] },
      snapshot,
      flows: ["2026-09", "2026-10", "2026-11"].flatMap((month) => [
        { month, flow: "spent" as const, category: "Groceries", totalMinor: 50_000_00, byTodayMinor: 50_000_00, netMinor: -(50_000_00), count: 1 },
        { month, flow: "spent" as const, category: "Tax", totalMinor: 30_000_00, byTodayMinor: 30_000_00, netMinor: -(30_000_00), count: 1 },
      ]),
    });
    const family = buildAdvice({ batch: [], tax: null }, ctx(null)).facts;
    // An overdue premium inside its grace period is still a bill due; a tax payment is not a month's living.
    expect(family.duesSoon).toBe(24_000);
    expect(family.monthlySpend).toBe(50_000);
    expect(checkup(family).find((c) => c.key === "health")?.pass).toBe(true);
    const me = buildAdvice({ batch: [], tax: null }, ctx("me")).facts;
    expect(me.duesSoon).toBe(0);
    expect(checkup(me).find((c) => c.key === "health")?.pass).toBe(false);
    const target = { india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 };
    const held = [holding({ value: 1_000_000 })];
    expect(cards(facts({ target, holdings: held })).some((c) => c.kind === "Mix")).toBe(true);
    expect(cards(facts({ target, holdings: held, personId: "me" })).some((c) => c.kind === "Mix")).toBe(false);
    expect(checkup(facts({ target, holdings: held, personId: "me" })).find((c) => c.key === "mix")).toMatchObject({ pass: null, value: "family-wide" });
  });
});
