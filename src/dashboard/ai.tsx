import type { FC } from "hono/jsx";
import type { Fact, Line } from "../ai/check";
import { JUDGE_MODEL, WRITER_MODEL } from "../ai/model";
import { closestFacts, PRESETS, withoutSharedLabel } from "../ai/questions";
import { NO_MODEL, QUESTION_MAX, type CompareView, type ShownNote } from "../db/ai";
import { dayMonth } from "./format";
import { Ico } from "./charts";
import { Figs, Flash, Section } from "./pages";

// The AI layer on the page: a few checked lines, the facts each rests on one tap away, and where they came from.

const modelName = (m: string) => m.split("/").at(-1) ?? m;

const Lines: FC<{ lines: Line[] }> = ({ lines }) => (
  <ol class="ailines">
    {lines.map((l) => (
      <li>
        <Figs text={l.text} />
        {l.cites.map((c) => (
          <a class="cite" href={`#fact-${c}`} aria-label={`fact ${c}`}>
            {c}
          </a>
        ))}
      </li>
    ))}
  </ol>
);

const FactsUsed: FC<{ facts: Fact[]; lines: Line[] }> = ({ facts, lines }) => {
  const cited = new Set(lines.flatMap((l) => l.cites));
  const used = facts.filter((f) => cited.has(f.id));
  return used.length === 0 ? null : (
    <details class="tview">
      <summary>
        <Ico name="down" cls="sm" />
        Facts it used
      </summary>
      <dl class="aifacts">
        {used.map((f) => (
          <div id={`fact-${f.id}`}>
            <dt>{f.id}</dt>
            <dd>{f.text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
};

/** An answer Counterfoil worked out itself, no model asked. */
const ownWork = (note: ShownNote) => note.model === NO_MODEL && note.lines.length > 0;

const Source: FC<{ note: ShownNote }> = ({ note }) => (
  <p class="note">{ownWork(note) ? `Worked out by Counterfoil itself from figures of ${dayMonth(note.asOf)}. No AI was asked.` : `${modelName(note.model)}, an open model on Cloudflare · from the app's own figures ${dayMonth(note.asOf)} · every number checked against them${note.dropped > 0 ? ` · ${note.dropped} line${note.dropped === 1 ? "" : "s"} failed the checks and ${note.dropped === 1 ? "was" : "were"} left out` : ""} · not advice`}</p>
);

/** A subject's newest note, or nothing. */
export const AiRead: FC<{ note: ShownNote | null }> = ({ note }) =>
  note ? (
    <Section id="read" title="Counterfoil's read" meta="AI">
      <div class="panel airead">
        <Lines lines={note.lines} />
      </div>
      <FactsUsed facts={note.facts.facts} lines={note.lines} />
      <Source note={note} />
    </Section>
  ) : null;

const ASKING = "Reading your figures…";

/** Questions to tap: each is asked as it stands. */
export const AskChips: FC<{ questions: readonly string[] }> = ({ questions }) => (
  <form class="chips" method="post" action="/ask" data-wait={ASKING} aria-label="Ask Counterfoil">
    {questions.map((q) => (
      <button type="submit" name="question" value={q}>
        {q}
      </button>
    ))}
  </form>
);

const AskBox: FC<{ error?: string }> = ({ error }) => (
  <>
    <form class="askform" method="post" action="/ask" data-wait="Reading…">
      <input name="question" required minlength={3} maxlength={QUESTION_MAX} placeholder="Ask about your money" aria-label="Question" autocomplete="off" enterkeyhint="send" />
      <button type="submit" class="btn">
        Ask
      </button>
    </form>
    {error ? <Flash error={error} /> : null}
  </>
);

const GENERAL = Object.values(PRESETS).map((p) => p.question);

const RecentAsks: FC<{ recent: { id: number; question: string; asOf: string }[] }> = ({ recent }) =>
  recent.length > 0 ? (
    <Section title="Asked before">
      <ol class="panel rows">
        {recent.map((q) => (
          <li>
            <a class="row" href={`/ask/${q.id}`}>
              <span class="t wrap">{q.question}</span>
              <span class="r muted">{dayMonth(q.asOf)}</span>
            </a>
          </li>
        ))}
      </ol>
    </Section>
  ) : null;

/** Ask Counterfoil's own page, one tap away in every header. */
export const AskHome: FC<{ recent: { id: number; question: string; asOf: string }[]; error?: string }> = ({ recent, error }) => (
  <div class="page ask">
    <section class="sec" id="ask">
      <AskBox error={error} />
      <AskChips questions={GENERAL} />
      <p class="note">Answers come only from Counterfoil's own figures. Amounts are read straight from them, for Me or Family as the page is set. The AI that words the rest sees the family's shares, never rupees or names, so leave names and account numbers out.</p>
    </section>
    <RecentAsks recent={recent} />
  </div>
);

/** A question and its answer. When the model gave none, the figures nearest the question stand in for it. */
export const AskPage: FC<{ note: ShownNote; recent: { id: number; question: string; asOf: string }[] }> = ({ note, recent }) => {
  const question = note.question ?? "";
  const near = note.why === null ? [] : closestFacts(question, note.facts.facts);
  return (
    <div class="page ask">
      <section class="sec" aria-label="Answer">
        <h2 class="aiq">{question}</h2>
        {note.why === null ? (
          <>
            <div class="panel airead">
              <Lines lines={note.lines} />
            </div>
            <FactsUsed facts={note.facts.facts} lines={note.lines} />
            <Source note={note} />
          </>
        ) : (
          <>
            {near.length > 0 ? (
              <ol class="panel ailines">
                {withoutSharedLabel(near).map((text) => (
                  <li>{text}</li>
                ))}
              </ol>
            ) : (
              <div class="panel">
                <p class="empty">Counterfoil has no figure on this. It knows your money in and out, investments, the checkup and the markets.</p>
              </div>
            )}
            <p class="note">{`${near.length > 0 ? "The figures nearest your question" : "Nothing matched"}, from ${dayMonth(note.asOf)}. Not put into words: ${note.why}.`}</p>
          </>
        )}
      </section>
      <section class="sec" id="ask" aria-label="Ask something else">
        <AskBox />
        <AskChips questions={GENERAL.filter((q) => q !== question)} />
      </section>
      <RecentAsks recent={recent.filter((q) => q.id !== note.id)} />
    </div>
  );
};

/** The answer as the box at the foot of a page shows it: what was found, and the way to the figures behind it. */
export const AnswerPart: FC<{ note: ShownNote }> = ({ note }) => {
  const near = note.why === null ? [] : closestFacts(note.question ?? "", note.facts.facts);
  return (
    <div class="buba">
      {note.why === null ? (
        <Lines lines={note.lines} />
      ) : near.length > 0 ? (
        <>
          <p>The figures nearest your question:</p>
          <ul class="ailines">
            {withoutSharedLabel(near).map((text) => (
              <li>{text}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>Counterfoil has no figure on this. It knows your money in and out, investments, the health checks and the markets.</p>
      )}
      <a class="link" href={`/ask/${note.id}`}>
        {note.why === null && !ownWork(note) ? "The figures behind it" : "Open it as a page"}
        <Ico name="right" />
      </a>
    </div>
  );
};

/** Two notes of the same facts from two prompts, sides hidden: the pick decides whether the new prompt stays. */
export const ComparePage: FC<{ view: CompareView; saved?: string }> = ({ view, saved }) => {
  const d = view.decided;
  const total = d.current + d.candidate + d.tie;
  return (
    <div class="page">
      {saved ? <p class="flash" role="status">Saved.</p> : null}
      {view.open.length === 0 ? (
        <Section title="Compare answers">
          <div class="panel">
            <p class="empty">Nothing to compare. Pairs appear here when a prompt is being changed: the same facts written two ways.</p>
          </div>
        </Section>
      ) : (
        view.open.map((c) => (
          <Section title={c.a.facts.title}>
            <div class="abpair">
              {(["a", "b"] as const).map((side) => (
                <div class="panel airead">
                  <p class="abl">{side.toUpperCase()}</p>
                  {(side === "a" ? c.a : c.b).lines.length > 0 ? <Lines lines={(side === "a" ? c.a : c.b).lines} /> : <p class="empty">Nothing passed the checks.</p>}
                </div>
              ))}
            </div>
            <form class="abvote" method="post" action="/ai/vote">
              <input type="hidden" name="pair" value={c.pair} />
              <button type="submit" name="pick" value="a">
                A is better
              </button>
              <button type="submit" name="pick" value="b">
                B is better
              </button>
              <button type="submit" name="pick" value="tie" class="ghost">
                Same
              </button>
            </form>
          </Section>
        ))
      )}
      {total > 0 ? (
        <Section title="Picks so far">
          <div class="panel">
            <p class="empty">{`New prompt ${d.candidate}, current ${d.current}, same ${d.tie}. The judge model (${modelName(JUDGE_MODEL)}) agreed with you on ${d.judgeAgrees} of ${d.judged}.`}</p>
          </div>
        </Section>
      ) : null}
      <p class="note">{`Notes are written by ${modelName(WRITER_MODEL)}; a second model from another family judges each pair too, and your picks show how far to trust it.`}</p>
    </div>
  );
};

/** For Data: last night's notes and any comparisons waiting. */
export const AiDataSection: FC<{ summary: { asOf: string | null; notes: number; kept: number; dropped: number; open: number } }> = ({ summary }) => (
  <Section id="ai" title="Counterfoil's read (AI)">
    <div class="panel">
      <ol class="rows">
        <li>
          <div class="row noarrow">
            <span style="min-width:0">
              <span class="t">{summary.asOf ? `${summary.notes} note${summary.notes === 1 ? "" : "s"} from ${dayMonth(summary.asOf)}` : "No notes yet"}</span>
              <span class="s wrap">
                {summary.asOf
                  ? `${summary.kept} line${summary.kept === 1 ? "" : "s"} passed the checks, ${summary.dropped} ${summary.dropped === 1 ? "was" : "were"} left out`
                  : "The nightly run writes them once the AI model is set up."}
              </span>
            </span>
          </div>
        </li>
        <li>
          <a class="row" href="/settings/data/compare">
            <span class="t">Compare answers</span>
            <span class="r muted">{summary.open > 0 ? `${summary.open} waiting` : "none waiting"}</span>
          </a>
        </li>
      </ol>
    </div>
  </Section>
);
