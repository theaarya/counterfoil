// FIFO lots per (account, instrument) from buys, sells, bonuses and splits.
// Cost and proceeds are in minor units of the instrument's currency; fees go into cost (buy) or out of proceeds (sell).

export interface FifoTxn {
  id: number;
  date: string;
  executedAt?: string | null;
  kind: "buy" | "sell" | "bonus" | "split";
  quantity: number;
  amountMinor: number;
  feesMinor: number;
  /** A split known only as new units per old unit (the exchange's), rather than as the units it added. */
  ratio?: number;
}

export interface OpenLot {
  buyTxnId: number;
  acquiredOn: string;
  quantity: number;
  costPerUnitMinor: number;
}

export interface RealisedLot {
  buyTxnId: number;
  sellTxnId: number;
  quantity: number;
  acquiredOn: string;
  soldOn: string;
  costMinor: number;
  proceedsMinor: number;
}

export interface FifoResult {
  open: OpenLot[];
  realised: RealisedLot[];
  /** Sells larger than the known open quantity (missing history or a corporate action). */
  oversold: { sellTxnId: number; quantity: number }[];
}

// MF units carry up to 6 decimals; anything smaller is float noise.
const QUANTITY_EPSILON = 1e-6;

export function runFifo(txns: FifoTxn[]): FifoResult {
  const ordered = [...txns].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.executedAt ?? "").localeCompare(b.executedAt ?? "") || a.id - b.id,
  );
  // Lots in buy order; `head` is the oldest still open. Advancing an index instead of
  // Array.shift() keeps a long sell history O(n) rather than O(n²).
  const open: OpenLot[] = [];
  let head = 0;
  const realised: RealisedLot[] = [];
  const oversold: FifoResult["oversold"] = [];

  for (const txn of ordered) {
    if (txn.kind === "buy" || txn.kind === "bonus") {
      const cost = txn.kind === "bonus" ? 0 : txn.amountMinor + txn.feesMinor;
      open.push({ buyTxnId: txn.id, acquiredOn: txn.date, quantity: txn.quantity, costPerUnitMinor: cost / txn.quantity });
      continue;
    }
    if (txn.kind === "split") {
      // quantity = shares added by the split; spread over open lots, cost basis unchanged.
      const live = open.slice(head);
      const held = live.reduce((n, lot) => n + lot.quantity, 0);
      if (held <= QUANTITY_EPSILON) continue;
      const ratio = txn.ratio ?? (held + txn.quantity) / held;
      for (const lot of live) {
        lot.quantity *= ratio;
        lot.costPerUnitMinor /= ratio;
      }
      continue;
    }
    let remaining = txn.quantity;
    const proceedsPerUnit = (txn.amountMinor - txn.feesMinor) / txn.quantity;
    while (remaining > QUANTITY_EPSILON && head < open.length) {
      const lot = open[head] as OpenLot;
      const used = Math.min(lot.quantity, remaining);
      realised.push({
        buyTxnId: lot.buyTxnId,
        sellTxnId: txn.id,
        quantity: used,
        acquiredOn: lot.acquiredOn,
        soldOn: txn.date,
        costMinor: Math.round(used * lot.costPerUnitMinor),
        proceedsMinor: Math.round(used * proceedsPerUnit),
      });
      lot.quantity -= used;
      remaining -= used;
      if (lot.quantity <= QUANTITY_EPSILON) head++;
    }
    if (remaining > QUANTITY_EPSILON) oversold.push({ sellTxnId: txn.id, quantity: remaining });
  }
  return { open: open.slice(head), realised, oversold };
}
