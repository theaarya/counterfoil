import { NEWS_DAYS } from "../analysis/checks";
import { MATTERS_FROM, toneWord } from "../analysis/news";
import { Ico } from "./charts";
import type { Child, FC } from "hono/jsx";
import { overlapWord } from "../analysis/overlap";
import { isIndexFund, trackingAllowance } from "../analysis/advice";
import { fundVerdict, technicalView, type ReadingLine, type TechCheck } from "../analysis/reading";
import type { AnalystView, FundCard, FundOverlap, NewsItem, SignalRow } from "../db/markets";
import { compactInr, dayMonth, longDate, MINUS, pct, shortMonthYear } from "./format";
import { Term, type TermKey } from "./glossary";
import { Section } from "./pages";

// What research says about a fund, a share or an index: used by Wealth, Markets and a holding's own page. Numbers first, each beside its target or index with ✓/⚠;
// explanations sit behind a tap. Everything shown was computed by the collector or src/db/*. Describes; never advises.

const NUM = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
export const level = (n: number) => NUM.format(n);
export const crore = (n: number) => `${n < 0 ? MINUS : n > 0 ? "+" : ""}₹${WHOLE.format(Math.abs(n))} cr`;
/** ₹1.25 L, ₹12 L, ₹16,358: lakhs to two places so limits like ₹1.25L read exactly. */
export const lakhs = (rupees: number) => (Math.abs(rupees) >= 100_000 && Math.abs(rupees) < 10_000_000 ? `${rupees < 0 ? MINUS : ""}₹${Number((Math.abs(rupees) / 100_000).toFixed(2))}\u00a0L` : compactInr(Math.round(rupees * 100)));
export const p0 = (x: number) => pct(x, false, 0);
export const signedPct = (x: number | null) => (x === null ? "–" : pct(x, true));
export const tone = (x: number | null) => (x === null ? undefined : x >= 0 ? "gain" : "loss");
export function ordinal(value: number): string {
  const n = Math.round(value);
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}
/** 20260101 → 2026-01-01 (market_daily keeps dates as numbers). */
export const numberDate = (n: number) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;
/** "Example Flexi Cap Fund - Direct Plan - Growth" → "Example Flexi Cap Fund". */

const Mark: FC<{ ok: boolean | null }> = ({ ok }) =>
  ok === null ? (
    <span class="muted">–</span>
  ) : (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: a fix changes what a screen reader says.
    <span class={ok ? "gain" : "warn"} aria-label={ok ? "meets aim" : "misses aim"}>
      {ok ? "✓" : "⚠"}
    </span>
  );

/** A thin bar for a 0–1 share, e.g. a percentile or a 0–100 gauge. */
const Bar: FC<{ share: number }> = ({ share }) => (
  <span class="meter" aria-hidden="true">
    <span style={`width:${Math.max(0, Math.min(100, share * 100)).toFixed(1)}%`} />
  </span>
);

/** One gauge row: name and a short word on the left, the figure on the right, an optional bar under it. */
export const Gauge: FC<{ name: Child; word?: Child; value: Child; side?: Child; share?: number; valueCls?: string }> = ({ name, word, value, side, share, valueCls }) => (
  <li class="mrow">
    <span class="mline">
      <span class="name">
        {name}
        {word ? <small>{word}</small> : null}
      </span>
      <span class={valueCls ? `mk ${valueCls}` : "mk"}>{value}</span>
      <span class="pct">{side ?? ""}</span>
    </span>
    {share !== undefined ? <Bar share={share} /> : null}
  </li>
);

/** Collapsed explanations: one per page, at the bottom. */
export const Explain: FC<{ title?: string; children?: Child }> = ({ title = "What these mean", children }) => (
  <details class="tview explain">
    <summary>
      <Ico name="down" cls="sm" />
      {title}
    </summary>
    <div class="note">{children}</div>
  </details>
);

const ARROW: Record<ReadingLine["dir"], string> = { up: "▲", down: "▼", flat: "●" };
const DIR_CLS: Record<ReadingLine["dir"], string> = { up: "gain", down: "loss", flat: "muted" };

