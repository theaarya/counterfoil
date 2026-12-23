import { createContext, useContext, type Child, type FC } from "hono/jsx";
import { addDays, daysBetween } from "../lib/dates";
import { compactInr, dayMonth, inr, longDate, monthName, share } from "./format";

// Ledger charts: inline SVG, one blue for marks, recessive grid, the last point labelled, a CSS-only
// crosshair and tooltip on hover or keyboard focus, and a table view under each chart. Each chart is drawn
// twice (phone and wide viewBox) and CSS shows one, so tick text keeps its size at every width.

export const Ico: FC<{ name: string; cls?: string }> = ({ name, cls }) => (
  <svg class={cls ? `ico ${cls}` : "ico"} aria-hidden="true">
    <use href={`#i-${name}`} />
  </svg>
);

/** Status mark: always an icon plus a word nearby, never colour alone. */
export type Level = "crit" | "warn" | "info" | "ok";
const LEVEL_ICON: Record<Level, string> = { crit: "x", warn: "warn", info: "info", ok: "ok" };
export const StatusIcon: FC<{ level: Level; icon?: string }> = ({ level, icon }) => (
  <span class={level === "info" ? "muted" : level}>
    <Ico name={icon ?? LEVEL_ICON[level]} />
  </span>
);

export const TableView: FC<{ caption: string; head: string[]; rows: string[][] }> = ({ caption, head, rows }) => (
  <details class="tview">
    <summary>
      <Ico name="down" cls="sm" />
      Show as table
    </summary>
    <table class="data">
      <caption class="sr">{caption}</caption>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th scope="col" class={i > 0 ? "n" : undefined}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([first, ...rest]) => (
          <tr>
            <th scope="row">{first}</th>
            {rest.map((v) => (
              <td class="n">{v}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </details>
);

// ── Share meters ────────────────────────────────────────────────

export interface MeterRow {
  label: string;
  valueInrPaise: number;
  href?: string;
  /** Fill colour when the rows are different kinds (asset classes); the label always names the row. */
  colour?: string;
  /** A second line under the label. */
  sub?: Child;
}

/** Ranked rows with full figures and a thin bar for the share of `base` (negative rows in the loss colour). */
export const Meters: FC<{ rows: MeterRow[]; base: number; foot?: Child; empty?: string; current?: string }> = ({ rows, base, foot, empty = "Nothing yet.", current }) => (
  <div class="panel">
    {rows.length === 0 ? (
      <p class="empty">{empty}</p>
    ) : (
      <ol class="meters">
        {rows.map((r) => {
          const width = base > 0 ? Math.min(100, (Math.abs(r.valueInrPaise) / base) * 100) : 0;
          const body = (
            <>
              <span class="mline">
                <span class="name">
                  {r.label}
                  {r.sub ? <small>{r.sub}</small> : null}
                </span>
                <span class={`val${r.valueInrPaise < 0 ? " loss" : ""}`}>{inr(r.valueInrPaise)}</span>
                <span class="pct">{r.valueInrPaise > 0 ? share(r.valueInrPaise, base) : ""}</span>
              </span>
              <span class="meter" aria-hidden="true">
                <span class={r.valueInrPaise < 0 ? "neg" : ""} style={`width:${width.toFixed(2)}%${r.colour && r.valueInrPaise >= 0 ? `;background:${r.colour}` : ""}`} />
              </span>
            </>
          );
          return <li>{r.href ? <a class="mrow" href={r.href} aria-current={r.href === current ? "true" : undefined}>{body}</a> : <span class="mrow">{body}</span>}</li>;
        })}
      </ol>
    )}
    {foot ? <p class="foot">{foot}</p> : null}
  </div>
);

// ── Scales ──────────────────────────────────────────────────────

const UNITS = [
  { div: 1e9, suffix: " Cr" },
  { div: 1e7, suffix: " L" },
  { div: 1e5, suffix: "k" },
  { div: 100, suffix: "" },
];
const GRID_LINES = 3;

function niceStep(raw: number): number {
  const base = 10 ** Math.floor(Math.log10(raw));
  const f = raw / base;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * base;
}

/** Gridline values covering [min, max] in round steps, and a label for each (₹1.2 Cr, ₹50k). */
function niceTicks(min: number, max: number): { lo: number; hi: number; ticks: { v: number; label: string }[] } {
  const spread = max - min || Math.max(Math.abs(max) * 0.02, 100);
  const step = niceStep(spread / GRID_LINES);
  const lo = Math.floor(min / step) * step;
  const hi = Math.max(lo + step, Math.ceil(max / step) * step);
  const unit = UNITS.find((u) => Math.max(Math.abs(lo), Math.abs(hi)) >= u.div) ?? UNITS[UNITS.length - 1]!;
  // As many decimals as the step itself has, so a line at ₹2.5k isn't called ₹3k.
  const each = step / unit.div;
  const decimals = [0, 1].find((d) => Math.abs(each * 10 ** d - Math.round(each * 10 ** d)) < 1e-9) ?? 2;
  const ticks: { v: number; label: string }[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push({ v, label: `${v < 0 ? "−" : ""}₹${(Math.abs(v) / unit.div).toFixed(decimals)}${unit.suffix}` });
  return { lo, hi, ticks };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const TIP_H = 38;
const tipWidth = (value: string, label: string) => Math.ceil(Math.max(value.length * 7.4, label.length * 6.3) + 20);

/** Hover layer for one point: hit area, crosshair, dot and tooltip, shown by CSS on hover or focus. */
const HoverPoint: FC<{ x: number; y: number; hitX: number; hitW: number; top: number; bottom: number; W: number; value: string; label: string; bar?: boolean }> = (p) => {
  const w = tipWidth(p.value, p.label);
  const tx = r1(Math.min(Math.max(2, p.x - w / 2), p.W - w - 2));
  const ty = r1(p.y - TIP_H - 12 >= 0 ? p.y - TIP_H - 12 : p.y + 12);
  return (
    // biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: a chart point takes focus only so its value is read out.
    <g class="pt" tabindex="0" role="img" aria-label={`${p.label}: ${p.value}`}>
      <rect class="hit" x={r1(p.hitX)} y={0} width={r1(p.hitW)} height={p.bottom} />
      {p.bar ? null : <line class="xh" x1={r1(p.x)} x2={r1(p.x)} y1={p.top} y2={p.bottom} />}
      {p.bar ? null : <circle class="pd" cx={r1(p.x)} cy={r1(p.y)} r="4" />}
      <g class="tip">
        <rect x={tx} y={ty} width={w} height={TIP_H} rx="6" />
        <text class="tv" x={r1(tx + 10)} y={r1(ty + 16)}>{p.value}</text>
        <text class="tl" x={r1(tx + 10)} y={r1(ty + 30)}>{p.label}</text>
      </g>
    </g>
  );
};

/** The browser said it is a phone, so charts are drawn for a narrow screen only. */
export const OnPhone = createContext(false);

/** Draws `draw(width)` for the phone and the wide layout, and CSS shows one; a phone gets its own only. */
const TwoSizes: FC<{ draw: (width: number) => Child }> = ({ draw }) =>
  useContext(OnPhone) ? (
    <div>{draw(358)}</div>
  ) : (
    <>
      <div class="vb-n">{draw(358)}</div>
      <div class="vb-w">{draw(732)}</div>
    </>
  );

// ── Line: net worth over time ───────────────────────────────────

export interface LinePoint {
  date: string;
  valueInrPaise: number;
}

const LINE_PAD = { left: 60, right: 14, top: 30, bottom: 26 };
const LINE_H = 156;
const MAX_HOVER_POINTS = 32;
const DAY_LABEL_SPAN = 62;
const YEAR_LABEL_SPAN = 400;
const MAX_X_LABELS = 6;

/** At most MAX_HOVER_POINTS evenly spaced indices, always with the first and last. */
export function samplePoints<T>(points: T[], max = MAX_HOVER_POINTS): T[] {
  if (points.length <= max) return points;
  const picked = new Set<number>();
  for (let i = 0; i < max; i++) picked.add(Math.round((i * (points.length - 1)) / (max - 1)));
  return [...picked].map((i) => points[i]!);
}

function xLabels(first: string, last: string): { date: string; label: string }[] {
  const span = daysBetween(first, last);
  if (span <= DAY_LABEL_SPAN) {
    const n = Math.min(5, span + 1);
    return Array.from({ length: n }, (_, i) => addDays(first, Math.round((i * span) / Math.max(1, n - 1)))).map((d) => ({ date: d, label: dayMonth(d) }));
  }
  const starts: string[] = [];
  for (let d = `${first.slice(0, 7)}-01`; d <= last; d = addDays(d, 32).slice(0, 7) + "-01") if (d > first) starts.push(d);
  const every = Math.ceil(starts.length / MAX_X_LABELS);
  return starts.filter((_, i) => i % every === 0).map((d) => ({ date: d, label: span > YEAR_LABEL_SPAN ? `${monthName(d)} ${d.slice(2, 4)}` : monthName(d) }));
}

/** Swatches naming what is drawn. */
export const Legend: FC<{ items: { label: string; colour: string }[] }> = ({ items }) => (
  <p class="legend">
    {items.map((i) => (
      <span>
        <i class="sw" style={`background:${i.colour}`} />
        {i.label}
      </span>
    ))}
  </p>
);

/** `name` is what the line shows; `compare` draws a second, quieter line at the same dates (null where it has no value). */
export const LineChart: FC<{ points: LinePoint[]; label: string; empty?: string; name?: string; compare?: { label: string; values: (number | null)[] } }> = ({ points, label, empty, name = "Net worth", compare }) => {
  if (points.length < 2) return <p class="empty">{empty ?? "The line appears after the second daily valuation."}</p>;
  const first = points[0]!.date;
  const last = points[points.length - 1]!;
  const span = Math.max(1, daysBetween(first, last.date));
  const second = new Map(points.map((p, i) => [p.date, compare?.values[i] ?? null]));
  const values = [...points.map((p) => p.valueInrPaise), ...[...second.values()].filter((v) => v !== null)];
  const { lo, hi, ticks } = niceTicks(Math.min(...values), Math.max(...values));
  const axisY = LINE_H - LINE_PAD.bottom;
  const y = (v: number) => LINE_PAD.top + (1 - (v - lo) / (hi - lo)) * (axisY - LINE_PAD.top);
  const hover = samplePoints(points);
  const draw = (W: number) => {
    const plotW = W - LINE_PAD.left - LINE_PAD.right;
    const x = (d: string) => LINE_PAD.left + (daysBetween(first, d) / span) * plotW;
    const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${r1(x(p.date))} ${r1(y(p.valueInrPaise))}`).join(" ");
    const ex = x(last.date);
    const ey = y(last.valueInrPaise);
    return (
      <svg viewBox={`0 0 ${W} ${LINE_H}`} role="group" aria-label={label}>
        {ticks.map((t) => (
          <>
            <line class={t.v === lo ? "axis" : "grid"} x1={LINE_PAD.left} x2={W - LINE_PAD.right} y1={r1(y(t.v)) + 0.5} y2={r1(y(t.v)) + 0.5} />
            <text class="tick y" x={LINE_PAD.left - 8} y={r1(y(t.v) + 4)} text-anchor="end">{t.label}</text>
          </>
        ))}
        {xLabels(first, last.date).map((t) => (
          <text class="tick" x={r1(x(t.date))} y={LINE_H - 6} text-anchor="middle">{t.label}</text>
        ))}
        {compare ? (
          <path
            class="line second"
            d={points
              .flatMap((p) => (second.get(p.date) == null ? [] : [`${r1(x(p.date))} ${r1(y(second.get(p.date) as number))}`]))
              .map((at, i) => `${i === 0 ? "M" : "L"}${at}`)
              .join(" ")}
          />
        ) : null}
        <path class="line" d={path} />
        <circle class="end" cx={r1(ex)} cy={r1(ey)} r="4" />
        {/* In the band above the plot, so a steep line never runs through it. */}
        <text class="endlabel" x={r1(ex + 4)} y={LINE_PAD.top - 14} text-anchor="end">{compactInr(last.valueInrPaise)}</text>
        {hover.map((p, i) => {
          const px = x(p.date);
          const prev = i > 0 ? x(hover[i - 1]!.date) : LINE_PAD.left;
          const next = i < hover.length - 1 ? x(hover[i + 1]!.date) : W - LINE_PAD.right;
          const hitX = i > 0 ? (prev + px) / 2 : px - 8;
          const hitEnd = i < hover.length - 1 ? (px + next) / 2 : px + 8;
          return <HoverPoint x={px} y={y(p.valueInrPaise)} hitX={hitX} hitW={hitEnd - hitX} top={10} bottom={axisY} W={W} value={inr(p.valueInrPaise)} label={[longDate(p.date), compare && second.get(p.date) != null ? `${compare.label} ${inr(second.get(p.date) as number)}` : null].filter(Boolean).join(" · ")} />;
        })}
      </svg>
    );
  };
  return (
    <>
      {compare ? <Legend items={[{ label: name, colour: "var(--mark)" }, { label: compare.label, colour: "var(--text-2)" }]} /> : null}
      <TwoSizes draw={draw} />
      <TableView
        caption={label}
        head={["Date", name, ...(compare ? [compare.label] : [])]}
        rows={hover.map((p) => [longDate(p.date), inr(p.valueInrPaise), ...(compare ? [second.get(p.date) == null ? "—" : inr(second.get(p.date) as number)] : [])])}
      />
    </>
  );
};

// ── Spark: the shape of a year, beside a name ───────────────────

const SPARK = { w: 104, h: 30, pad: 2 };
const SPARK_POINTS = 40;

/** A line with no scale or figures: the number beside it says the rest. */
export const Spark: FC<{ values: readonly number[]; cls?: string }> = ({ values, cls }) => {
  if (values.length < 2) return <span class="spark" aria-hidden="true" />;
  const seen = samplePoints([...values], SPARK_POINTS);
  const lo = Math.min(...seen);
  const spread = Math.max(...seen) - lo || 1;
  const d = seen.map((v, i) => `${i === 0 ? "M" : "L"}${r1((i / (seen.length - 1)) * SPARK.w)} ${r1(SPARK.pad + (1 - (v - lo) / spread) * (SPARK.h - 2 * SPARK.pad))}`).join("");
  return (
    <svg class={cls ? `spark ${cls}` : "spark"} viewBox={`0 0 ${SPARK.w} ${SPARK.h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
};

// ── Level: a gauge over time, every day drawn, its ends in words ─

const LEVEL = { w: 600, h: 64, pad: 3 };

/** One drawing for every width, so a year of days stays small: the lowest and highest day are named under it, not on hover. */
export const LevelLine: FC<{ points: readonly { date: string; value: number }[]; label: string }> = ({ points, label }) => {
  if (points.length < 3) return <p class="empty">Too few readings to draw yet.</p>;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const low = points.reduce((a, b) => (b.value < a.value ? b : a));
  const high = points.reduce((a, b) => (b.value > a.value ? b : a));
  const span = Math.max(1, daysBetween(first.date, last.date));
  const y = (v: number) => LEVEL.pad + (1 - (v - low.value) / (high.value - low.value || 1)) * (LEVEL.h - 2 * LEVEL.pad);
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${r1((daysBetween(first.date, p.date) / span) * LEVEL.w)} ${r1(y(p.value))}`).join("");
  const says = `lowest ${low.value.toFixed(1)} on ${dayMonth(low.date)}, highest ${high.value.toFixed(1)} on ${dayMonth(high.date)}`;
  return (
    <figure class="levelline">
      <svg viewBox={`0 0 ${LEVEL.w} ${LEVEL.h}`} preserveAspectRatio="none" role="img" aria-label={`${label}: ${says}`}>
        <path d={d} />
      </svg>
      <figcaption>
        <span>{longDate(first.date)}</span>
        <span>{says}</span>
        <span>{longDate(last.date)}</span>
      </figcaption>
    </figure>
  );
};

// ── Price: one holding's own line, with the days it was bought ──

const SIGNS: Record<string, string> = { INR: "₹", USD: "$" };
/** Marks past this many sit on top of each other and say nothing. */
const MAX_MARKS = 60;

export const PriceChart: FC<{ points: { date: string; value: number }[]; buys: readonly string[]; currency: string; label: string }> = ({ points, buys, currency, label }) => {
  if (points.length < 3) return <p class="empty">No price history to draw yet.</p>;
  const sign = SIGNS[currency] ?? `${currency} `;
  const first = points[0]!.date;
  const last = points[points.length - 1]!;
  const span = Math.max(1, daysBetween(first, last.date));
  const { lo, hi, ticks } = niceTicks(Math.min(...points.map((p) => p.value)) * 100, Math.max(...points.map((p) => p.value)) * 100);
  const axisY = LINE_H - LINE_PAD.bottom;
  const y = (v: number) => LINE_PAD.top + (1 - (v * 100 - lo) / (hi - lo)) * (axisY - LINE_PAD.top);
  const at = (date: string) => points.findLast((p) => p.date <= date)?.value;
  const marks = [...new Set(buys)].filter((d) => d >= first && d <= last.date).slice(-MAX_MARKS);
  const price = (v: number) => `${sign}${v.toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: v < 1000 ? 2 : 0 })}`;
  const hover = samplePoints(points);
  const draw = (W: number) => {
    const x = (d: string) => LINE_PAD.left + (daysBetween(first, d) / span) * (W - LINE_PAD.left - LINE_PAD.right);
    return (
      <svg viewBox={`0 0 ${W} ${LINE_H}`} role="group" aria-label={label}>
        {ticks.map((t) => (
          <>
            <line class={t.v === lo ? "axis" : "grid"} x1={LINE_PAD.left} x2={W - LINE_PAD.right} y1={r1(y(t.v / 100)) + 0.5} y2={r1(y(t.v / 100)) + 0.5} />
            <text class="tick" x={LINE_PAD.left - 8} y={r1(y(t.v / 100) + 4)} text-anchor="end">{t.label.replace("₹", sign)}</text>
          </>
        ))}
        {xLabels(first, last.date).map((t) => (
          <text class="tick" x={r1(x(t.date))} y={LINE_H - 6} text-anchor="middle">{t.label}</text>
        ))}
        <path class="line" d={points.map((p, i) => `${i === 0 ? "M" : "L"}${r1(x(p.date))} ${r1(y(p.value))}`).join("")} />
        {marks.map((d) => (
          <circle class="bought" cx={r1(x(d))} cy={r1(y(at(d) as number))} r="3.5" />
        ))}
        {hover.map((p, i) => {
          const px = x(p.date);
          const left = i > 0 ? (x(hover[i - 1]!.date) + px) / 2 : px - 8;
          const right = i < hover.length - 1 ? (px + x(hover[i + 1]!.date)) / 2 : px + 8;
          return <HoverPoint x={px} y={y(p.value)} hitX={left} hitW={right - left} top={10} bottom={axisY} W={W} value={price(p.value)} label={longDate(p.date)} />;
        })}
      </svg>
    );
  };
  return (
    <>
      {marks.length > 0 ? <Legend items={[{ label: "Price", colour: "var(--mark)" }, { label: marks.length === 1 ? "Bought" : `Bought, ${marks.length} times`, colour: "var(--text)" }]} /> : null}
      <TwoSizes draw={draw} />
    </>
  );
};

// ── Pace: a month's spending so far against a usual month ───────

const PACE_H = 190;
/** Points that answer on the running total; past this many days every other one does, and the day bars answer for each. */
const PACE_POINTS = 16;
const PACE_DAYS = [1, 10, 20, 30];

/** Running totals by day of the month (index 0 is the 1st). `usual` runs to the end of the month. */
export const PaceChart: FC<{ now: readonly number[]; usual: readonly number[] | null; month: string; label: string }> = ({ now, usual, month, label }) => {
  if (now.length === 0 || Math.max(...now, ...(usual ?? [])) <= 0) return <p class="empty">The line appears with the month's first payment.</p>;
  const { hi, ticks } = niceTicks(0, Math.max(...now, ...(usual ?? []), 1));
  const days = 31;
  const read = samplePoints(now.map((v, i) => ({ v, i })), PACE_POINTS);
  const axisY = PACE_H - LINE_PAD.bottom;
  const y = (v: number) => LINE_PAD.top + (1 - v / hi) * (axisY - LINE_PAD.top);
  const draw = (W: number) => {
    const x = (i: number) => LINE_PAD.left + (i / (days - 1)) * (W - LINE_PAD.left - LINE_PAD.right);
    const path = (vs: readonly number[]) => vs.map((v, i) => `${i === 0 ? "M" : "L"}${r1(x(i))} ${r1(y(v))}`).join("");
    const last = now.length - 1;
    const half = (x(1) - x(0)) / 2;
    // Each point answers up to halfway to its neighbours, so no day between two of them is silent.
    const reach = (k: number, to: -1 | 1) => (read[k + to] ? (x(read[k]!.i) + x(read[k + to]!.i)) / 2 : x(read[k]!.i) + to * half);
    return (
      <svg viewBox={`0 0 ${W} ${PACE_H}`} role="group" aria-label={label}>
        {ticks.map((t) => (
          <>
            <line class={t.v === 0 ? "axis" : "grid"} x1={LINE_PAD.left} x2={W - LINE_PAD.right} y1={r1(y(t.v)) + 0.5} y2={r1(y(t.v)) + 0.5} />
            <text class="tick y" x={LINE_PAD.left - 8} y={r1(y(t.v) + 4)} text-anchor="end">{t.label}</text>
          </>
        ))}
        {PACE_DAYS.map((d) => (
          <text class="tick" x={r1(x(d - 1))} y={PACE_H - 6} text-anchor="middle">{`${d} ${monthName(month)}`}</text>
        ))}
        {usual ? <path class="line second" d={path(usual)} /> : null}
        <path class="line" d={path(now)} />
        <circle class="end" cx={r1(x(last))} cy={r1(y(now[last] as number))} r="4" />
        {read.map(({ v, i }, k) => (
          <HoverPoint x={x(i)} y={y(v)} hitX={reach(k, -1)} hitW={reach(k, 1) - reach(k, -1)} top={10} bottom={axisY} W={W} value={inr(v)} label={[`by ${i + 1} ${monthName(month)}`, usual ? `usually ${inr(usual[i] ?? 0)}` : null].filter(Boolean).join(" · ")} />
        ))}
      </svg>
    );
  };
  return (
    <>
      {usual ? <Legend items={[{ label: monthName(month, true), colour: "var(--mark)" }, { label: "A usual month", colour: "var(--text-2)" }]} /> : null}
      <TwoSizes draw={draw} />
    </>
  );
};

// ── Flow: from what came in to what it was spent on ─────────────

export interface FlowNode {
  label: string;
  minor: number;
  colour: string;
  href?: string;
  /** Nothing says what it was: drawn hatched, never by colour alone. */
  unknown?: boolean;
}

/** Where each column of the drawing stands: sources (wide only), everything, where it went, what it was spent on. */
const FLOW_AT = { wide: { from: 138, all: 262, to: 408, on: 572 }, phone: { from: null, all: 0, to: 88, on: 236 } };
const FLOW_BAR = 8;
/** Height of everything together; a column of many small parts grows past it so that each keeps room for its words. */
const FLOW_H = 190;
const FLOW_GAP = 8;
const FLOW_ROW = 30;
const FLOW_PAD = 12;
const FLOW_NAME = 17;

/** `to[0]` is what was spent; `on` are its parts. Both sides add up to `total`, which `all` names where the sources don't fit. */
export const FlowChart: FC<{ from: FlowNode[]; to: FlowNode[]; on: FlowNode[]; total: number; all: string; label: string }> = ({ from, to, on, total, all, label }) => {
  const tall = (n: FlowNode) => Math.max(1.5, (n.minor / total) * FLOW_H);
  const column = (nodes: FlowNode[]) => {
    let at = 0;
    const placed = nodes.map((n) => {
      const h = tall(n);
      const slot = Math.max(h + FLOW_GAP, FLOW_ROW);
      const y = at + (slot - h) / 2;
      at += slot;
      return { ...n, y, h };
    });
    return { placed, height: at };
  };
  const columns = [column(from), column(to), column(on)] as const;
  const H = Math.max(FLOW_H, ...columns.map((c) => c.height)) + 2 * FLOW_PAD;
  const [sources, sinks, parts] = columns.map((c) => c.placed.map((n) => ({ ...n, y: n.y + (H - c.height) / 2 }))) as [ReturnType<typeof column>["placed"], ReturnType<typeof column>["placed"], ReturnType<typeof column>["placed"]];
  const top = (H - FLOW_H) / 2;
  const draw = (W: number) => {
    const at = W > 500 ? FLOW_AT.wide : FLOW_AT.phone;
    const ribbon = (x0: number, y0: number, x1: number, y1: number, h: number, colour: string) => {
      const mid = r1((x0 + x1) / 2);
      return <path class="flow" style={`--c:${colour}`} d={`M${x0} ${r1(y0)}C${mid} ${r1(y0)} ${mid} ${r1(y1)} ${x1} ${r1(y1)}V${r1(y1 + h)}C${mid} ${r1(y1 + h)} ${mid} ${r1(y0 + h)} ${x0} ${r1(y0 + h)}Z`} />;
    };
    const run = (start: number) => {
      let y = start;
      // biome-ignore lint/suspicious/noAssignInExpressions: a running total, added up as it is read.
      return (h: number) => (y += h) - h;
    };
    const words = (n: FlowNode & { y: number; h: number }, x: number, end = false) => {
      const name = n.label.length > FLOW_NAME ? `${n.label.slice(0, FLOW_NAME - 1)}…` : n.label;
      const said = (
        <text x={x} y={r1(n.y + n.h / 2 - 2)} text-anchor={end ? "end" : undefined}>
          <title>{`${n.label}: ${inr(n.minor)}`}</title>
          <tspan class="fl">{name}</tspan>
          <tspan class="fa" x={x} dy="14">{`${compactInr(n.minor)} · ${share(n.minor, total)}`}</tspan>
        </text>
      );
      return n.href ? <a href={n.href} data-swap="spending" data-at="payments">{said}</a> : said;
    };
    // Named per size: a pattern inside the drawing that isn't shown can't be used by the one that is.
    const hatch = `flow-unknown-${W}`;
    const bar = (n: FlowNode & { y: number; h: number }, x: number) => <rect x={x} y={r1(n.y)} width={FLOW_BAR} height={r1(n.h)} rx="2" style={n.unknown ? `fill:url(#${hatch})` : `fill:${n.colour}`} />;
    const intoAll = run(top);
    const outOfAll = run(top);
    const outOfSpent = run(sinks[0]?.y ?? 0);
    return (
      <svg viewBox={`0 0 ${W} ${r1(H)}`} role="group" aria-label={label}>
        <defs>
          <pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="2.2" height="5" style="fill:var(--c0)" />
          </pattern>
        </defs>
        {at.from === null ? null : sources.map((n) => ribbon((at.from as number) + FLOW_BAR, n.y, at.all, intoAll(n.h), n.h, n.colour))}
        {sinks.map((n) => ribbon(at.all + FLOW_BAR, outOfAll(n.h), at.to, n.y, n.h, n.colour))}
        {parts.map((n) => ribbon(at.to + FLOW_BAR, outOfSpent(n.h), at.on, n.y, n.h, n.colour))}
        <rect class="flowall" x={at.all} y={r1(top)} width={FLOW_BAR} height={FLOW_H} rx="2" />
        {at.from === null ? (
          <text x={at.all + FLOW_BAR + 7} y={r1(H / 2 - 2)}>
            <tspan class="fl">{all}</tspan>
            <tspan class="fa" x={at.all + FLOW_BAR + 7} dy="14">{compactInr(total)}</tspan>
          </text>
        ) : (
          sources.map((n) => [bar(n, at.from as number), words(n, (at.from as number) - 8, true)])
        )}
        {sinks.map((n) => [bar(n, at.to), words(n, at.to + FLOW_BAR + 7)])}
        {parts.map((n) => [bar(n, at.on), words(n, at.on + FLOW_BAR + 7)])}
      </svg>
    );
  };
  const line = (side: string) => (n: FlowNode) => [side, n.label, inr(n.minor)];
  return (
    <>
      <TwoSizes draw={draw} />
      <TableView caption={label} head={["", "What", "Amount"]} rows={[...from.map(line("Came from")), ...to.map(line("Went to")), ...on.map(line("Spent on"))]} />
    </>
  );
};

// ── Columns: money per month ────────────────────────────────────

export interface Column {
  label: string;
  tableLabel: string;
  valueInrPaise: number;
  current?: boolean;
  note?: string;
  /** Stacked parts of the value, from the baseline up, each in its own colour. */
  parts?: { label: string; valueInrPaise: number; colour: string }[];
}

const COL_PAD = { left: 48, right: 8, top: 24, bottom: 40 };
const COL_H = 180;
const COL_MAX_W = 26;
const COL_RADIUS = 4;

const stacked = <T extends { valueInrPaise: number }>(parts: T[]) => {
  let from = 0;
  // biome-ignore lint/suspicious/noAssignInExpressions: a running total, added up as it is read.
  return parts.map((p) => ({ ...p, from, to: (from += p.valueInrPaise) }));
};

/** `upTo`: the scale reaches at least this, so that two charts side by side can be compared. */
export const ColumnChart: FC<{ columns: Column[]; label: string; head: string; upTo?: number }> = ({ columns, label, head, upTo = 1 }) => {
  if (columns.length === 0) return <p class="empty">No months yet.</p>;
  const { hi, ticks } = niceTicks(0, Math.max(...columns.map((c) => c.valueInrPaise), upTo));
  const axisY = COL_H - COL_PAD.bottom;
  const y = (v: number) => COL_PAD.top + (1 - v / hi) * (axisY - COL_PAD.top);
  const draw = (W: number) => {
    const slot = (W - COL_PAD.left - COL_PAD.right) / columns.length;
    const bw = Math.min(COL_MAX_W, slot * 0.5);
    return (
      <svg viewBox={`0 0 ${W} ${COL_H}`} role="group" aria-label={label}>
        {ticks.map((t) => (
          <>
            <line class={t.v === 0 ? "axis" : "grid"} x1={COL_PAD.left} x2={W - COL_PAD.right} y1={r1(y(t.v)) + 0.5} y2={r1(y(t.v)) + 0.5} />
            {t.v === 0 ? null : <text class="tick y" x={COL_PAD.left - 8} y={r1(y(t.v) + 4)} text-anchor="end">{t.label}</text>}
          </>
        ))}
        {columns.map((c, i) => {
          const cx = COL_PAD.left + slot * (i + 0.5);
          const top = y(c.valueInrPaise);
          const rad = Math.min(COL_RADIUS, (axisY - top) / 2);
          const l = r1(cx - bw / 2);
          const rgt = r1(cx + bw / 2);
          const d = `M${l} ${axisY} V${r1(top + rad)} Q${l} ${r1(top)} ${r1(l + rad)} ${r1(top)} H${r1(rgt - rad)} Q${rgt} ${r1(top)} ${rgt} ${r1(top + rad)} V${axisY} Z`;
          return (
            <>
              {c.parts ? (
                stacked(c.parts.filter((p) => p.valueInrPaise > 0)).map((p) => (
                  // A hair of the surface between parts keeps them apart without leaning on colour.
                  <rect x={l} width={r1(bw)} y={r1(y(p.to))} height={r1(Math.max(1, y(p.from) - y(p.to) - (p.from > 0 ? 1.5 : 0)))} rx="1.5" fill={p.colour} />
                ))
              ) : (
                <path class={c.current ? "bar cur" : "bar"} d={d} />
              )}
              <text class={c.current ? "tick cur" : "tick"} x={r1(cx)} y={axisY + 16} text-anchor="middle">{c.label}</text>
              {c.note ? <text class="tick" x={r1(cx)} y={axisY + 31} text-anchor="middle">{c.note}</text> : null}
              {c.current ? <text class="endlabel" x={r1(cx)} y={r1(top - 8)} text-anchor="middle">{inr(c.valueInrPaise)}</text> : null}
              <HoverPoint bar x={cx} y={top} hitX={cx - slot / 2} hitW={slot} top={0} bottom={axisY} W={W} value={inr(c.valueInrPaise)} label={c.parts ? [c.tableLabel, ...c.parts.filter((p) => p.valueInrPaise > 0).map((p) => `${p.label} ${compactInr(p.valueInrPaise)}`)].join(" · ") : c.tableLabel} />
            </>
          );
        })}
      </svg>
    );
  };
  return (
    <>
      <TwoSizes draw={draw} />
      <TableView
        caption={label}
        head={["Month", ...(columns[0]?.parts?.map((p) => p.label) ?? []), head]}
        rows={columns.map((c) => [c.tableLabel, ...(c.parts?.map((p) => (p.valueInrPaise > 0 ? inr(p.valueInrPaise) : "—")) ?? []), inr(c.valueInrPaise)])}
      />
    </>
  );
};

// ── Timeline: dues in the next 90 days ──────────────────────────

export interface TimelineItem {
  days: number;
  short: string;
  level: Level;
}

const TL_PAD = { left: 10, right: 14 };
const TL_H = 74;
const TL_AXIS = 46.5;
const TL_MIN_LABEL_GAP = 58;

export const Timeline: FC<{ items: TimelineItem[]; horizon: number; today: string; label: string }> = ({ items, horizon, today, label }) => {
  const draw = (W: number) => {
    const x = (days: number) => TL_PAD.left + (Math.max(0, Math.min(horizon, days)) / horizon) * (W - TL_PAD.left - TL_PAD.right);
    const months: string[] = [];
    for (let d = addDays(`${today.slice(0, 7)}-01`, 32).slice(0, 7) + "-01"; daysBetween(today, d) <= horizon; d = addDays(d, 32).slice(0, 7) + "-01") months.push(d);
    let lastLabel = -Infinity;
    return (
      <svg viewBox={`0 0 ${W} ${TL_H}`} role="img" aria-label={label}>
        <line class="axis" x1={TL_PAD.left} x2={W - TL_PAD.right} y1={TL_AXIS} y2={TL_AXIS} />
        {months.map((m) => {
          const mx = r1(x(daysBetween(today, m)));
          return (
            <>
              <line class="axis" x1={mx} x2={mx} y1={TL_AXIS - 6} y2={TL_AXIS + 6} />
              <text class="tick" x={mx} y={TL_H - 6} text-anchor="middle">{monthName(m)}</text>
            </>
          );
        })}
        <circle class="now" cx={TL_PAD.left} cy={TL_AXIS} r="3" />
        <text class="tick cur" x={TL_PAD.left - 2} y={TL_H - 6}>Today</text>
        {items.map((it) => {
          const ix = x(it.days);
          const show = ix - lastLabel >= TL_MIN_LABEL_GAP;
          if (show) lastLabel = ix;
          const anchor = ix > W - 40 ? "end" : ix < 30 ? "start" : "middle";
          const lx = anchor === "end" ? W - 2 : anchor === "start" ? 2 : ix;
          return (
            <>
              <circle class={it.level === "crit" ? "dot-crit" : it.level === "warn" ? "dot-warn" : "dot"} cx={r1(ix)} cy={TL_AXIS} r="5" />
              {show ? (
                <>
                  <text class="lab" x={r1(lx)} y="22" text-anchor={anchor}>{it.short}</text>
                  <text class="lab2" x={r1(lx)} y="36" text-anchor={anchor}>{it.days <= 0 ? (it.days === 0 ? "today" : "overdue") : `${it.days}d`}</text>
                </>
              ) : null}
            </>
          );
        })}
      </svg>
    );
  };
  return <TwoSizes draw={draw} />;
};
