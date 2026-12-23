import { describe, expect, it } from "vitest";
import { periodOf } from "../src/analysis/advice";
import { familyAdvice } from "../src/db/advice";
import { ensureAccount, ensurePeople } from "../src/db/ingest";
import { valuePortfolio } from "../src/valuation/run";
import { syncIndmoney } from "../src/indmoney/sync";
import { createTestDb } from "./helpers/d1";

// "What changed" on the nights that used to put one rupee on two lines.
const [BEFORE, NIGHT] = ["2026-12-20", "2026-12-21"];
const at = (date: string, time: string) => `${date}T${time}:00.000Z`;

async function family() {
  const db = createTestDb();
  await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
  await ensureAccount(db, { id: "bank", kind: "bank", platform: "Bank", label: "Bank", source: "linked", owners: [{ personId: "me", share: 1 }] });
  let n = 0;
  return {
    db,
    /** A bank row that arrived with that night's run. */
    paid: (date: string, rupees: number, category: string, o: { counts?: number; excluded?: boolean } = {}) =>
      db
        .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, category, excluded_from_cash_flow, flow_minor, source, dedupe_key, created_at) VALUES ('bank', ?, ?, ?, ?, ?, 'linked', ?, ?)")
        .bind(date, rupees * 100, category, o.excluded ? 1 : 0, (o.counts ?? rupees) * 100, `row${n++}`, at(date, "02:30"))
        .run(),
    night: async (date: string, bank: number) => {
      await db
        .prepare("INSERT INTO balances_daily (as_of, account_id, balance_minor, currency, fx_to_inr, value_inr_paise, balance_date, source) VALUES (?1, 'bank', ?2, 'INR', 1, ?2, ?1, 'linked')")
        .bind(date, bank * 100)
        .run();
      await valuePortfolio(db, date, at(date, "02:35"));
    },
    lines: async (period: "night" | "week" = "night", date = NIGHT) => {
      const { change, earned, spent, added, settling, loans, own, other } = periodOf((await familyAdvice(db, date, date, "me")).advice[period]);
      return { change, earned, spent, added, settling, loans, own, other };
    },
  };
}
const NOTHING = { change: 0, earned: 0, spent: 0, added: 0, settling: 0, loans: 0, own: 0, other: 0 };

describe("what changed, a rupee on one line only", () => {
  it("counts a payment with its refund as what was left of it, and a refund that comes later on its own", async () => {
    const f = await family();
    await f.night(BEFORE, 10_000);
    await f.paid(NIGHT, -1000, "Shopping", { counts: -250 });
    await f.paid(NIGHT, 750, "Refund", { excluded: true });
    await f.night(NIGHT, 9750);
    expect(await f.lines()).toEqual({ ...NOTHING, change: -250, spent: 250 });
    await f.paid("2026-12-22", 200, "Refund", { excluded: true });
    await f.night("2026-12-22", 9950);
    expect(await f.lines("night", "2026-12-22")).toEqual({ ...NOTHING, change: 200, loans: 200 });
  });

  it("shows nothing when money lands in a broker's wallet, nor when the order fills", async () => {
    const f = await family();
    const broker = (units: number, wallet: number) =>
      ({ usStockHoldings: async () => [{ investment_code: "X", investment: "X", total_units: units, invested_amount: units * 1000, unit_price: 1000 }], walletInr: async () => wallet }) as unknown as Parameters<typeof syncIndmoney>[1];
    const night = async (date: string, bank: number, units: number, wallet: number) => {
      await syncIndmoney(f.db, broker(units, wallet), { asOf: date, personId: "me" });
      await f.night(date, bank);
    };
    await night(BEFORE, 100_000, 10, 0);
    await f.paid(NIGHT, -50_000, "Investment");
    await night(NIGHT, 50_000, 10, 50_000);
    expect(await f.lines()).toEqual(NOTHING);
    await night("2026-12-22", 50_000, 60, 0);
    expect(await f.lines("night", "2026-12-22")).toEqual(NOTHING);
  });

  it("sets a deposit against the money that opened it, and names an older one entered now", async () => {
    const f = await family();
    const deposit = (start: string) =>
      f.db
        .prepare("INSERT INTO deposits (person_id, kind, institution, principal_minor, rate_pct, compounding, start_date, maturity_date, created_at) VALUES ('me', 'FD', 'Bank', 10000000, 0, 'simple', ?, '2027-12-21', ?)")
        .bind(start, at(NIGHT, "02:00"))
        .run();
    await f.night(BEFORE, 200_000);
    await f.paid(NIGHT, -100_000, "Savings");
    await deposit(NIGHT);
    await f.night(NIGHT, 100_000);
    expect(await f.lines()).toEqual(NOTHING);
    await deposit("2026-04-19");
    await valuePortfolio(f.db, NIGHT, at(NIGHT, "02:35"));
    expect(await f.lines()).toEqual({ ...NOTHING, change: 100_000, added: 100_000 });
  });

  it("explains nothing for a week that has no night to start from", async () => {
    const f = await family();
    await f.paid(BEFORE, -5000, "Investment");
    await f.night(BEFORE, 10_000);
    await f.night(NIGHT, 10_000);
    expect(await f.lines("week")).toMatchObject({ change: null, settling: 0, other: null });
    expect(await f.lines()).toEqual(NOTHING);
  });
});
