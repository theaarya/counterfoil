import { parseCsv, stripBom } from "../lib/csv";
import { readFirstSheet, sheetNames } from "../lib/xlsx";

// Any file with rows and columns → a grid of text: CSV, tab-separated, .xlsx, and the web page or tab-separated text many
// banks save under an .xls name.

const ZIP_START = [0x50, 0x4b];
const OLD_EXCEL_START = [0xd0, 0xcf, 0x11, 0xe0];
const startsWith = (bytes: Uint8Array, start: number[]) => start.every((b, i) => bytes[i] === b);

/** A file that can't be read; the message says what to do instead and is safe to show. */
export class FileError extends Error {
  override name = "FileError";
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " };
const htmlText = (html: string) =>
  html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&(#\d+|\w+);/g, (all, e: string) => (e.startsWith("#") ? String.fromCodePoint(Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? all)));
const htmlGrid = (html: string) => [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...(r[1] ?? "").matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => htmlText(c[1] ?? "").trim()));

/** The mark that parts most of the first lines into columns: a comma, a tab, a semicolon, or HDFC's and others' "|" or "~". */
function separatorOf(text: string): string {
  const head = text.split(/\r?\n/, 60);
  const score = (mark: string) => head.reduce((most, line) => Math.max(most, line.split(mark).length), 0);
  return ["\t", "|", "~", ";"].reduce((best, mark) => (score(mark) > score(best) ? mark : best), ",");
}

/** Sheets of an Excel file after the first, which readTable leaves unread. */
export const otherSheets = async (bytes: Uint8Array): Promise<string[]> => (startsWith(bytes, ZIP_START) ? (await sheetNames(bytes)).slice(1) : []);

export async function readTable(bytes: Uint8Array): Promise<string[][]> {
  if (startsWith(bytes, OLD_EXCEL_START)) throw new FileError("This is an old Excel file, or one with a password. Open it in Excel, Numbers or Google Sheets and save it as .xlsx or CSV, then add that.");
  if (startsWith(bytes, ZIP_START)) return readFirstSheet(bytes);
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = stripBom(new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(bytes));
  if (/<t[dr]\b/i.test(text)) return htmlGrid(text);
  const separator = separatorOf(text);
  return separator === "," ? parseCsv(text) : text.split(/\r?\n/).filter((l) => l.trim() !== "").map((l) => l.split(separator).map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
}

/** Lower case, one space between words, no dots, slashes or brackets: "Withdrawal Amt.(INR)" → "withdrawal amt inr". */
export const heading = (text: string | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();

/** The first row that has every needed column, and where each column is. Banks and brokers put lines of their own above it. */
export function findColumns<C extends string>(grid: string[][], patterns: Record<C, RegExp>, needed: readonly C[]): { row: number; at: Partial<Record<C, number>> } | null {
  const names = Object.keys(patterns) as C[];
  for (const [row, cells] of grid.entries()) {
    const headings = cells.map(heading);
    const at: Partial<Record<C, number>> = {};
    for (const name of names) {
      const i = headings.findIndex((h, n) => patterns[name].test(h) && !Object.values(at).includes(n));
      if (i >= 0) at[name] = i;
    }
    if (needed.every((name) => at[name] !== undefined)) return { row, at };
  }
  return null;
}
