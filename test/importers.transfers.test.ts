import { describe, expect, it } from "vitest";
import { matchBankTransfers, matchRemittances, type BankLeg } from "../src/importers/transfers";

const leg = (id: number, accountId: string, txnDate: string, amountMinor: number, narration = "IMPS/000/OWN"): BankLeg => ({
  id,
  accountId,
  txnDate,
  amountMinor,
  narration,
});

describe("matchBankTransfers", () => {
  it("pairs an IMPS debit with the other bank's credit", () => {
    const result = matchBankTransfers([
      leg(1, "joint-bank", "2026-04-06", -250_000),
      leg(2, "bank-b", "2026-04-06", 250_000, "IMPS/P2A/FROM OWN"),
      leg(3, "bank-b", "2026-04-07", -250_000, "UPI:DR:SHOP"),
    ]);
    expect(result.pairs).toEqual([{ debitId: 1, creditId: 2 }]);
  });

  it("ignores same-account, out-of-window and unhinted pairs", () => {
    const result = matchBankTransfers([
      leg(1, "joint-bank", "2026-04-13", -5_000),
      leg(2, "joint-bank", "2026-04-13", 5_000),
      leg(3, "bank-b", "2026-04-20", 5_000),
      leg(4, "joint-bank", "2026-05-01", -7_000, "ATM WDL"),
      leg(5, "bank-b", "2026-05-01", 7_000, "CASH DEPOSIT"),
    ]);
    expect(result.pairs).toEqual([]);
  });

  it("does not treat same-amount UPI payments on two accounts as a transfer", () => {
    const result = matchBankTransfers([
      leg(1, "bank-b", "2026-04-13", -50_000, "UPI:DR:SHOP"),
      leg(2, "joint-bank", "2026-04-14", 50_000, "UPI:CR:SOMEONE"),
    ]);
    expect(result.pairs).toEqual([]);
  });

  it("pairs UPI legs when the source marks one side as a self transfer", () => {
    const result = matchBankTransfers([
      { ...leg(1, "bank-c", "2026-06-11", -600_000, "UPI/OWN/SAMPLE"), category: null },
      { ...leg(2, "bank-d", "2026-06-11", 600_000, "UPI/FROM/SAMPLE"), category: "Self Transfer" },
    ]);
    expect(result.pairs).toEqual([{ debitId: 1, creditId: 2 }]);
  });

  it("never pairs a leg with a tag of its own", () => {
    const result = matchBankTransfers([
      { ...leg(1, "bank-b", "2026-06-01", -900_000, "NEFT/LANDLORD RENT"), category: "Rent" },
      { ...leg(2, "joint-bank", "2026-06-02", 900_000, "NEFT CR CLIENT FEE"), category: "Earnings" },
      { ...leg(3, "bank-b", "2026-06-05", -120_000, "IMPS/OWN"), category: "Self Transfer " },
      { ...leg(4, "joint-bank", "2026-06-05", 120_000, "IMPS/OWN"), category: "Salary" },
    ]);
    expect(result.pairs).toEqual([]);
  });

  it("leaves a debit with two equally close credits for review", () => {
    const result = matchBankTransfers([
      leg(1, "joint-bank", "2026-04-13", -5_000),
      leg(2, "bank-b", "2026-04-13", 5_000),
      leg(3, "bank-c", "2026-04-13", 5_000),
    ]);
    expect(result).toEqual({ pairs: [], ambiguousDebitIds: [1] });
  });
});

describe("matchRemittances", () => {
  it("pairs a bank's outward remittance with the broker's USD deposit within FX tolerance", () => {
    const fx = (currency: string) => (currency === "USD" ? 84 : undefined);
    const { pairs } = matchRemittances(
      [leg(1, "bank-c", "2026-03-01", -8_500_000, "OUTWARD REMIT/0001"), leg(2, "bank-c", "2026-03-01", -8_500_000, "UPI:DR:SHOP")],
      [
        { id: 10, accountId: "indmoney", tradeDate: "2026-03-03", amountMinor: 100_000, currency: "USD" },
        { id: 11, accountId: "indmoney", tradeDate: "2026-03-20", amountMinor: 100_000, currency: "USD" },
      ],
      fx,
    );
    expect(pairs).toEqual([{ debitId: 1, depositId: 10 }]);
  });
});
