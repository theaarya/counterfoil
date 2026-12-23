import { parseCsv, stripBom } from "../lib/csv";
import { FileError, findColumns } from "./table";
import { withOrdinalKeys } from "./types";
import { isZerodhaTradebook, parseZerodhaGrid, parseZerodhaTradebook, type ZerodhaTrade } from "./zerodha";

// Trades pasted as text: Zerodha's tradebook export, or a plain sheet with Date, Symbol, Type, Units and Price.

// Splits come from the exchange by themselves.
export const TRADE_KINDS = ["buy", "sell", "dividend", "bonus"] as const;
export type TradeKind = (typeof TRADE_KINDS)[number];

export interface PlainTrade {
  date: string;
  /** Exchange symbol, ISIN, fund (AMFI) code or Yahoo ticker. */
  symbol: string;
  kind: TradeKind;
  units: number;
  /** Per unit; a dividend's is what each unit was paid. */
  price: number;
  fees: number;
}

const KIND_WORDS: Record<string, TradeKind> = {
  buy: "buy", b: "buy", sip: "buy", vest: "buy", purchase: "buy", bought: "buy", sell: "sell", s: "sell", sold: "sell", redeem: "sell", redemption: "sell", dividend: "dividend", bonus: "bonus",
};
const COLUMNS = { date: ["date", "trade date", "trade_date"], symbol: ["symbol", "isin", "ticker", "stock", "fund"], kind: ["type", "trade type", "trade_type", "side", "action"], units: ["units", "quantity", "qty", "shares"], price: ["price", "nav"], fees: ["fees", "charges", "commission"] } as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** 2026-04-25, 25/04/2026, 25-04-2026 or 25 Apr 2026. Day comes before month, as written in India. */
export function readDate(text: string): string | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  const local = /^(\d{1,2})[/\- ](\d{1,2}|[a-z]{3})[a-z]*[/\-, ]+(\d{4})$/i.exec(text.trim());
  const month = local ? (/^\d+$/.test(local[2] as string) ? Number(local[2]) : MONTHS.indexOf((local[2] as string).toLowerCase()) + 1) : 0;
  const [y, m, d] = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : local ? [Number(local[3]), month, Number(local[1])] : [0, 0, 0];
  const date = new Date(Date.UTC(y, m - 1, d));
  // A date that rolls over (31 April, month 13) was not a date.
  return y > 1900 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

const readNumber = (text: string) => (text.trim() === "" ? Number.NaN : Number(text.replace(/[₹$,\s]/g, "")));

const tabbed = (text: string) => text.split(/\r?\n/).filter((l) => l.trim() !== "").map((l) => l.split("\t"));

export function parseTrades(text: string): PlainTrade[] {
  const plain = stripBom(text);
  // Cells copied from Sheets or Excel arrive with tabs between them.
  const [header, ...rows] = plain.split("\n", 1)[0]?.includes("\t") ? tabbed(plain) : parseCsv(plain);
  if (!header) throw new Error("Nothing was pasted");
  const names = header.map((h) => h.trim().toLowerCase());
  if (names.includes("order_execution_time")) return parseZerodhaTradebook(text).map((t) => ({ date: t.tradeDate, symbol: t.isin, kind: t.side, units: t.quantity, price: t.price, fees: 0 }));
  const at = (column: keyof typeof COLUMNS) => names.findIndex((n) => (COLUMNS[column] as readonly string[]).includes(n));
  const missing = (["date", "symbol", "kind", "units", "price"] as const).filter((c) => at(c) < 0);
  if (missing.length > 0) throw new Error(`The first line needs these headings: Date, Symbol, Type, Units, Price (missing: ${missing.map((m) => (m === "kind" ? "type" : m)).join(", ")})`);
  return rows.map((row, i) => {
    const cell = (column: keyof typeof COLUMNS) => (row[at(column)] ?? "").trim();
    const date = readDate(cell("date"));
    const kind = KIND_WORDS[cell("kind").toLowerCase()];
    // Some sheets write a sale as minus units; a minus on anything else is a slip.
    const signed = readNumber(cell("units"));
    const units = kind === "sell" ? Math.abs(signed) : signed;
    // Units given free have no price.
    const free = kind === "bonus";
    const price = free && cell("price") === "" ? 0 : readNumber(cell("price"));
    const fees = at("fees") < 0 || cell("fees") === "" ? 0 : Math.abs(readNumber(cell("fees")));
    if (!date) throw new Error(`Line ${i + 2}: the date is not one`);
    if (!kind) throw new Error(`Line ${i + 2}: type should be Buy, Sell, Dividend or Bonus`);
    if (cell("symbol") === "" || !(units > 0) || !(free ? price >= 0 : price > 0) || !Number.isFinite(fees)) throw new Error(`Line ${i + 2}: symbol, units or price is missing`);
    return { date, symbol: cell("symbol"), kind, units, price, fees };
  });
}