/** What the figures say together, one line per topic, by the rules of thumb behind each figure's tip. */
export const Readings: FC<{ lines: ReadingLine[] }> = ({ lines }) => (
  <div class="panel">
    <ol class="rows reading">
      {lines.map((l) => {
        const body = (
          <>
            <span class={`rmark ${DIR_CLS[l.dir]}`} aria-hidden="true">
              {ARROW[l.dir]}
            </span>
            <span class="rtext">
              <b>{l.topic}</b> {l.text}
            </span>
          </>
        );
        return <li>{l.href ? <a class="row" href={l.href}>{body}</a> : <span class="row">{body}</span>}</li>;
      })}
    </ol>
  </div>
);

const Folded: FC<{ says: string; items: (NewsItem & { label?: string })[]; today: string }> = ({ says, items, today }) => (
  <details class="tview">
    <summary>
      <Ico name="down" cls="sm" />
      {says}
    </summary>
    <NewsRows items={items} empty="" today={today} />
  </details>
);

/** Headlines that say something happened (`first` of them, older ones folded), then the price moves and opinions folded away. */
export const SortedNews: FC<{ items: (NewsItem & { label?: string })[]; empty: string; today: string; first?: number }> = ({ items, empty, today, first = Infinity }) => {
  const matters = items.filter((n) => n.matters >= MATTERS_FROM);
  const rest = items.filter((n) => n.matters < MATTERS_FROM);
  return (
    <>
      <NewsRows items={matters.slice(0, first)} empty={rest.length > 0 ? "Nothing that changes the business: only price moves and opinions." : empty} today={today} />
      {matters.length > first ? <Folded says={`${matters.length - first} earlier`} items={matters.slice(first)} today={today} /> : null}
      {rest.length > 0 ? <Folded says={`${rest.length} more: price moves and opinions`} items={rest} today={today} /> : null}
    </>
  );
};

/** Good or Bad, where the model read the headline so. */
export const Said: FC<{ tone: number | null }> = ({ tone }) => {
  const word = toneWord(tone);
  return word ? <b class={word === "good" ? "said gain" : "said loss"}>{word === "good" ? "Good" : "Bad"}</b> : null;
};

const NewsRows: FC<{ items: (NewsItem & { label?: string })[]; empty: string; today: string }> = ({ items, empty, today }) => (
  <div class="panel">
    {items.length === 0 ? (
      <p class="empty">{empty}</p>
    ) : (
      <ol class="rows">
        {items.map((n) => (
          <li>
            <a class="row" href={n.url} target="_blank" rel="noopener noreferrer">
              <span style="min-width:0">
                <span class="t wrap">{n.title}</span>
                <span class="s">
                  {n.matters >= MATTERS_FROM ? <Said tone={n.tone} /> : null}
                  {n.topic ? <b class="topic">{n.topic}</b> : null}
                  {[n.label, n.kind === "filing" ? "NSE filing" : n.publisher, dayOrToday(n.publishedAt, today), n.more > 0 ? `+${n.more} more` : null].filter(Boolean).join(" · ")}
                </span>
              </span>
            </a>
          </li>
        ))}
      </ol>
    )}
  </div>
);

/** UTC instant → its IST day, as "today" or "12 Dec". */
function dayOrToday(iso: string, today: string): string {
  const ist = new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);
  return ist === today ? "today" : dayMonth(ist);
}

const CHECK_TERMS: Record<TechCheck["key"], TermKey> = { ema200: "ema200", cross: "cross", sma50: "sma50", ret3m: "ret3m", rsi: "rsi" };

/** Five dots, one per check in a fixed order: green bullish, red bearish, grey neither. */
const Pips: FC<{ checks: TechCheck[] }> = ({ checks }) => (
  <span class="pips" aria-hidden="true">
    {checks.map((c) => (
      <i class={c.bull === null ? "n" : c.bull ? "g" : "r"} />
    ))}
  </span>
);

/**
 * Each index or holding with the direction the code reads from its checks; tap a row for every check, its value and
 * notes. `extra` adds lines under the checks (a fund's scorecard reading).
 */
