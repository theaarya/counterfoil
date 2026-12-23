import type { FC } from "hono/jsx";
import { MixBars, MixPast } from "./portfolio";
import { SLEEVES, WORDS, currentMix, type HoldingFact, type Mix, type Period, type Sleeve, type Verdict, type Word } from "../analysis/advice";
import type { StateChange } from "../ai/facts";
import { plainName } from "../ai/questions";
import { Ico } from "./charts";
import { dayMonth, inr, pct, signedInr } from "./format";
import { Term } from "./glossary";
import { Section, Split, WordTag } from "./pages";

// What changed since last night on Home; a holding's one word and the target mix on Wealth. Figures come from
// src/analysis/advice.ts; this file only lays them out.

const paise = (rupees: number) => Math.round(rupees * 100);

// Zero (including −0 from negating nothing spent) reads as a plain ₹0, never "+-₹0".
const Signed: FC<{ rupees: number | null; cls?: string }> = ({ rupees, cls }) =>
  rupees === null ? (
    <span class="muted">—</span>
  ) : paise(rupees) === 0 ? (
    <span class="fig muted">{inr(0)}</span>
  ) : (
    <span class={`fig ${cls ?? (rupees < 0 ? "loss" : "gain")}`}>{signedInr(paise(rupees))}</span>
  );

/** Under a rupee, a line is only rounding. */
const ROUNDING_PAISE = 100;
/** Changes shown before the rest fold away. */
const CHANGES_SHOWN = 4;

const ChangeRows: FC<{ changes: StateChange[] }> = ({ changes }) => (
  <ol class="rows wk-changes">
    {changes.map((c) => (
      <li>
        <a class="row" href={c.subject === "market" ? "/markets#indices" : `/wealth/${c.subject.slice("holding:".length)}`}>
          <span style="min-width:0">
            <span class="t">{c.name}</span>
            <span class="s wrap">{`${c.what === "Word" ? "Counterfoil's word" : "Trend"}: ${c.from} → ${c.to}`}</span>
          </span>
          {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: a fix changes what a screen reader says. */}
          <span class={`r ${c.better ? "gain" : "loss"}`} aria-label={c.better ? "better" : "worse"}>
            {c.better ? "↑" : "↓"}
          </span>
        </a>
      </li>
    ))}
  </ol>
);

/** Only named when something of the kind happened, and never as a gain or a loss: the money is still theirs, or was never. */
const MovedLine: FC<{ term: "settling" | "loansBack" | "ownElsewhere" | "otherChange"; rupees: number | null }> = ({ term, rupees }) =>
  rupees === null || Math.abs(paise(rupees)) < ROUNDING_PAISE ? null : (
    <>
      <dt>
        <Term k={term} />
      </dt>
      <dd>
        <Signed rupees={rupees} cls="muted" />
      </dd>
    </>
  );

/** One period: net worth's change, then what it is made of, then what moved most. The lines always add up to the change. */
const PeriodPanel: FC<{ period: Period; changes?: StateChange[] | null; notes?: string[] }> = ({ period: p, changes, notes = [] }) => (
  <div class="panel wk">
    <div class="wk-head">
      <span>
        Net worth <span class="muted">{`${dayMonth(p.from)} → ${dayMonth(p.to)}`}</span>
      </span>
      <Signed rupees={p.change} />
    </div>
    <dl class="wk-grid">
      <dt>
        <Term k="prices" />
      </dt>
      <dd>
        <Signed rupees={p.prices} />
      </dd>
      <dt>
        <a href="/cash/in">Money in</a>
      </dt>
      <dd>
        <Signed rupees={p.earned} />
      </dd>
      <dt>
        <a href="/cash/out">Money out</a>
      </dt>
      <dd>
        <Signed rupees={-p.spent} cls={p.spent > 0 ? "loss" : "muted"} />
      </dd>
      {paise(p.added) !== 0 ? (
        <>
          <dt>
            <a href="/wealth/assets">Newly added</a>
          </dt>
          <dd>
            <Signed rupees={p.added} cls="muted" />
          </dd>
        </>
      ) : null}
      <MovedLine term="settling" rupees={p.settling} />
      <MovedLine term="loansBack" rupees={p.loans} />
      <MovedLine term="ownElsewhere" rupees={p.own} />
      <MovedLine term="otherChange" rupees={p.other} />
    </dl>
    {p.investments !== null ? (
      <p class="wk-note">
        <span class="muted">Your investments </span>
        <span class={`fig-p ${p.investments < 0 ? "loss" : "gain"}`}>{pct(p.investments, true)}</span>
        {p.nifty !== null ? (
          <>
            <span class="muted"> · Nifty 50 </span>
            <span class={`fig-p ${p.nifty < 0 ? "loss" : "gain"}`}>{pct(p.nifty, true)}</span>
          </>
        ) : null}
      </p>
    ) : null}
    {p.moves.length > 0 ? (
      <p class="wk-moves">
        <span class="muted">Biggest moves </span>
        {p.moves.map((m, i) => (
          <>
            {i > 0 ? <span class="muted"> · </span> : null}
            {plainName(m.name)} <Signed rupees={m.move} />
          </>
        ))}
      </p>
    ) : null}
    {notes.map((n) => (
      <p class="wk-note">{n}</p>
    ))}
    {changes?.length === 0 ? <p class="wk-note muted">No trend and no word on a holding changed.</p> : null}
    {changes && changes.length > 0 ? <ChangeRows changes={changes.slice(0, CHANGES_SHOWN)} /> : null}
    {changes && changes.length > CHANGES_SHOWN ? (
      <details class="tview">
        <summary>
          <Ico name="down" cls="sm" />
          {`${changes.length - CHANGES_SHOWN} more`}
        </summary>
        <ChangeRows changes={changes.slice(CHANGES_SHOWN)} />
      </details>
    ) : null}
  </div>
);