// A broker's own trades or orders file, by its headings. Shares and funds in India carry an ISIN, which says for certain what was traded.
const FILE_COLUMNS = {
  date: /^(trade|order|execution|transaction)? ?date\b|^execution date/,
  isin: /^isin/,
  symbol: /^(symbol|trading ?symbol|scrip( code| name)?|stock symbol)$/,
  name: /(stock|company|scheme|security|fund|scrip) ?name|^(name|company|scheme|security|instrument)$/,
  side: /^(trade |order |transaction )?type$|^side$|buy ?\/? ?sell|^action$/,
  units: /^(quantity|qty|units|shares|traded (quantity|qty)|executed (quantity|qty))\b/,
  price: /^(price|nav|rate|trade price|average price|avg price|traded price)\b/,
  value: /^(value|amount|trade value|total value)\b/,
  status: /status$/,
  id: /^(trade|exchange order|order) ?(id|no|number)$/,
} as const;

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const FUND_ISIN = /^INF/;

export function isTradeFile(grid: string[][]): boolean {
  return isZerodhaTradebook(grid) || findColumns(grid, FILE_COLUMNS, ["date", "side", "units"]) !== null;
}

/** Buys and sales from a broker's file. Orders that didn't go through are left out. */
export function parseTradeFile(grid: string[][]): ZerodhaTrade[] {
  if (isZerodhaTradebook(grid)) return parseZerodhaGrid(grid);
  const found = findColumns<keyof typeof FILE_COLUMNS>(grid, FILE_COLUMNS, ["date", "side", "units"]);
  if (!found || (found.at.price === undefined && found.at.value === undefined)) throw new FileError("This trades file needs columns for the date, buy or sell, the quantity and the price.");
  if (found.at.isin === undefined) throw new FileError("This trades file has no ISIN column, so what was traded can't be told for certain. Add the trades under Wealth, Buys and sales, or add the broker's holdings file.");
  const rows = grid.slice(found.row + 1).flatMap((cells, i): Omit<ZerodhaTrade, "dedupeKey">[] => {
    const cell = (c: keyof typeof FILE_COLUMNS) => (cells[found.at[c] ?? -1] ?? "").trim();
    const isin = cell("isin").toUpperCase();
    if (!ISIN.test(isin)) return [];
    if (cell("status") !== "" && !/execut|complete|success|traded|allot/i.test(cell("status"))) return [];
    const date = readDate(cell("date").replace(/[ T,]+\d{1,2}:\d{2}.*$/, ""));
    const side = KIND_WORDS[cell("side").toLowerCase()];
    const quantity = Math.abs(readNumber(cell("units")));
    const value = Math.abs(readNumber(cell("value")));
    const price = found.at.price !== undefined ? readNumber(cell("price")) : value / quantity;
    if (!date || (side !== "buy" && side !== "sell") || !(quantity > 0) || !(price > 0)) throw new FileError(`Row ${found.row + i + 2} of this file couldn't be read, so nothing was added.`);
    const id = cell("id");
    return [{ symbol: cell("symbol") || cell("name") || isin, isin, segment: FUND_ISIN.test(isin) ? "MF" : "EQ", exchange: /bse/i.test(cells.join(" ")) ? "BSE" : "NSE", series: "", side, tradeDate: date, executedAt: null, quantity, price, amountMinor: Math.round(quantity * price * 100), tradeId: id, orderId: id }];
  });
  if (rows.length === 0) throw new FileError("No completed trades were found in this file.");
  return withOrdinalKeys(rows, (t) => `file:${t.isin}:${t.tradeDate}:${t.side}:${t.quantity}:${t.price}:${t.tradeId}`).map(({ row, key }) => ({ ...row, dedupeKey: key }));
}
