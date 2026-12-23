import type { Child, FC } from "hono/jsx";
import type { Check5 } from "../analysis/checks";
import { Ico } from "./charts";
import { compactInr, share } from "./format";

// Pieces more than one page is made of.

/** Two sums closer than ₹100 are the same. */
export const EVEN_PAISE = 100_00;
/** What a month is held against, said where it is. */
export const usualWords = (months: number) => (months > 1 ? `a usual month (the middle one of the last ${months})` : "the month before");

/** The way on from a card, at the right of its title. */
export const More: FC<{ href: string; children?: Child }> = ({ href, children }) => (
  <a class="link" href={href}>
    {children}
    <Ico name="right" />
  </a>
);

/** A holding's five checks at a glance; the words are beside them or one tap away. */
export const Dots: FC<{ checks: readonly Pick<Check5, "mark">[] }> = ({ checks }) => {
  const known = checks.filter((c) => c.mark !== null);
  return (
    <span class="dots" role="img" aria-label={known.length === 0 ? "No checks yet" : `${known.filter((c) => c.mark).length} of ${known.length} checks good`}>
      {checks.map((c) => (
        <i class={c.mark === null ? undefined : c.mark ? "y" : "n"} />
      ))}
    </span>
  );
};

/** Colours given in a fixed order to things that have none of their own (people, platforms); past the last, grey. */
const IN_ORDER = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)"];
export const colourAt = (i: number) => IN_ORDER[i] ?? "var(--c0)";

export interface SplitPart {
  label: string;
  minor: number;
  colour: string;
  href?: string;
  note?: Child;
}

/** One bar of everything, and what each part is. What is owed has no place in the bar, so it stands in the list alone. */
export const SplitBar: FC<{ parts: readonly SplitPart[]; foot?: Child }> = ({ parts, foot }) => {
  const own = parts.filter((p) => p.minor > 0);
  const all = own.reduce((s, p) => s + p.minor, 0);
  const inside = (p: SplitPart) => (
    <>
      <i style={p.minor > 0 ? `--c:${p.colour}` : "--c:transparent"} aria-hidden="true" />
      <span class="kn">{p.label}</span>
      <b class="fig">{compactInr(p.minor)}</b>
      {p.minor > 0 ? <small>{share(p.minor, all)}</small> : null}
      {p.note ? <small>{p.note}</small> : null}
    </>
  );
  return (
    <>
      <div class="splitbar" aria-hidden="true">
        {own.map((p) => (
          <i style={`--c:${p.colour};flex:${((p.minor / all) * 100).toFixed(2)} 1 0`} />
        ))}
      </div>
      <ul class="key">
        {parts.map((p) => (
          <li>{p.href ? <a href={p.href}>{inside(p)}</a> : inside(p)}</li>
        ))}
      </ul>
      {foot ? <p class="note">{foot}</p> : null}
    </>
  );
};

/** The pages behind a page. */
export const MoreList: FC<{ items: readonly (readonly [title: string, says: string, href: string])[]; title?: string }> = ({ items, title = "More on this" }) => (
  <section class="sec c12">
    <header>
      <h2>{title}</h2>
    </header>
    <div class="morelist">
      {items.map(([name, says, href]) => (
        <a href={href}>
          <span>
            <b>{name}</b>
            <small>{says}</small>
          </span>
          <Ico name="right" />
        </a>
      ))}
    </div>
  </section>
);

/** Two or more rates side by side: the longest bar is the largest, and one below zero has no bar. */
export const Bars: FC<{ rows: readonly { label: Child; value: number | null; text: string; own?: boolean; head?: Child }[]; most?: number }> = ({ rows, most = Math.max(0.0001, ...rows.map((r) => r.value ?? 0)) }) => (
  <div class="cmp">
    {rows.map((r) => (
      <>
        {r.head ? <h3>{r.head}</h3> : null}
        <span class="muted">{r.label}</span>
        <i class={r.own ? "a" : undefined} style={`width:${Math.max(0, ((r.value ?? 0) / most) * 100).toFixed(1)}%`} />
        <b>{r.text}</b>
      </>
    ))}
  </div>
);
