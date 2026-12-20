// Rule lab: backtests the rules counterfoil may show on public Indian and US data and writes rules/reports/*.md.
// Reads only keyless public sources; downloads are cached in scripts/.lab-cache (gitignored), so reruns are
// offline and repeat exactly. No personal data: every run is a notional ₹20,000 monthly SIP.
//
//   npm run lab              (npm run lab -- --refresh downloads again)

import { execFileSync } from "node:child_process";
import dns from "node:dns";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emaTopupWindows, EMA_DAYS, type TopupWindow } from "../src/lab/emaTopup";
import { reviewRows, LOOKBACK_WINDOWS, type FundSeries, type ReviewRow } from "../src/lab/fundReview";
import { quantile, riskStats, sipXirr } from "../src/lab/metrics";
import { adjustUnitChanges, alignMonthly, assertNoJumps, levelsFromReturns, monthEnds, parseFamaFrenchMarket, parseFredCsv, shiftMonth, type DailyPoint, type MonthPoint, type UnitChange } from "../src/lab/series";
import { mulberry32, resampleMarket, simulate, weights, type Costs, type Market, type SimOptions, type SimResult, type Strategy } from "../src/lab/simulate";
import { allIn, CORE, faberSell, fixedBands, fixedFlows, rotation, smaNewMoney, usTilt } from "../src/lab/strategies";
import { taxRules } from "../src/lab/tax";
import { CLIENT_USER_AGENT, parseMfapiHistory, SOURCE_URLS } from "../src/prices/sources";

// mfapi.in doesn't answer over IPv6 from this network; Node tries IPv6 first.
dns.setDefaultResultOrder("ipv4first");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "scripts/.lab-cache");
const REPORTS = path.join(ROOT, "rules/reports");
const REFRESH = process.argv.includes("--refresh");

const SOURCES = {
  /** UTI Nifty 50 Index Fund, Regular, Growth: the longest Nifty 50 total-return series with fees taken out. */
  india: { code: "100822", name: "UTI Nifty 50 Index Fund (Regular, Growth)" },
  gold: { code: "106193", name: "Kotak Gold ETF" },
  debt: { code: "100868", name: "HDFC Liquid Fund (Regular, Growth)" },
  famaFrench: "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Research_Data_Factors_CSV.zip",
  fredInr: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXINUS",
} as const;

const HISTORY_FROM = "2006-01-01";
const MONTHLY = 20_000;
/** 30% slab with 4% cess; the person-by-person version comes with the tax engine. */
const SLAB = 0.312;
const US_ANNUAL_DRAG = 0.006;
const US_FX_COST = 0.0025;
const MF_STAMP_DUTY = 0.00005;
const ETF_STAMP_DUTY = 0.00015;
const BOOTSTRAP_PATHS = 500;
const BOOTSTRAP_SEED = 20261213;
const FUND_CONCURRENCY = 4;
const LARGE_CAP_SECTION = /Large Cap Fund\)\s*$/;

const tax = taxRules(SLAB);
const costs: Costs = {
  buy: weights({ india: MF_STAMP_DUTY, us: US_FX_COST, gold: ETF_STAMP_DUTY, debt: MF_STAMP_DUTY }),
  sell: weights({ us: US_FX_COST }),
};
const options: SimOptions = { monthly: MONTHLY, tax, costs };

// ── data ──────────────────────────────────────────────────────────────────────────────────────────────

