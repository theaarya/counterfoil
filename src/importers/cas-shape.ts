import { cellDate } from "./statement";

// What the browser keeps of a CAS before it is sent on: what is held, and the trades behind it. Names, PAN, address, email and
// phone number are in the PDF too; they are dropped here, on the device that opened it.

export interface CasTrade {
  date: string;
  units: number;
  amount: number | null;
  nav: number | null;
}
export interface CasFund {
  folio: string;
  isin: string | null;
  name: string;
  /** Units before the statement's first trade: above nought, its history is not all here. */
  open: number;
  units: number;
  nav: number | null;
  cost: number | null;
  trades: CasTrade[];
}
export interface CasDemat {
  /** The broker's name, and the last four digits of the account. */
  broker: string;
  last4: string;
  holdings: { isin: string; name: string; units: number; price: number | null; cost: number | null }[];
}
export interface CasFile {
  kind: "cas";
  to: string;
  funds: CasFund[];
  demats: CasDemat[];
  /** How many notes the reader made: units that didn't add up, lines it couldn't place. */
  notes: number;
}
export interface TextFile {
  kind: "lines";
  lines: string[];
}
export type PdfRead = CasFile | TextFile;

type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** casparser's reading (its JSON) → the part Counterfoil keeps. */
export function keepOfCas(read: Json): CasFile {
  const funds = list(read.folios).flatMap((folio) =>
    list(folio.schemes).map((s): CasFund => {
      const valued = (s.valuation ?? {}) as Json;
      return {
        folio: text(folio.folio).replace(/\s/g, ""), isin: text(s.isin) || null, name: text(s.scheme), open: num(s.open) ?? 0, units: num(s.close) ?? 0, nav: num(valued.nav), cost: num(valued.cost),
        trades: list(s.transactions).flatMap((t) => (num(t.units) ? [{ date: text(t.date), units: num(t.units) as number, amount: num(t.amount), nav: num(t.nav) }] : [])),
      };
    }),
  );
  const demats = list(read.accounts).map((a): CasDemat => ({
    broker: text(a.name),
    last4: (text(a.client_id) || text(a.dp_id)).replace(/\D/g, "").slice(-4),
    holdings: [
      ...list(a.equities).map((h) => ({ isin: text(h.isin), name: text(h.name), units: num(h.num_shares) ?? 0, price: num(h.price), cost: null })),
      ...list(a.mutual_funds).map((h) => ({ isin: text(h.isin), name: text(h.name), units: num(h.balance) ?? 0, price: num(h.nav), cost: num(h.total_cost) })),
      ...list(a.bonds).map((h) => ({ isin: text(h.isin), name: text(h.name), units: num(h.num_bonds) ?? 0, price: num(h.market_price) ?? (num(h.value) !== null && num(h.num_bonds) ? (num(h.value) as number) / (num(h.num_bonds) as number) : null), cost: null })),
    ].filter((h) => h.isin !== "" && h.units > 0),
  }));
  // The day it runs to: printed as "30-Nov-2026", and left out of some, where the units' own date says it.
  const to = [text(((read.statement_period ?? {}) as Json).to), ...list(read.folios).flatMap((f) => list(f.schemes).map((s) => text(((s.valuation ?? {}) as Json).date)))].map((d) => cellDate(d)).find((d) => d !== null);
  if (!to) throw new Error("no date");
  return { kind: "cas", to, funds, demats, notes: Array.isArray(read.parse_warnings) ? read.parse_warnings.length : 0 };
}
