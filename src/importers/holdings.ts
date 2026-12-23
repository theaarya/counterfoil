import { readAmount } from "./statement";
import { FileError, findColumns, heading } from "./table";
import { guessInstrument } from "./zerodha";

// What is held right now, from a broker's holdings file or its connector's answer. Both are rows under headings, so both
// are read the same way: by what the columns are called.

export interface Holding {
  isin: string | null;
  symbol: string;
  name: string | null;
  units: number;
  /** Per unit, in `currency`; null where the source doesn't say. */
  averageCost: number | null;
  price: number | null;
  currency: string;
  kind: "stock" | "etf" | "mf" | "commodity";
  assetClass: "equity" | "debt" | "gold";
  /** Yahoo's name for it, once an exchange symbol is known. */
  ticker: string | null;
}

export interface HoldingsRead {
  holdings: Holding[];
  /** Rows that couldn't be told for certain, so they were left out. */
  leftOut: number;
}

const COLUMNS = {
  isin: /^isin/,
  symbol: /^(symbol|trading ?symbol|ticker|scrip( code)?|stock symbol|instrument|instrument key)$/,
  name: /(stock|company|scheme|security|fund|scrip|display|instrument) ?name|^(name|company|security|scheme|fund|stock|description)$/,
  units: /^(total )?(quantity|qty|units|shares)( available| held)?$|^(holding|net|total|current|closing) (quantity|qty|units|balance)$|^no of (shares|units)$/,
  cost: /^(average|avg|buy average|purchase|cost)( \w+){0,2} (price|cost|nav|rate)$|^(avg|average|buy avg|cost) ?(price|cost)?$|^buy (price|average)$/,
  invested: /^(invested|buy|cost|total cost|investment)( value| amount)?$|^cost value/,
  price: /^(ltp|cmp|nav|price|closing price|current price|current nav|last price|last traded price|market price|previous closing price|latest price|close price)$/,
  value: /^(current|market|closing|present|cur|latest) ?(value|val|amount)$|^(value|market val)$/,
  exchange: /^exchange$/,
  currency: /^currency$/,
  gain: /^(unreali[sz]ed )?(pnl|p l|profit and loss|gain)$/,
} as const;
type Column = keyof typeof COLUMNS;

const ISIN = /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/;

/** What an ISIN and a name say something is. An Indian fund's ISIN starts INF, a government bond's IN0. */
export function classify(isin: string | null, symbol: string, name: string | null, currency: string, onBse: boolean): Pick<Holding, "kind" | "assetClass" | "ticker"> {
  const known = symbol !== "" && !ISIN.test(symbol) ? symbol : null;
  // Yahoo writes a US share class with a dash: BRK.B is BRK-B.
  if (currency !== "INR") return { kind: "stock", assetClass: "equity", ticker: known?.replace(/^([A-Z]+)\.([A-Z])$/, "$1-$2") ?? null };
  const words = `${symbol} ${name ?? ""}`;
  if (isin?.startsWith("IN0")) return /\bSGB|GOLD/i.test(words) ? { kind: "commodity", assetClass: "gold", ticker: null } : { kind: "stock", assetClass: "debt", ticker: null };
  const guess = known ? guessInstrument(known.replace(/\s.*$/, ""), "EQ", !onBse) : { kind: "stock" as const, assetClass: "equity" as const, ticker: null };
  const isEtf = guess.kind === "etf" || /\bETF\b|BEES\b/i.test(words);
  if (isin?.startsWith("INF") && !isEtf) return { kind: "mf", assetClass: "equity", ticker: null };
  const gold = guess.assetClass === "gold" || (isEtf && /gold/i.test(words));
  // Only a plain exchange symbol can be looked up; a company's name in its place can't.
  return { kind: isEtf ? "etf" : "stock", assetClass: gold ? "gold" : "equity", ticker: known && /^[A-Z0-9&-]+$/i.test(known) ? guess.ticker : null };
}

const TOTAL = /^(grand |sub ?)?totals?\b/i;
const FUND_WORDS = /\b(fund|direct (plan|growth)|growth plan|idcw)\b/i;
export const NEEDS_ISIN = "This file names mutual funds without their ISIN, so they can't be told apart for certain. Add your CAS instead: it has every fund you hold, on any app.";