async function cached(name: string, url: string): Promise<Buffer> {
  const file = path.join(CACHE, name);
  if (!REFRESH && existsSync(file)) return readFileSync(file);
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { "user-agent": CLIENT_USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      writeFileSync(file, body);
      return body;
    } catch (err) {
      if (attempt >= 3) throw new Error(`${name} (${url}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

const today = new Date().toISOString().slice(0, 10);
/** Unit changes undone, by fund name, for the reports. */
const unitChanges = new Map<string, UnitChange[]>();

/** A fund's daily NAVs from mfapi with unit changes undone. */
async function mfapiDaily(code: string, name: string): Promise<DailyPoint[]> {
  const raw = parseMfapiHistory(JSON.parse((await cached(`mf-${code}.json`, SOURCE_URLS.mfapiHistory(code, HISTORY_FROM, today))).toString()));
  const { points, changes } = adjustUnitChanges(raw);
  if (changes.length) unitChanges.set(name, changes);
  return points;
}

const describeChange = (c: UnitChange) => (c.factor >= 1 ? `1:${c.factor} split on ${c.date}` : `units ${Math.round(1 / c.factor)}× larger on ${c.date}`);

async function loadMarket() {
  const [india, gold, debt, famaFrenchZip, fredCsv] = await Promise.all([
    mfapiDaily(SOURCES.india.code, SOURCES.india.name),
    mfapiDaily(SOURCES.gold.code, SOURCES.gold.name),
    mfapiDaily(SOURCES.debt.code, SOURCES.debt.name),
    cached("ff-factors.zip", SOURCES.famaFrench),
    cached("fred-dexinus.csv", SOURCES.fredInr),
  ]);
  // The archive holds one CSV; funzip extracts the first member from stdin.
  const famaFrenchCsv = execFileSync("funzip", { input: famaFrenchZip, encoding: "utf8" });
  const usReturns = parseFamaFrenchMarket(famaFrenchCsv).filter((r) => r.month >= HISTORY_FROM.slice(0, 7));
  const firstUs = usReturns[0];
  if (!firstUs) throw new Error(`Fama-French: no months from ${HISTORY_FROM}`);
  const fx = new Map(monthEnds(parseFredCsv(fredCsv.toString())).map((p) => [p.month, p.value]));
  const usInr = levelsFromReturns(usReturns, shiftMonth(firstUs.month, -1)).flatMap((p, i) => {
    const rate = fx.get(p.month);
    return rate == null ? [] : [{ month: p.month, value: p.value * rate * (1 - US_ANNUAL_DRAG) ** (i / 12) }];
  });
  const sleeves = { india: monthEnds(india), us: usInr, gold: monthEnds(gold), debt: monthEnds(debt) };
  for (const [name, points] of Object.entries(sleeves)) assertNoJumps(name, points);
  const aligned = alignMonthly(sleeves);
  const market: Market = { months: aligned.months, prices: aligned.levels };
  return { market, indiaDaily: india, debtDaily: debt };
}

/** Large-cap funds' Regular Growth plans as AMFI lists them today (funds closed or merged since are missing). */
async function loadLargeCaps(): Promise<{ funds: FundSeries[]; rejected: string[] }> {
  const text = (await cached("amfi-navall.txt", SOURCE_URLS.amfiNavAll)).toString();
  const schemes: { code: string; name: string }[] = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^(Open Ended|Close Ended|Interval Fund) Schemes/.test(line)) inSection = LARGE_CAP_SECTION.test(line);
    const cols = line.split(";");
    if (!inSection || cols.length < 8) continue;
    const [code, , , name, plan, option] = cols as [string, string, string, string, string, string];
    if (plan === "Regular Plan" && /growth/i.test(option) && !/idcw|income distribution|bonus|dividend/i.test(option)) schemes.push({ code, name });
  }
  const funds: FundSeries[] = [];
  const rejected: string[] = [];
  for (let i = 0; i < schemes.length; i += FUND_CONCURRENCY) {
    const batch = schemes.slice(i, i + FUND_CONCURRENCY);
    const series = await Promise.all(batch.map(async (s) => ({ name: s.name, levels: monthEnds(await mfapiDaily(s.code, s.name)) })));
    for (const f of series) {
      try {
        assertNoJumps(f.name, f.levels);
        funds.push(f);
      } catch (err) {
        rejected.push(err instanceof Error ? err.message : String(err));
      }
    }
  }
  return { funds, rejected };
}

// ── formatting ────────────────────────────────────────────────────────────────────────────────────────

const lakh = (x: number) => `₹${(x / 100_000).toFixed(1)}L`;
const pct = (x: number | null, digits = 1) => (x == null || Number.isNaN(x) ? "–" : `${(x * 100).toFixed(digits)}%`);
const signed = (x: number, digits = 1) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(digits)}%`;
const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const write = (name: string, body: string) => writeFileSync(path.join(REPORTS, name), `${body.trim()}\n`);

function header(title: string, market: Market, extra: string[] = []): string {
  return [
    `# ${title}`,
    "",
    `Generated by \`npm run lab\` on ${today}. Data ${market.months[0]} to ${market.months.at(-1)}. Do not edit by hand.`,
    "",
    ...extra,
  ].join("\n");
}

// ── allocation ────────────────────────────────────────────────────────────────────────────────────────

function mainStrategies(): Strategy[] {
  return [
    fixedFlows(CORE),
    fixedBands(CORE),
    usTilt(CORE, 0.1),
    usTilt(CORE, 0.2),
    smaNewMoney(CORE),
    rotation(CORE),
    faberSell(CORE),
    allIn("india", "100% Nifty 50 SIP"),
    allIn("us", "100% US market SIP"),
  ];
}

function resultRow(s: Strategy, r: SimResult, base: SimResult, market: Market, from = 0) {
  const risk = riskStats(r.returns);
  return [
    s.label,
    lakh(r.afterTax),
    signed(r.afterTax / base.afterTax - 1),
    pct(sipXirr(market.months.slice(from, from + r.returns.length + 1), MONTHLY, r.afterTax)),
    pct(risk.maxDrawdown, 0),
    pct(risk.worst3y),
    risk.longestUnderwater,
    lakh(r.taxPaid),
    r.sellMonths,
  ];
}

const RESULT_HEAD = ["Strategy", "After tax", "vs fixed", "XIRR", "Worst fall", "Worst 3y/yr", "Months under peak", "Tax paid", "Months with a sale"];

function allocationReport(market: Market): string {
  const n = market.months.length;
  const strategies = mainStrategies();
  const full = strategies.map((s) => simulate(market, s, options));
  const base = full[0] as SimResult;

  // A tilt that leans to the market that did better also holds more of it on average. The control holds that
  // same average mix all along, so any gap left is timing, not just more of the winner.
  const controls = strategies
    .map((s, i) => ({ s, r: full[i] as SimResult }))
    .filter(({ s }) => s.id.startsWith("tilt-"))
    .map(({ s, r }) => {
      const control = fixedFlows(r.averageWeights, `control-${s.id}`, `Fixed mix at the tilt's average (US ${pct(r.averageWeights.us / (r.averageWeights.us + r.averageWeights.india), 0)} of equity)`);
      return { tilt: s, tiltResult: r, controlResult: simulate(market, control, options) };
    });

  const robustness = [
    ...[3, 6, 9, 12].map((l) => usTilt(CORE, 0.1, l)),
    usTilt(CORE, 0.1, 12, 1),
    ...[3, 6, 9, 12].map((l) => rotation(CORE, l)),
    rotation(CORE, 12, 1),
    smaNewMoney(CORE, 10, 1),
    faberSell(CORE, 10, 1),
  ];

  const periods: { label: string; from: string; to: string }[] = [
    { label: "2007–2013", from: market.months[0] as string, to: "2013-12" },
    { label: "2014–2019", from: "2014-01", to: "2019-12" },
    { label: `2020–${(market.months.at(-1) as string).slice(0, 4)}`, from: "2020-01", to: market.months.at(-1) as string },
  ];
  const periodRuns = periods.map((p) => {
    const span = { ...options, from: market.months.indexOf(p.from), to: market.months.indexOf(p.to) };
    if (span.from < 0 || span.to < 0) throw new Error(`Period ${p.label} is outside the data`);
    return strategies.map((s) => simulate(market, s, span).afterTax);
  });
  const periodRows = strategies.map((s, i) => [s.label, ...periodRuns.map((runs) => signed((runs[i] as number) / (runs[0] as number) - 1))]);

  const random = mulberry32(BOOTSTRAP_SEED);
  const ratios = strategies.map(() => [] as number[]);
  const falls = strategies.map(() => [] as number[]);
  for (let p = 0; p < BOOTSTRAP_PATHS; p++) {
    const shuffled = resampleMarket(market, random);
    const runs = strategies.map((s) => simulate(shuffled, s, options));
    const b = (runs[0] as SimResult).afterTax;
    runs.forEach((r, i) => {
      (ratios[i] as number[]).push(r.afterTax / b - 1);
      (falls[i] as number[]).push(riskStats(r.returns).maxDrawdown);
    });
  }

  const usShares = [0, 0.1, 0.2, 0.3, 0.5];
  const golds = [0, 0.05, 0.1, 0.15];
  const debt = CORE.debt;
  const grid = golds.map((g) => {
    const cells = usShares.map((u) => {
      const equity = 1 - debt - g;
      const r = simulate(market, fixedFlows(weights({ india: equity * (1 - u), us: equity * u, gold: g, debt })), options);
      return { afterTax: r.afterTax, fall: riskStats(r.returns).maxDrawdown };
    });
    return { g, cells };
  });

  return [
    header("Allocation: fixed mix against market timing", market, [
      `Every strategy puts the same ₹${MONTHLY.toLocaleString("en-IN")} in at each month end for ${n} months (${lakh(MONTHLY * n)}). Tax is worked out per financial year at today's rates (slab ${pct(SLAB)}) and paid out of the next SIPs, so no strategy gets extra cash. "After tax" sells everything in the last month and pays that tax too.`,
      "",
      `Core mix: India ${pct(CORE.india, 0)}, US ${pct(CORE.us, 0)}, gold ${pct(CORE.gold, 0)}, debt ${pct(CORE.debt, 0)}. "New money only" never sells; the rest sell back to target as described.`,
      "",
    ]),
    "## Whole period",
    "",
    table(RESULT_HEAD, strategies.map((s, i) => resultRow(s, full[i] as SimResult, base, market))),
    "",
    "Worst fall, worst 3 years and months under peak use the time-weighted return, so they don't depend on when money went in.",
    "",
    "## Is the tilt timing, or just more US?",
    "",
    "Each tilt against a fixed mix that holds the tilt's own average mix all along.",
    "",
    table(
      ["Tilt", "Tilt after tax", "Control after tax", "Tilt vs control", "US share of equity, tilt / control"],
      controls.map(({ tilt, tiltResult, controlResult }) => {
        const usShare = (w: SimResult["averageWeights"]) => pct(w.us / (w.us + w.india), 0);
        return [tilt.label, lakh(tiltResult.afterTax), lakh(controlResult.afterTax), signed(tiltResult.afterTax / controlResult.afterTax - 1), `${usShare(tiltResult.averageWeights)} / ${usShare(controlResult.averageWeights)}`];
      }),
    ),
    "",
    "## Does it hold in each period?",
    "",
    "After-tax wealth against the fixed mix (new money only), each period run on its own from zero.",
    "",
    table(["Strategy", ...periods.map((p) => p.label)], periodRows),
    "",
    "## Robustness: other lookbacks, and acting a month late",
    "",
    table(RESULT_HEAD, robustness.map((s) => resultRow(s, simulate(market, s, options), base, market))),
    "",
    `## Shuffled history (${BOOTSTRAP_PATHS} paths of 12-month blocks)`,
    "",
    "Each path rebuilds the period from randomly picked 12-month stretches of real joint returns. A rule that only worked because of one lucky sequence fails here. Blocks break trends longer than a year, which is hard on trend rules ⚠.",
    "",
    table(
      ["Strategy", "Median vs fixed", "Paths ahead of fixed", "10th pct vs fixed", "Median worst fall"],
      strategies.map((s, i) => {
        const r = ratios[i] as number[];
        return [s.label, signed(quantile(r, 0.5)), pct(r.filter((x) => x > 1e-9).length / r.length, 0), signed(quantile(r, 0.1)), pct(quantile(falls[i] as number[], 0.5), 0)];
      }),
    ),
    "",
    "The tilts lead here for the same reason as in the control above: they end up holding more US, and the US returned more in this data.",
    "",
    "## How much US and gold (fixed mix, new money only, debt 15%)",
    "",
    "After-tax wealth / worst fall. US share is the share of equity.",
    "",
    table(
      ["Gold \\ US share", ...usShares.map((u) => pct(u, 0))],
      grid.map(({ g, cells }) => [pct(g, 0), ...cells.map((c) => `${lakh(c.afterTax)} / ${pct(c.fall, 0)}`)]),
    ),
    "",
    "## Data and assumptions",
    "",
    `- India: ${SOURCES.india.name}, mfapi scheme ${SOURCES.india.code}, NAV after its fees.`,
    `- US: Ken French's US market return (all US stocks, dividends in) × FRED DEXINUS rupees per dollar, less ${pct(US_ANNUAL_DRAG)} a year for fund fees and dividend withholding ⚠, and ${pct(US_FX_COST, 2)} each way for currency conversion ⚠.`,
    `- Gold: ${SOURCES.gold.name}, mfapi scheme ${SOURCES.gold.code}.`,
    `- Debt: ${SOURCES.debt.name}, mfapi scheme ${SOURCES.debt.code}, taxed at slab whenever sold.`,
    ...[SOURCES.india.name, SOURCES.gold.name, SOURCES.debt.name].flatMap((name) => (unitChanges.get(name) ?? []).map((c) => `- ${name}: unit change undone, ${describeChange(c)}.`)),
    "- Tax: today's rules for every year (20% short-term equity, 12.5% long-term, ₹1.25L exemption on Indian equity, foreign shares long-term after 24 months, 4% cess, losses set off and carried 8 years). Earlier years had other rules ⚠.",
    "- Signals use month-end prices and trade at the same month end; the \"one month late\" rows act a month later.",
    "- LRS: US buying stays far below ₹10L a year at this SIP, so TCS never applies here.",
  ].join("\n");
}

function harvestReport(market: Market): string {
  const runs = [
    { label: "100% Nifty 50 SIP", strategy: allIn("india", "100% Nifty 50 SIP") },
    { label: "Core mix, new money only", strategy: fixedFlows(CORE) },
  ];
  const rows = runs.map(({ label, strategy }) => {
    const plain = simulate(market, strategy, options);
    const harvested = simulate(market, strategy, { ...options, harvest: true });
    return [label, lakh(plain.afterTax), lakh(harvested.afterTax), signed(harvested.afterTax / plain.afterTax - 1, 2), lakh(harvested.afterTax - plain.afterTax)];
  });
  return [
    header("Gains harvesting: using the ₹1.25L exemption every March", market, [
      `Each March, sell the oldest Indian equity lots held over a year until that year's long-term gains reach ₹1.25L, and buy the same back the same day. The gain is tax free and the cost resets higher, so the final sale pays less. Same ₹${MONTHLY.toLocaleString("en-IN")} SIP as the allocation report.`,
      "",
    ]),
    table(["Portfolio", "After tax, no harvest", "After tax, harvest", "Difference", "Rupees saved"], rows),
    "",
    "The exemption is per person per year, so the saving grows with the portfolio and with each family member who holds equity in their own name.",
  ].join("\n");
}

// ── 200-day EMA top-up ────────────────────────────────────────────────────────────────────────────────

function emaReport(market: Market, india: DailyPoint[], debt: DailyPoint[]): string {
  const bands = [0.02, 0, -0.05];
  const horizons = [5, 10];
  const rows: string[][] = [];
  for (const years of horizons) {
    for (const band of bands) {
      const w: TopupWindow[] = emaTopupWindows(india, debt, years, band, MONTHLY, tax);
      const diff = w.map((x) => x.topup / x.plain - 1);
      rows.push([
        `${years} years`,
        band === 0 ? "at or below the EMA" : band > 0 ? `within ${pct(band, 0)} above the EMA, or below` : `${pct(-band, 0)} or more below the EMA`,
        String(w.length),
        pct(diff.filter((d) => d > 0).length / diff.length, 0),
        signed(quantile(diff, 0.5), 2),
        signed(quantile(diff, 0.1), 2),
        signed(quantile(diff, 0.9), 2),
      ]);
    }
  }
  return [
    header(`Adding near the ${EMA_DAYS}-day EMA against a plain SIP (Nifty 50)`, market, [
      `Plain: the whole ₹${MONTHLY.toLocaleString("en-IN")} buys the Nifty 50 index fund on each month's first trading day. Top-up: half buys it, half waits in a liquid fund, and all the waiting money moves in on any day the NAV is at or below the trigger. Both sell everything at the end after tax. One window starts every month once the EMA exists.`,
      "",
    ]),
    table(["Horizon", "Trigger", "Windows", "Top-up ahead", "Median difference", "10th pct", "90th pct"], rows),
    "",
    `- Data: ${SOURCES.india.name} and ${SOURCES.debt.name}, daily NAVs from mfapi. The EMA runs on the fund's NAV, which tracks the index after fees.`,
    "- Windows overlap, so they are not independent tries ⚠.",
  ].join("\n");
}

// ── fund review ───────────────────────────────────────────────────────────────────────────────────────

function fundReport(market: Market, index: MonthPoint[], funds: FundSeries[], rejected: string[]): string {
  const decisions = Array.from({ length: 12 }, (_, i) => `${2011 + i}-12`);
  const rows: ReviewRow[] = reviewRows(index, funds, decisions);
  const trailedNext = (rs: ReviewRow[]) => rs.filter((r) => r.nextExcess < 0).length / rs.length;
  const summarise = (label: string, rs: ReviewRow[]) =>
    rs.length ? [label, String(rs.length), pct(trailedNext(rs), 0), signed(quantile(rs.map((r) => r.nextExcess), 0.5), 2)] : [label, "0", "–", "–"];
  const thresholds = [9, 7];
  const byYear = decisions.map((d) => {
    const rs = rows.filter((r) => r.decision === d);
    const flagged = rs.filter((r) => r.trailed >= 9);
    return [d.slice(0, 4), String(rs.length), String(flagged.length), flagged.length ? pct(trailedNext(flagged), 0) : "–", rs.length - flagged.length ? pct(trailedNext(rs.filter((r) => r.trailed < 9)), 0) : "–"];
  });
  return [
    header("Fund review: does trailing the index persist?", market, [
      `Large-cap funds (Regular, Growth; ${funds.length} listed by AMFI today) against ${SOURCES.india.name}. Each December 2011 to 2022, a fund is flagged when it trailed the index in at least N of its last ${LOOKBACK_WINDOWS} rolling 3-year windows. The test: over the next 3 years, do flagged funds trail more often than the rest?`,
      "",
    ]),
    table(
      ["Group", "Fund-years", "Trailed next 3 years", "Median next 3y vs index (per year)"],
      [summarise("All funds", rows), ...thresholds.flatMap((t) => [summarise(`Flagged (≥${t} of ${LOOKBACK_WINDOWS})`, rows.filter((r) => r.trailed >= t)), summarise(`Not flagged (<${t})`, rows.filter((r) => r.trailed < t))])],
    ),
    "",
    "## By year (flag at 9 of 12)",
    "",
    table(["December", "Funds", "Flagged", "Flagged trailed next 3y", "Others trailed next 3y"], byYear),
    "",
    "- Survivorship: AMFI lists only funds alive today. Funds closed or merged away, usually after trailing, are missing, which makes the flagged group look better than it was ⚠.",
    "- The same fund appears in up to 12 Decembers and the 3-year windows overlap, so these are far fewer independent tries than the fund-year count suggests ⚠.",
    "- Regular plans against a regular-plan index fund: both carry distributor fees, so the comparison is like for like.",
    ...funds.flatMap((f) => (unitChanges.get(f.name) ?? []).map((c) => `- ${f.name}: unit change undone, ${describeChange(c)}.`)),
    ...rejected.map((r) => `- Left out, NAV jump that looks like a data error: ${r}.`),
  ].join("\n");
}

// ── run ───────────────────────────────────────────────────────────────────────────────────────────────

mkdirSync(CACHE, { recursive: true });
mkdirSync(REPORTS, { recursive: true });
const { market, indiaDaily, debtDaily } = await loadMarket();
console.log(`Market ${market.months[0]}..${market.months.at(-1)} (${market.months.length} months); unit changes undone: ${[...unitChanges].map(([n, c]) => `${n} ${c.map(describeChange).join(", ")}`).join("; ")}`);
write("allocation.md", allocationReport(market));
write("harvest.md", harvestReport(market));
write("ema-topup.md", emaReport(market, indiaDaily, debtDaily));
const { funds, rejected } = await loadLargeCaps();
write("fund-review.md", fundReport(market, monthEnds(indiaDaily), funds, rejected));
console.log(`Wrote ${REPORTS}: allocation.md, harvest.md, ema-topup.md, fund-review.md (${funds.length} large-cap funds)`);
