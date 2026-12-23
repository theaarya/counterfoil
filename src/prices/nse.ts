import { classify, type Holding } from "../importers/holdings";
import { FileError } from "../importers/table";
import { BROWSER_USER_AGENT, type Fetcher, fetchText, SOURCE_URLS } from "./sources";

// The NSE's own lists of every share and ETF: SYMBOL first on each line, the ISIN further on. Searched as text, as parsing
// 2,000 lines for a few would cost far more.

export async function nseLists(fetcher: Fetcher): Promise<string> {
  const headers = { headers: { "User-Agent": BROWSER_USER_AGENT } };
  return (await Promise.all([fetchText(fetcher, SOURCE_URLS.nseShares, headers), fetchText(fetcher, SOURCE_URLS.nseEtfs, headers)])).join("\n");
}

export function nseSymbolIn(lists: string, isin: string): string | null {
  const at = lists.indexOf(`,${isin},`);
  if (at < 0) return null;
  const line = lists.slice(lists.lastIndexOf("\n", at) + 1, at);
  return line.slice(0, line.indexOf(",")).replaceAll('"', "").trim() || null;
}

export function nseIsinIn(lists: string, symbol: string): string | null {
  const at = `\n${lists}`.indexOf(`\n${symbol.toUpperCase()},`);
  return at < 0 ? null : (/,(IN[A-Z0-9]{9}\d),/.exec(`${lists.slice(at).split("\n", 1)[0]},`)?.[1] ?? null);
}

/**
 * Indian shares given by symbol alone get their ISIN: only that tells that a share here and one in a CAS are the same, and
 * without it the two would be counted twice. Those not on the NSE come back in `unknown`.
 */
export async function withIsins(holdings: Holding[], fetcher: Fetcher): Promise<{ holdings: Holding[]; unknown: string[] }> {
  const bare = (h: Holding) => h.isin === null && h.currency === "INR";
  if (!holdings.some(bare)) return { holdings, unknown: [] };
  const lists = await nseLists(fetcher).catch(() => {
    throw new FileError("This lists shares without their ISIN, and the NSE's list to look them up couldn't be read just now. Try again later, or add a file that has the ISINs.");
  });
  const unknown: string[] = [];
  const found = holdings.flatMap((h) => {
    if (!bare(h)) return [h];
    const isin = nseIsinIn(lists, h.symbol);
    if (isin) return [{ ...h, isin, ...classify(isin, h.symbol, h.name, h.currency, false) }];
    unknown.push(h.name ?? h.symbol);
    return [];
  });
  return { holdings: found, unknown };
}
