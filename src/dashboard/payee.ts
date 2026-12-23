import { narrationRail, type Flow } from "../db/queries";
import { payeeFromNarration, tidyName } from "./format";

// Who a payment went to or came from, as every list names it.

const RAIL_WORDS: Record<string, string> = {
  UPI: "UPI", IMPS: "IMPS transfer", NEFT: "NEFT transfer", RTGS: "RTGS transfer", ATM: "Cash withdrawal", Card: "Card", Cheque: "Cheque",
  Interest: "Interest", Charges: "Bank charges", Mandate: "Auto-debit", Other: "Bank entry",
};

export interface ListedTxn {
  id: number;
  txnDate: string;
  amountMinor: number;
  narration: string | null;
  merchant: string | null;
  note: string | null;
  category: string | null;
  flow: Flow;
  accountLabel?: string;
  /** Both legs of a move between own accounts share it; such a row has no tag of its own. */
  transferGroup?: string | null;
  /** What counts of it once refunds and shares are taken off, in paise. */
  countedMinor?: number;
}

/** Names that say how it was paid, for want of who. */
const KINDS = new Set(Object.values(RAIL_WORDS));
export const isKind = (name: string) => KINDS.has(name);

/** Who a row paid or came from: the source's payee, else read off the bank text, else how it was paid. */
export function payee(t: Pick<ListedTxn, "narration" | "merchant">): string {
  const rail = narrationRail(t.narration);
  if (rail === "Interest" || rail === "Charges") return RAIL_WORDS[rail]!;
  return (t.merchant ? tidyName(t.merchant) : null) ?? payeeFromNarration(t.narration) ?? RAIL_WORDS[rail]!;
}