/** `currency` is for rows that don't name their own. */
export function parseHoldingsGrid(grid: string[][], currency: string): HoldingsRead {
  const found = findColumns<Column>(grid, COLUMNS, ["units"]);
  if (!found || (found.at.isin === undefined && found.at.symbol === undefined && found.at.name === undefined))
    throw new FileError("This file wasn't recognised. It needs headings for what is held (ISIN, symbol or name) and the quantity.");
  const { at, row } = found;
  const headings = (grid[row] ?? []).map(heading);
  // Counted apart from the free ones by some brokers: bought in the last day, or given as security.
  const apart = headings.flatMap((h, i) => (/^(t1 quantity|quantity t1|qty t1|collateral quantity|quantity pledged)/.test(h) ? [i] : []));
  let leftOut = 0;
  const holdings: Holding[] = [];
  for (const cells of grid.slice(row + 1)) {
    const text = (c: Column) => (cells[at[c] ?? -1] ?? "").trim();
    const number = (c: Column): number | null => numberIn(text(c));
    const rowSymbol = text("symbol").replace(/^(NSE|BSE):/i, "").replace(/-(EQ|BE|A|B)$/i, "");
    const isin = (ISIN.exec(text("isin")) ?? ISIN.exec(rowSymbol))?.[1] ?? null;
    const free = number("units");
    if (isin === null && TOTAL.test(rowSymbol || text("name"))) continue;
    if (free === null || (isin === null && rowSymbol === "" && text("name") === "")) continue;
    const averageCost = number("cost") ?? perUnit(number("invested"), free);
    const price = number("price") ?? perUnit(number("value"), free);
    const more = apart.map((i) => numberIn((cells[i] ?? "").trim()) ?? 0);
    const units = more.some((n) => n > 0) ? withApart(free, more, averageCost, price, number("gain")) : free;
    if (units <= 0) continue;
    const name = text("name") || null;
    const own = text("currency").toUpperCase() || (isin ? (isin.startsWith("IN") ? "INR" : currency === "INR" ? null : currency) : currency);
    if (own === null || (own === "INR" && isin === null && FUND_WORDS.test(`${rowSymbol} ${name ?? ""}`))) {
      leftOut++;
      continue;
    }
    const symbol = ISIN.test(rowSymbol) ? "" : rowSymbol;
    holdings.push({ isin, symbol: symbol || name || (isin as string), name, units, averageCost, price, currency: own, ...classify(isin, symbol, name, own, /bse/i.test(text("exchange"))) });
  }
  return { holdings: merged(holdings), leftOut };
}

const perUnit = (total: number | null, units: number) => (total === null || units <= 0 ? null : total / units);

/** Units and prices keep every decimal: funds are held to the thousandth, US shares to the millionth. */
function numberIn(text: string): number | null {
  const plain = text.replace(/[₹$,\s]/g, "").replace(/^(inr|usd|rs\.?)/i, "");
  if (plain === "" || /^(-+|na|n\/a|null)$/i.test(plain)) return null;
  const n = Number(plain);
  if (Number.isFinite(n)) return n;
  const amount = readAmount(text);
  return amount === null ? null : amount / 100;
}

/** Brokers differ on whether the total already has the units kept apart. Its own gain on the row says which, when there is one. */
function withApart(free: number, more: number[], cost: number | null, price: number | null, gain: number | null): number {
  const all = free + more.reduce((s, n) => s + n, 0);
  if (cost === null || price === null || gain === null || Math.abs(price - cost) < 0.005) return all;
  const told = gain / (price - cost);
  return Math.abs(told - free) < Math.abs(told - all) ? free : all;
}

/** One row for each thing held: a broker lists a fund once for each folio. */
export function merged(holdings: Holding[]): Holding[] {
  const by = new Map<string, Holding>();
  for (const h of holdings) {
    const key = h.isin ?? `${h.currency}:${h.symbol}`;
    const had = by.get(key);
    if (!had) by.set(key, { ...h });
    else {
      const units = had.units + h.units;
      had.averageCost = had.averageCost === null || h.averageCost === null ? null : (had.averageCost * had.units + h.averageCost * h.units) / units;
      had.units = units;
      had.price ??= h.price;
    }
  }
  return [...by.values()];
}

/** Records with the same fields → a grid, headings first: `averagePrice` and `average_price` both read "average price". */
export function gridOf(rows: Record<string, unknown>[]): string[][] {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [keys.map((k) => k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("_", " ")), ...rows.map((r) => keys.map((k) => (["string", "number"].includes(typeof r[k]) ? String(r[k]) : "")))];
}
