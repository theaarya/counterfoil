import { parseCsv, stripBom } from "../lib/csv";
import { findColumns, heading } from "./table";
import { istLocalToUtcIso } from "../lib/dates";

// Zerodha Console tradebook export (equity and MF segments share the header).
const TRADEBOOK_COLUMNS = [
  "symbol", "isin", "trade_date", "exchange", "segment", "series", "trade_type",
  "auction", "quantity", "price", "trade_id", "order_id", "order_execution_time",
] as const;

type TradebookColumn = (typeof TRADEBOOK_COLUMNS)[number];

export interface ZerodhaTrade {
  symbol: string;
  isin: string;
  segment: "EQ" | "MF";
  exchange: string;
  series: string;
  side: "buy" | "sell";
  tradeDate: string;
  executedAt: string | null;
  quantity: number;
  price: number;
  /** quantity × price in paise. */
  amountMinor: number;
  tradeId: string;
  orderId: string;
  dedupeKey: string;
}

export function parseZerodhaTradebook(csvText: string): ZerodhaTrade[] {
  return parseZerodhaGrid(parseCsv(stripBom(csvText)));
}

/** True for Zerodha's own tradebook, as CSV or as the .xlsx with account lines above the headings. */
export const isZerodhaTradebook = (grid: string[][]) => findColumns(grid, { time: /^order execution time$/, order: /^order id$/ }, ["time", "order"]) !== null;

export function parseZerodhaGrid(grid: string[][]): ZerodhaTrade[] {
  const start = findColumns(grid, { isin: /^isin$/, date: /^trade date$/ }, ["isin", "date"])?.row ?? 0;
  const [header, ...rows] = grid.slice(start);
  if (!header) return [];
  const index = new Map(header.map((name, i) => [heading(name).replaceAll(" ", "_"), i]));
  const missing = TRADEBOOK_COLUMNS.filter((column) => !index.has(column));
  if (missing.length > 0) throw new Error(`Not a Zerodha tradebook: missing ${missing.join(", ")}`);
  const cell = (row: string[], column: TradebookColumn) => (row[index.get(column) as number] ?? "").trim();

  return rows.filter((row) => row.some((c) => c !== "")).map((row, i) => {
    const segment = cell(row, "segment");
    const side = cell(row, "trade_type").toLowerCase();
    const quantity = Number(cell(row, "quantity"));
    const price = Number(cell(row, "price"));
    const tradeDate = cell(row, "trade_date");
    if (segment !== "EQ" && segment !== "MF") throw new Error(`Row ${i + 2}: unknown segment`);
    if (side !== "buy" && side !== "sell") throw new Error(`Row ${i + 2}: unknown trade_type`);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price < 0) {
      throw new Error(`Row ${i + 2}: bad quantity or price`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) throw new Error(`Row ${i + 2}: bad trade_date`);
    const exchange = cell(row, "exchange");
    const tradeId = cell(row, "trade_id");
    const orderId = cell(row, "order_id");
    return {
      symbol: cell(row, "symbol"),
      isin: cell(row, "isin"),
      segment,
      exchange,
      series: cell(row, "series"),
      side,
      tradeDate,
      executedAt: istLocalToUtcIso(cell(row, "order_execution_time")),
      quantity,
      price,
      amountMinor: Math.round(quantity * price * 100),
      tradeId,
      orderId,
      // Trade ids are unique per exchange and segment; the order id guards against reuse across years.
      dedupeKey: `zerodha:${segment}:${exchange}:${tradeId}:${orderId}`,
    };
  });
}

export interface InstrumentGuess {
  kind: "stock" | "etf" | "mf";
  assetClass: "equity" | "gold";
  ticker: string | null;
}

/**
 * First guess at what a tradebook symbol is. ⚠ Heuristic: ETF and gold detection go by symbol
 * (GOLDBEES, NIFTYBEES, …); MF asset class is refined from AMFI's scheme category later.
 * Yahoo ticker: NSE if the ISIN ever traded there, else BSE (⚠ BSE-only symbols on Yahoo unverified).
 */
export function guessInstrument(symbol: string, segment: "EQ" | "MF", tradedOnNse: boolean): InstrumentGuess {
  if (segment === "MF") return { kind: "mf", assetClass: "equity", ticker: null };
  const upper = symbol.toUpperCase();
  const isEtf = /BEES$|ETF|CASE$|IETF$/.test(upper);
  const assetClass = upper.includes("GOLD") ? "gold" : "equity";
  return { kind: isEtf ? "etf" : "stock", assetClass, ticker: `${upper}.${tradedOnNse ? "NS" : "BO"}` };
}
