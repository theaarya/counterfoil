// Fund overlap and look-through exposure from each fund's disclosed holdings. Pure: values and weights in, shares out.

export interface FundHolding {
  isin: string;
  name: string;
  asset: string;
  /** % of the fund's net assets. */
  weight: number;
}

export interface HeldFund {
  id: number;
  name: string;
  /** What the family holds in it, in rupees. */
  value: number;
  holdings: FundHolding[];
}

export interface DirectStock {
  isin: string;
  name: string;
  value: number;
}

const EQUITY = new Set(["Equity", "Foreign Equity"]);
/** Funds with less equity than this (% of assets), such as gold or debt funds, are left out of pairs. */
const MIN_EQUITY = 10;

export interface Pair {
  a: string;
  b: string;
  /** Share of the two portfolios that is the same, in % (sum over shared stocks of the smaller weight). */
  overlap: number;
  common: number;
}

const equity = (f: HeldFund) => f.holdings.filter((h) => EQUITY.has(h.asset));

/** Every pair of equity funds, most alike first. */
export function pairOverlaps(funds: HeldFund[]): Pair[] {
  const eq = funds.map((f) => ({ f, w: new Map(equity(f).map((h) => [h.isin, h.weight])) })).filter(({ w }) => [...w.values()].reduce((s, x) => s + x, 0) >= MIN_EQUITY);
  const pairs: Pair[] = [];
  for (let i = 0; i < eq.length; i++) {
    for (let j = i + 1; j < eq.length; j++) {
      const a = eq[i] as (typeof eq)[number];
      const b = eq[j] as (typeof eq)[number];
      let overlap = 0;
      let common = 0;
      for (const [isin, wa] of a.w) {
        const wb = b.w.get(isin);
        if (wb === undefined) continue;
        overlap += Math.min(wa, wb);
        common++;
      }
      pairs.push({ a: a.f.name, b: b.f.name, overlap, common });
    }
  }
  return pairs.sort((x, y) => y.overlap - x.overlap);
}

export interface Exposure {
  isin: string;
  name: string;
  /** Share of everything held in these funds and shares, 0 to 1. */
  share: number;
  /** Funds holding it, and whether it is also held directly. */
  via: string[];
  direct: boolean;
}

export interface LookThrough {
  total: number;
  top: Exposure[];
  /** Share held through the top rows together, 0 to 1. */
  topShare: number;
  /** Share in foreign shares, 0 to 1. */
  abroadShare: number;
}

/** Each stock's share of what is held in funds and shares together, biggest first. */
export function lookThrough(funds: HeldFund[], direct: DirectStock[], count = 10): LookThrough {
  const total = funds.reduce((s, f) => s + f.value, 0) + direct.reduce((s, d) => s + d.value, 0);
  const byIsin = new Map<string, Exposure & { value: number }>();
  let abroad = 0;
  const add = (isin: string, name: string, value: number, via: string | null) => {
    const e = byIsin.get(isin) ?? { isin, name, share: 0, via: [], direct: false, value: 0 };
    e.value += value;
    if (via) e.via.push(via);
    else e.direct = true;
    byIsin.set(isin, e);
  };
  for (const f of funds) {
    for (const h of equity(f)) {
      const value = (f.value * h.weight) / 100;
      add(h.isin, h.name, value, f.name);
      if (h.asset === "Foreign Equity") abroad += value;
    }
  }
  for (const d of direct) add(d.isin, d.name, d.value, null);
  const ranked = [...byIsin.values()].sort((a, b) => b.value - a.value);
  const top = ranked.slice(0, count).map(({ value, ...e }) => ({ ...e, share: total > 0 ? value / total : 0 }));
  return { total, top, topShare: top.reduce((s, e) => s + e.share, 0), abroadShare: total > 0 ? abroad / total : 0 };
}

/** "Overlap": under 25% the funds are different, 25 to 50% partly alike, over 50% largely the same stocks. */
export const overlapWord = (pct: number) => (pct < 25 ? "different" : pct <= 50 ? "partly alike" : "largely the same");