/** Since last night and over the week, one switch apart, in the same lines. `changes` is null until two nights can be compared. */
export const ChangedSection: FC<{ night: Period; week: Period; changes: StateChange[] | null; notes: string[] }> = ({ night, week, changes, notes }) => (
  <Split
    id="changed"
    title="What changed"
    legend="Over what time"
    tabs={[
      { key: "night", label: "Since last night", heading: "Since last night", body: <PeriodPanel period={night} changes={changes} /> },
      { key: "week", label: "This week", heading: "This week", body: <PeriodPanel period={week} notes={notes} /> },
    ]}
  />
);

/** The target for each kind beside what it is now. `back`: the page it is on, to return to once saved. */
export const MixForm: FC<{ mix: Mix; target: Mix | null; back?: "wealth" }> = ({ mix, target, back }) => {
  const whole = (x: number) => Math.round(x * 100);
  return (
    <form method="post" action="/settings/target-mix" class="mixf">
      {back ? <input type="hidden" name="back" value={back} /> : null}
      <table class="data">
        <thead>
          <tr>
            <th scope="col">Kind</th>
            <th scope="col" class="num">Now</th>
            <th scope="col" class="num">Your target %</th>
            {target ? <th scope="col" class="num">Gap</th> : null}
          </tr>
        </thead>
        <tbody>
          {(Object.keys(SLEEVES) as Sleeve[]).map((s) => {
            const gap = target ? whole(mix[s]) - whole(target[s]) : 0;
            return (
              <tr>
                <th scope="row">{SLEEVES[s]}</th>
                <td class="num">{`${whole(mix[s])}%`}</td>
                <td class="num">
                  <input class="mixin" type="number" name={s} min="0" max="100" step="1" inputmode="numeric" value={target ? String(whole(target[s])) : ""} aria-label={`${SLEEVES[s]} target %`} />
                </td>
                {target ? <td class="num muted">{gap === 0 ? "on target" : `${Math.abs(gap)} ${gap > 0 ? "over" : "under"}`}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p class="note">Your call: the four parts add up to 100. New money then goes to the kind furthest below target; selling back is suggested only in April and only past 5 points. Crypto and cash stay outside the mix. All zero clears it.</p>
      <div class="todo-act">
        <button type="submit" class="btn">Save mix</button>
      </div>
    </form>
  );
};

export const MixSection: FC<{ holdings: HoldingFact[]; target: Mix | null }> = ({ holdings, target }) => {
  const { mix, total } = currentMix(holdings);
  return (
    <Section id="mix" title="Target mix" meta={target ? "yours" : "not set"}>
      <div class="panel">
        <MixBars mix={mix} target={target} total={total} />
      </div>
      <details class="panel mixset">
        <summary>
          <Ico name="plus" />
          {target ? "Change the target" : "Set a target"}
        </summary>
        <MixForm mix={mix} target={target} />
      </details>
      <MixPast />
    </Section>
  );
};

/** A holding's word and why. */
export const VerdictLine: FC<{ verdict: Verdict }> = ({ verdict }) => (
  <p class="verdict">
    <WordTag verdict={verdict} />
    <span class="muted">{verdict.reason}</span>
  </p>
);

/** A holding page's word and why, above its figures. */
export const VerdictSection: FC<{ verdict: Verdict }> = ({ verdict }) => (
  <section class="sec verdictsec" aria-label="Verdict">
    <VerdictLine verdict={verdict} />
    <details class="tview">
      <summary>
        <Ico name="down" cls="sm" />
        What the words mean
      </summary>
      <dl class="words">
        {(Object.keys(WORDS) as Word[]).map((w) => (
          <>
            <dt>
              <WordTag verdict={{ word: w }} />
            </dt>
            <dd>{WORDS[w].meaning}</dd>
          </>
        ))}
      </dl>
    </details>
  </section>
);
