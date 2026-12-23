import { describe, expect, it } from "vitest";
import { FRSB_SPREAD, rateRows } from "../src/analysis/fixedincome";

const rows = (values: Record<string, number>) =>
  Object.fromEntries(rateRows(Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value, asOf: "2026-12-18" }]))).map((r) => [r.metric, r]));

describe("interest rates", () => {
  it("reads as the source states them, both ends of the banks' range included", () => {
    const got = rows({ ss_td_1y: 6.9, bank_fd_low: 6, bank_fd_high: 6.8, bank_savings: 2.5, tbill_91d: 6.1342 });
    expect([got.ss_td_1y!.rate, got.bank_fd_high!.low, got.bank_fd_high!.rate, got.bank_savings!.rate, got.tbill_91d!.rate]).toEqual([6.9, 6, 6.8, 2.5, 6.1342]);
  });

  it("keeps the floating rate bond at its last reset when the NSC rate moves in between", () => {
    expect(rows({ ss_nsc: 7.7 }).frsb!.rate).toBeCloseTo(7.7 + FRSB_SPREAD, 6);
    expect(rows({ ss_nsc: 7.4, frsb: 8.05 }).frsb!.rate).toBe(8.05);
  });
});