export const DirectionList: FC<{ rows: SignalRow[]; empty: string; open?: boolean; hrefFor?: (s: SignalRow) => string | undefined; extra?: (s: SignalRow) => Child }> = ({ rows, empty, open, hrefFor, extra }) =>
  rows.length === 0 ? (
    <div class="panel">
      <p class="empty">{empty}</p>
    </div>
  ) : (
    <div class="panel">
      <ol class="dirs">
        {rows.map((s) => {
          const v = technicalView(s);
          const href = hrefFor?.(s);
          return (
            <li>
              <details class="dir" open={open}>
                <summary class="mrow">
                  <span class="mline">
                    <span class="name">
                      {s.label}
                      <small>{[level(s.close), s.ret1y === null ? null : `1Y ${signedPct(s.ret1y)}`, s.fromHigh > -0.0005 ? "at high" : `${pct(s.fromHigh)} from high`].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span class={`dirword ${DIR_CLS[v.dir]}`}>{v.label}</span>
                    <span class="pct">
                      <Pips checks={v.checks} />
                    </span>
                  </span>
                </summary>
                <div class="dbody">
                  <table class="data score">
                    <tbody>
                      {v.checks.map((c) => (
                        <tr>
                          <th scope="row">
                            <Term k={CHECK_TERMS[c.key]} label={c.name} />
                          </th>
                          <td class={`num ${c.bull === null ? "" : c.bull ? "gain" : "loss"}`}>{c.value}</td>
                          <td class="mark">
                            <span class={c.bull === null ? "muted" : c.bull ? "gain" : "loss"}>{c.bull === null ? "–" : c.bull ? "✓" : "✗"}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {v.notes.map((n) => (
                    <p class="note">{n}</p>
                  ))}
                  {extra?.(s)}
                  {href ? (
                    <p class="note">
                      <a href={href}>Open</a>
                    </p>
                  ) : null}
                </div>
              </details>
            </li>
          );
        })}
      </ol>
    </div>
  );

// ── Fund scorecard ─────────────────────────────────────────

/** Rules of thumb each fund is checked against (common rules of thumb, not advice). */
export const FUND_TARGETS = {
  /** Beat its index in at least this share of rolling 3-year windows. */
  beatShare: 0.6,
  /** Fall less than this share of the index's falls. */
  downCapture: 0.9,
} as const;

const Check: FC<{ name: Child; value: Child; aim: Child; ok: boolean | null; valueCls?: string }> = ({ name, value, aim, ok, valueCls }) => (
  <tr>
    <th scope="row">{name}</th>
    <td class={`num ${valueCls ?? ""}`}>{value}</td>
    <td class="num muted">{aim}</td>
    <td class="mark">
      <Mark ok={ok} />
    </td>
  </tr>
);

const ratio = (x: number | null) => (x === null ? "–" : x.toFixed(2));
const both = (a: number | null, b: number | null): a is number => a !== null && b !== null;

/** The six headline checks for a fund, null where a figure is missing. */
/** The index's return: the official total-return index from INDmoney when it has the fund, else the index fund's NAV. */
const indexReturn = (tri: number | null, proxy: number | null) => tri ?? proxy;

export function fundChecks(f: FundCard): { name: string; term: TermKey; value: string; aim: string; ok: boolean | null; tone?: string }[] {
  const index3y = indexReturn(f.benchmarkTri3y, f.benchmark3y);
  if (isIndexFund("", f.name, f.category)) {
    // An index fund's job is to match its index: how far it falls short, against what its fee explains.
    const allowed = trackingAllowance(f.expenseRatio);
    const gap = (fund: number | null, index: number | null) => (both(fund, index) ? fund - index! : null);
    const g1 = gap(f.return1y, indexReturn(f.benchmarkTri1y, f.benchmark1y));
    const g3 = gap(f.return3y, index3y);
    const aim = `≥ ${pct(-allowed, true)}`;
    return [
      { name: "Tracking 1Y", term: "tracking", value: signedPct(g1), aim, ok: g1 === null ? null : g1 >= -allowed, tone: tone(g1) },
      { name: "Tracking / yr", term: "tracking", value: signedPct(g3), aim: `${aim} · 3Y`, ok: g3 === null ? null : g3 >= -allowed, tone: tone(g3) },
      { name: "Expense", term: "expense", value: f.expenseRatio === null ? "–" : `${f.expenseRatio.toFixed(2)}%`, aim: "lower", ok: null },
      { name: "Plan", term: "plan", value: f.plan ?? "–", aim: "direct", ok: f.plan ? f.plan === "direct" : null },
    ];
  }
  return [
    { name: "Return / yr", term: "return3y", value: signedPct(f.return3y), aim: index3y === null ? "–" : `index ${signedPct(index3y)}`, ok: both(f.return3y, index3y) ? f.return3y >= index3y! : null, tone: tone(f.return3y) },
    {
      name: "In category", term: "category",
      value: f.categoryRank3y === null || f.categoryCount3y === null ? "–" : `${f.categoryRank3y} of ${f.categoryCount3y}`,
      aim: f.categoryReturn3y === null ? "–" : `avg ${signedPct(f.categoryReturn3y)}`,
      ok: both(f.return3y, f.categoryReturn3y) ? f.return3y >= f.categoryReturn3y! : null,
    },
    { name: "Beat index", term: "beat", value: f.rolling3yBeatShare === null ? "–" : p0(f.rolling3yBeatShare), aim: `≥ ${p0(FUND_TARGETS.beatShare)}`, ok: f.rolling3yBeatShare === null ? null : f.rolling3yBeatShare >= FUND_TARGETS.beatShare },
    { name: "Sharpe", term: "sharpe", value: ratio(f.sharpe3y), aim: f.benchmarkSharpe3y === null ? "–" : `index ${ratio(f.benchmarkSharpe3y)}`, ok: both(f.sharpe3y, f.benchmarkSharpe3y) ? f.sharpe3y >= f.benchmarkSharpe3y! : null },
    { name: "Down capture", term: "downCapture", value: f.downCapture3y === null ? "–" : p0(f.downCapture3y), aim: `< ${p0(FUND_TARGETS.downCapture)}`, ok: f.downCapture3y === null ? null : f.downCapture3y < FUND_TARGETS.downCapture },
    { name: "Up / down", term: "upDown", value: both(f.upCapture3y, f.downCapture3y) ? `${p0(f.upCapture3y)} / ${p0(f.downCapture3y!)}` : "–", aim: "up > down", ok: both(f.upCapture3y, f.downCapture3y) ? f.upCapture3y > f.downCapture3y! : null },
    { name: "Plan", term: "plan", value: f.plan ?? "–", aim: "direct", ok: f.plan ? f.plan === "direct" : null },
  ];
}

/** An index fund's line: does it keep up with its index, given its fee. */
function indexVerdict(f: FundCard): ReadingLine | null {
  const index = indexReturn(f.benchmarkTri1y, f.benchmark1y);
  if (!both(f.return1y, index)) return null;
  const g = f.return1y - index!;
  const ok = g >= -trackingAllowance(f.expenseRatio);
  return { topic: "Index fund", dir: ok ? "up" : "down", text: ok ? `tracks its index: ${pct(g, true)} over a year` : `trails its index by ${pct(-g)} over a year, more than its fee explains` };
}

/** An index fund is judged on how closely it follows its index, any other on beating it. */
export const fundRecord = (f: FundCard) => (isIndexFund("", f.name, f.category) ? indexVerdict(f) : fundVerdict(f, FUND_TARGETS.beatShare, FUND_TARGETS.downCapture));

const Verdict: FC<{ line: ReadingLine | null }> = ({ line }) =>
  line ? (
    <p class="verdict">
      <span class={`rmark ${DIR_CLS[line.dir]}`} aria-hidden="true">
        {ARROW[line.dir]}
      </span>
      {line.text}
    </p>
  ) : null;

export const OverlapSections: FC<{ overlap: FundOverlap; credit: string }> = ({ overlap, credit }) => {
  const { pairs, look, month } = overlap;
  if (overlap.funds === 0 || !month) return null;
  const topShare = look.top[0]?.share ?? 0;
  return (
    <>
      {pairs.length > 0 ? (
        <Section id="overlap" title="Overlap" meta={<Term k="overlap" label="same stocks" />}>
          <div class="panel">
            <ol class="meters">
              {pairs.map((p) => (
                <Gauge name={`${p.a} × ${p.b}`} word={`${p.common} shared · ${overlapWord(p.overlap)}`} value={`${Math.round(p.overlap)}%`} share={p.overlap / 100} valueCls={p.overlap > 50 ? "warn" : undefined} />
              ))}
            </ol>
          </div>
        </Section>
      ) : null}
      {look.top.length > 0 ? (
        <Section id="look-through" title="Biggest stocks" meta={<Term k="lookThrough" label="through funds and shares" />}>
          <div class="panel">
            <ol class="meters">
              {look.top.map((e) => (
                <Gauge name={e.name} word={[...e.via, e.direct ? "held directly" : null].filter(Boolean).join(" · ")} value={pct(e.share, false, 1)} share={topShare > 0 ? e.share / topShare : 0} valueCls={e.share > 0.1 ? "warn" : undefined} />
              ))}
            </ol>
          </div>
          <p class="note">{`Top ${look.top.length} together ${pct(look.topShare, false, 0)} · abroad ${pct(look.abroadShare, false, 0)} · holdings for ${shortMonthYear(month)} · Data: ${credit}`}</p>
        </Section>
      ) : null}
    </>
  );
};

/** A fund's scorecard against its index and peers, with a one-line reading; shown on the fund's own page. */
export const FundScorecard: FC<{ f: FundCard }> = ({ f }) => {
  const checks = fundChecks(f);
  const scored = checks.filter((c) => c.ok !== null);
  return (
    <>
        <Section id="scorecard" title="Scorecard" meta={scored.length > 0 ? `${scored.filter((c) => c.ok).length}/${scored.length} ✓ · 3 years` : "3 years"}>
          <Verdict line={fundRecord(f)} />
          <div class="panel">
            <table class="data score">
              <thead>
                <tr>
                  <th scope="col">3 years</th>
                  <th scope="col" class="num">
                    Fund
                  </th>
                  <th scope="col" class="num">
                    Aim
                  </th>
                  <th scope="col" class="mark">
                    <span class="sr">Meets aim</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => (
                  <Check name={<Term k={c.term} label={c.name} />} value={c.value} aim={c.aim} ok={c.ok} valueCls={c.tone} />
                ))}
              </tbody>
            </table>
          </div>
          <details class="tview">
            <summary>
              <Ico name="down" cls="sm" />
              More figures
            </summary>
            <div class="panel">
              <table class="data score">
                <tbody>
                  {[
                    ["return1y", f.return1y, indexReturn(f.benchmarkTri1y, f.benchmark1y)] as const,
                    ["return5y", f.return5y, indexReturn(f.benchmarkTri5y, f.benchmark5y)] as const,
                  ].map(([term, fund, index]) => (
                    <Check name={<Term k={term} />} value={signedPct(fund)} valueCls={tone(fund)} aim={index === null ? "–" : `index ${signedPct(index)}`} ok={both(fund, index) ? fund >= index! : null} />
                  ))}
                  <Check name={<Term k="rolling" />} value={signedPct(f.rolling3yMedian)} aim={f.rollingWindows ? `${f.rollingWindows} windows` : "–"} ok={null} />
                  <Check name={<Term k="volatility" />} value={f.volatility3y === null ? "–" : pct(f.volatility3y)} aim={f.benchmarkVolatility3y === null ? "–" : `index ${pct(f.benchmarkVolatility3y)}`} ok={null} />
                  <Check name={<Term k="sortino" />} value={ratio(f.sortino3y)} aim="higher" ok={null} />
                  <Check name={<Term k="beta" />} value={ratio(f.beta3y)} aim="≈ 1" ok={null} />
                  <Check name={<Term k="worstFall" />} value={f.maxDrawdown3y === null ? "–" : pct(f.maxDrawdown3y)} valueCls="loss" aim={f.benchmarkMaxDrawdown3y === null ? "–" : `index ${pct(f.benchmarkMaxDrawdown3y)}`} ok={both(f.maxDrawdown3y, f.benchmarkMaxDrawdown3y) ? f.maxDrawdown3y >= f.benchmarkMaxDrawdown3y! : null} />
                  <Check name={<Term k="expense" />} value={f.expenseRatio === null ? "–" : `${f.expenseRatio.toFixed(2)}%`} aim="lower" ok={null} />
                </tbody>
              </table>
            </div>
            <p class="note">{[f.benchmarkTriName ? `Index: ${f.benchmarkTriName}` : f.benchmark ? `Index: ${f.benchmark}` : "No equity index", f.historyFrom ? `NAVs since ${longDate(f.historyFrom)}` : null, `as of ${dayMonth(f.asOf)}`].filter(Boolean).join(" · ")}</p>
          </details>
        </Section>
      <Explain title="How to read this">
      <p>
        <b>Beat index</b>: share of all 3-year windows in which the fund beat its index. <b>Sharpe</b>: return above a liquid fund per
        unit of volatility, against the index's own. <b>Down capture</b>: how much of the index's falls it took. <b>Up / down</b>: rises taken against falls taken.
        <b>In category</b>: rank by 3-year return among funds of the same category, against the category average.
      </p>
      <p>
        Index returns are the official total-return index, from INDmoney. Beat index, Sharpe and capture compare daily NAVs with an index fund's, so
        dividends are in and the index carries that fund's small costs.
      </p>
      <p>Compare a fund only with its own category. One period proves little; a fund that rarely beats its index after costs may be better replaced by an index fund.</p>
      {f.expenseRatio === null ? <p>Expense ratio, category and the official index come from INDmoney, which lists direct plans only.</p> : null}
    </Explain>
    </>
  );
};

/** "StrongBuy" or "BUY" → "strong buy" / "buy". */
const consensusWord = (text: string | null) => (text ? text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() : null);

/** Under a holding's own page: its trend, analysts' view (stocks), and its headlines and filings. */
/** Stories on a holding's page before the older ones fold. */
const STORIES_SHOWN = 8;

export const HoldingResearch: FC<{ signal: SignalRow | null; analysts: AnalystView | null; card: FundCard | null; news: NewsItem[]; today: string }> = ({ signal, analysts, card, news, today }) =>
  signal || analysts || card || news.length > 0 ? (
    <div class="page">
      {signal ? (
        <Section id="direction" title="Direction" meta={<Term k="direction" label={dayMonth(signal.asOf)} />}>
          {/* The checks read the price history's daily close, which can differ a little from the price the value above uses. */}
          <DirectionList rows={[{ ...signal, label: "Daily close" }]} empty="" open />
        </Section>
      ) : null}
      {card ? <FundScorecard f={card} /> : null}
      {analysts ? (
        <Section id="analysts" title="Analysts" meta={`${analysts.analysts} · INDmoney · ${dayMonth(analysts.asOf)}`}>
          <ol class="meters">
            {analysts.buyShare !== null ? (
              <Gauge
                name={<Term k="analysts" label="Buy" />}
                word={[consensusWord(analysts.consensus), analysts.holdShare !== null && analysts.sellShare !== null ? `hold ${p0(analysts.holdShare)} · sell ${p0(analysts.sellShare)}` : null].filter(Boolean).join(" · ")}
                value={p0(analysts.buyShare)}
                share={analysts.buyShare}
              />
            ) : null}
            {analysts.targetUpside !== null ? <Gauge name={<Term k="target" />} word="mean, vs price" value={signedPct(analysts.targetUpside)} valueCls={tone(analysts.targetUpside)} /> : null}
          </ol>
        </Section>
      ) : null}
      <Section id="news" title="News" meta={`${NEWS_DAYS} days`}>
        <SortedNews items={news} empty="No headlines." today={today} first={STORIES_SHOWN} />
      </Section>
    </div>
  ) : null;
