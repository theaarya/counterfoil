import { describe, expect, it } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { unusualMove, type PricePoint } from "../src/analysis/moves";
import { findMoves, readNeeds } from "../src/db/needs";
import { addDays, istDate } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

/** Daily prices that wiggle ±1% around a level, then one last day. */
const series = (days: number, last: number, from = "2026-01-01"): PricePoint[] => {
  const points = Array.from({ length: days }, (_, i) => ({ date: addDays(from, i), price: 100 * (1 + (i % 2 === 0 ? 0.01 : -0.01)) }));
  return [...points, { date: addDays(from, days), price: last }];
};

describe("unusual moves", () => {
  const today = addDays("2026-01-01", 300);
  it("flags a day beyond three times the holding's usual daily move, and only past 2%", () => {
    const m = unusualMove(7, "Fund A", series(300, 92), today);
    expect(m).toMatchObject({ instrumentId: 7, date: today });
    expect(m!.move).toBeCloseTo(92 / 99 - 1, 6);
    expect(unusualMove(7, "Fund A", series(300, 101), today)).toBeNull();
  });

  it("ignores stale prices, short histories and splits", () => {
    expect(unusualMove(7, "Fund A", series(300, 92), addDays(today, 10))).toBeNull();
    expect(unusualMove(7, "Fund A", series(60, 92), addDays("2026-01-01", 60))).toBeNull();
    expect(unusualMove(7, "Stock", series(300, 49.5), today)).toBeNull();
  });

  it("leaves an earlier split out of the usual move, so it can't hide moves for a year", () => {
    // A 1:2 split 100 days ago stays in stored prices as a −50% day; today's −7% is still 7× the usual move.
    const points = series(300, 92).map((p, i) => (i < 200 ? p : { ...p, price: p.price / 2 }));
    expect(unusualMove(7, "Stock", points, today)).toMatchObject({ date: today });
  });
});

describe("the nightly run", () => {
  it("keeps the day's unusual moves for Home, and clears them the night there are none", async () => {
    const db = createTestDb();
    const today = istDate(new Date());
    await seedSampleData(db, today);
    const { id } = (await db.prepare("SELECT instrument_id AS id FROM holdings_daily WHERE as_of = (SELECT MAX(as_of) FROM holdings_daily) AND value_inr_paise > 0 LIMIT 1").first<{ id: number }>())!;
    const price = async (last: number) => {
      await db.prepare("DELETE FROM prices_daily WHERE instrument_id = ?").bind(id).run();
      for (const p of series(300, last, addDays(today, -300))) await db.prepare("INSERT INTO prices_daily (instrument_id, price_date, price, currency, source, fetched_at) VALUES (?, ?, ?, 'INR', 'test', '2026-01-01T00:00:00Z')").bind(id, p.date, p.price).run();
    };
    await price(92);
    expect(await findMoves(db, today)).toMatchObject({ ok: true, rows: 1 });
    expect((await readNeeds(db, today, null)).moves).toMatchObject([{ instrumentId: id, date: today }]);
    await price(100);
    expect(await findMoves(db, today)).toMatchObject({ ok: true, rows: 0 });
    expect((await readNeeds(db, today, null)).moves).toEqual([]);
  });
});
