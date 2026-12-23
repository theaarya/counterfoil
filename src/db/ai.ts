import { z } from "zod";
import { checkup, currentMix, periodOf, SLEEVES, verdictFor, type Sleeve } from "../analysis/advice";
import { moneyView } from "../analysis/money";
import { marketReading, portfolioReading } from "../analysis/reading";
import { checkReply, renderSheet, type Dropped, type FactSheet, type Line } from "../ai/check";
import { askSheet, changesBetween, holdingSheet, marketSheet, portfolioSheet, type StateChange } from "../ai/facts";
import { DAILY_NEURONS, JUDGE_MODEL, neuronsAtMost, write, WRITER_MODEL, type AiRunner } from "../ai/model";
import { JUDGE_SYSTEM, jobOf, PROMPTS, promptHash, type PromptId, type PromptVersion } from "../ai/prompts";
import type { StepOutcome } from "../collector/steps";
import { STATEMENT_STALE_DAYS } from "../dashboard/attention";
import { FUND_TARGETS } from "../dashboard/research";
import { familyAdvice, holdingFacts, USUAL_MONTHS } from "./advice";
import { ownAnswer } from "./answers";
import { fundOverlap, fundScorecard, holdingSignals, holdingsNews, marketOverview, overlapData, type AnalystView, type NewsItem } from "./markets";
import { daysBetween } from "../lib/dates";
import { dataHealth, flowsByMonth, holdingsOn } from "./queries";

// The AI layer's storage: every note keeps the facts the model saw, its raw reply, the lines kept and the lines
// dropped with their reasons, and the prompt's version and hash. Nothing in a fact sheet names a person or a rupee amount.

export const QUESTION_MAX = 300;
/** Notes a night also written with a candidate prompt, for Data → Compare. */
const PAIRS_PER_NIGHT = 3;
/** Holdings' headlines read for the sheets (each holding keeps its newest few). */
const NEWS_READ = 200;

const SOURCE = "ai";

export interface Sheets {
  portfolio: FactSheet;
  market: FactSheet;
  holdings: FactSheet[];
}

/** Every sheet from what is stored: one wave of reads. */
export async function buildSheets(db: D1Database, asOf: string): Promise<Sheets> {
  const [rows, signals, cards, overview, overlapInputs, news, analysts] = await Promise.all([
    holdingsOn(db, asOf),
    holdingSignals(db),
    fundScorecard(db),
    marketOverview(db, asOf),
    overlapData(db),
    holdingsNews(db, NEWS_READ),
    db
      .prepare(
        `SELECT instrument_id AS instrumentId, consensus, analysts, buy_share AS buyShare, hold_share AS holdShare, sell_share AS sellShare,
                target_upside AS targetUpside, as_of AS asOf
         FROM analyst_views`,
      )
      .all<AnalystView & { instrumentId: number }>(),
  ]);
  const held = holdingFacts(rows, cards).filter((h) => h.value > 0);
  const investments = held.reduce((s, h) => s + h.value, 0);
  const newsOf = new Map<string, NewsItem[]>();
  for (const n of news) newsOf.set(n.subject, [...(newsOf.get(n.subject) ?? []), n]);
  const analystOf = new Map(analysts.results.map((a) => [a.instrumentId, a]));
  const ids = new Set(held.map((h) => h.instrumentId));

  const holdings = held.map((h) => {
    const verdict = verdictFor(h, investments);
    return holdingSheet({
      instrumentId: h.instrumentId,
      name: h.name,
      kind: h.kind,
      currency: h.currency,
      weight: investments > 0 ? h.value / investments : 0,
      verdict,
      signal: signals.get(h.instrumentId) ?? null,
      card: cards.find((c) => c.instrumentId === h.instrumentId) ?? null,
      analysts: analystOf.get(h.instrumentId) ?? null,
      news: newsOf.get(`ins:${h.instrumentId}`) ?? [],
    });
  });
  const { mix } = currentMix(held);
  const portfolio = portfolioSheet({
    holdings: held.map((h) => ({ name: h.name, weight: investments > 0 ? h.value / investments : 0, word: verdictFor(h, investments).word })),
    mix: (Object.keys(mix) as Sleeve[]).filter((k) => mix[k] > 0).map((k) => [SLEEVES[k], mix[k]]),
    reading: portfolioReading(
      [...signals].filter(([id]) => ids.has(id)).map(([, s]) => s),
      cards.filter((c) => ids.has(c.instrumentId)),
      fundOverlap(overlapInputs, rows),
      FUND_TARGETS.beatShare,
    ),
  });
  return { portfolio, market: marketSheet(overview.indices, marketReading(overview)), holdings };
}

export interface Note {
  subject: string;
  asOf: string;
  prompt: string;
  promptHash: string;
  model: string;
  question: string | null;
  facts: FactSheet;
  reply: string;
  lines: Line[];
  dropped: Dropped[];
  pair: string | null;
}

const LIMIT_REASON = "today's free AI allowance is used up";
const SILENT_REASON = "the AI model didn't answer";
const CHECKS_REASON = "no line it wrote passed the checks";
const AWAY_REASON = "the AI model runs on Cloudflare only";

/** What stands in for the model on a note no model was asked for. */
export const NO_MODEL = "none";

/** A sheet kept without words: the facts still answer, and tomorrow's run can compare with them. */
async function factsOnly(job: PromptId, sheet: FactSheet, asOf: string, why: { reason: string; model: string; error?: unknown }, question: string | null = null): Promise<Note> {
  const prompt = PROMPTS[job].current;
  const text = why.error instanceof Error ? why.error.message.slice(0, 200) : "";
  return { subject: sheet.subject, asOf, prompt: promptLabel(job, prompt), promptHash: await promptHash(prompt), model: why.model, question, facts: sheet, reply: "", lines: [], dropped: [{ text, reason: why.reason }], pair: null };
}

// ── the daily allowance ─────────────────────────────────────────────────────────────────────────────────

/** The longest prompt: what every call carries besides its sheet. */
const SYSTEM_CHARS = Math.max(JUDGE_SYSTEM.length, ...Object.values(PROMPTS).map((p) => p.current.system.length));

/** The most this one call can use. */
const callNeurons = (sheet: FactSheet, question = "") => neuronsAtMost(renderSheet(sheet).length + question.length + SYSTEM_CHARS);
/** The same for a night's note, with its second version and the judge when two prompts are being compared. */
const nightNeurons = (sheet: FactSheet, compare: boolean) =>
  compare && PROMPTS[jobOf(sheet.subject)].candidate ? 2 * callNeurons(sheet) + neuronsAtMost(renderSheet(sheet).length + SYSTEM_CHARS, 1, JUDGE_MODEL) : callNeurons(sheet);

/** Neurons left of counterfoil's own daily share, counting every call made since 00:00 UTC (when Cloudflare's day starts) at its most. */
export async function neuronsLeft(db: D1Database, now = new Date()): Promise<number> {
  const used = await db
    .prepare(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(LENGTH(facts) + LENGTH(COALESCE(question, ''))), 0) AS chars,
              COUNT(DISTINCT pair) AS judged, COALESCE(SUM(CASE WHEN pair IS NOT NULL THEN LENGTH(facts) END), 0) AS judgedChars
       FROM ai_notes WHERE created_at >= ? AND model <> '${NO_MODEL}'`,
    )
    .bind(`${now.toISOString().slice(0, 10)}T00:00:00`)
    .first<{ calls: number; chars: number; judged: number; judgedChars: number }>();
  const { calls, chars, judged, judgedChars } = used ?? { calls: 0, chars: 0, judged: 0, judgedChars: 0 };
  return DAILY_NEURONS - neuronsAtMost(chars + calls * SYSTEM_CHARS, calls) - neuronsAtMost(judgedChars + judged * SYSTEM_CHARS, judged, JUDGE_MODEL);
}

const promptLabel = (job: PromptId, p: PromptVersion) => `${job}@v${p.version}`;

/** One note: the model writes, code checks. */
export async function writeNote(ai: AiRunner, job: PromptId, prompt: PromptVersion, sheet: FactSheet, asOf: string, question: string | null = null, pair: string | null = null): Promise<Note> {
  const user = question === null ? renderSheet(sheet) : `${renderSheet(sheet)}\n\nQuestion: ${question}`;
  const reply = await write(ai, prompt.system, user);
  const { lines, dropped } = checkReply(reply, sheet, job);
  return { subject: sheet.subject, asOf, prompt: promptLabel(job, prompt), promptHash: await promptHash(prompt), model: WRITER_MODEL, question, facts: sheet, reply, lines, dropped, pair };
}

const insertNote = (db: D1Database, n: Note) =>
  db
    .prepare(
      `INSERT INTO ai_notes (subject, as_of, prompt, prompt_hash, model, question, facts, reply, lines, dropped, pair)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(n.subject, n.asOf, n.prompt, n.promptHash, n.model, n.question, JSON.stringify(n.facts), n.reply, JSON.stringify(n.lines), JSON.stringify(n.dropped), n.pair);

/** The judge's pick between two notes of the same sheet: which prompt's note it prefers. */
async function judge(ai: AiRunner, sheet: FactSheet, current: Note, candidate: Note): Promise<"current" | "candidate" | "tie" | null> {
  const show = (n: Note) => n.lines.map((l) => l.text).join("\n") || "(nothing passed the checks)";
  try {
    const reply = await write(ai, JUDGE_SYSTEM, `${renderSheet(sheet)}\n\nA:\n${show(current)}\n\nB:\n${show(candidate)}`, JUDGE_MODEL);
    const winner = /"winner"\s*:\s*"(A|B|tie)"/i.exec(reply)?.[1]?.toUpperCase();
    return winner === "A" ? "current" : winner === "B" ? "candidate" : winner === "TIE" ? "tie" : null;
  } catch {
    return null;
  }
}

export interface NightNotes {
  notes: Note[];
  /** Comparisons opened tonight, with the judge's pick. */
  pairs: { pair: string; judge: "current" | "candidate" | "tie" | null }[];
  failed: string[];
}

/** One subject's notes for the night: the current prompt, and the candidate too when one is being compared. */
export async function nightNote(ai: AiRunner, sheet: FactSheet, asOf: string, compare: boolean): Promise<NightNotes> {
  const job = jobOf(sheet.subject);
  const { current, candidate } = PROMPTS[job];
  const pair = compare && candidate ? `${sheet.subject}:${asOf}` : null;
  const note = await writeNote(ai, job, current, sheet, asOf, null, pair);
  if (!pair || !candidate) return { notes: [note], pairs: [], failed: [] };
  const other = await writeNote(ai, job, candidate, sheet, asOf, null, pair);
  return { notes: [note, other], pairs: [{ pair, judge: await judge(ai, sheet, note, other) }], failed: [] };
}

/** One subject's night within the allowance: its notes, or its facts alone once the day's share is used up. `left` is what remains before it. */
export async function nightWithin(ai: AiRunner, sheet: FactSheet, asOf: string, compare: boolean, left: number): Promise<NightNotes & { took: number }> {
  const need = nightNeurons(sheet, compare);
  if (need <= left) return { ...(await nightNote(ai, sheet, asOf, compare)), took: need };
  return { notes: [await factsOnly(jobOf(sheet.subject), sheet, asOf, { reason: LIMIT_REASON, model: NO_MODEL })], pairs: [], failed: [`${sheet.subject}: ${LIMIT_REASON}`], took: 0 };
}

/** A subject the model failed on, after its retry: the facts alone, both tries counted. */
export async function nightFailed(sheet: FactSheet, asOf: string, compare: boolean, error: unknown): Promise<NightNotes & { took: number }> {
  const message = error instanceof Error ? error.message.slice(0, 120) : "unknown";
  return { notes: [await factsOnly(jobOf(sheet.subject), sheet, asOf, { reason: SILENT_REASON, model: WRITER_MODEL, error })], pairs: [], failed: [`${sheet.subject}: ${message}`], took: 2 * nightNeurons(sheet, compare) };
}

/** Which subjects tonight also get a candidate note: the first few whose job has a candidate prompt. */
export function compareSubjects(sheets: readonly FactSheet[]): Set<string> {
  return new Set(sheets.filter((s) => PROMPTS[jobOf(s.subject)].candidate).slice(0, PAIRS_PER_NIGHT).map((s) => s.subject));
}

/** Stores the night's notes and comparisons in one batch. */
export async function saveNight(db: D1Database, night: readonly NightNotes[]): Promise<StepOutcome> {
  const notes = night.flatMap((n) => n.notes);
  const pairs = night.flatMap((n) => n.pairs);
  const failed = night.flatMap((n) => n.failed);
  if (notes.length + pairs.length > 0) {
    await db.batch([
      ...notes.map((n) => insertNote(db, n)),
      ...pairs.map((p) => db.prepare("INSERT INTO ai_votes (pair, judge) VALUES (?, ?) ON CONFLICT (pair) DO NOTHING").bind(p.pair, p.judge)),
    ]);
  }
  const written = notes.filter((n) => n.reply !== "");
  const kept = written.reduce((s, n) => s + n.lines.length, 0);
  const dropped = written.reduce((s, n) => s + n.dropped.length, 0);
  return {
    source: SOURCE,
    ok: failed.length === 0,
    rows: notes.length,
    detail: [`${kept} lines kept, ${dropped} dropped`, failed.length > 0 ? `failed: ${failed.join("; ")}` : null].filter(Boolean).join(" · "),
  };
}

export interface ShownNote {
  id: number;
  asOf: string;
  prompt: string;
  model: string;
  question: string | null;
  lines: Line[];
  dropped: number;
  /** Why there are no lines, when there are none. */
  why: string | null;
  facts: FactSheet;
}

interface NoteRow {
  id: number;
  asOf: string;
  prompt: string;
  model: string;
  question: string | null;
  lines: string;
  dropped: string;
  facts: string;
  /** 1 when the model wrote something, whatever the checks then kept. */
  written: number;
}

const NOTE_COLUMNS = "id, as_of AS asOf, prompt, model, question, lines, dropped, facts, reply <> '' AS written";
const shown = ({ written, ...r }: NoteRow): ShownNote => {
  const lines = JSON.parse(r.lines) as Line[];
  const dropped = JSON.parse(r.dropped) as Dropped[];
  return { ...r, lines, dropped: written ? dropped.length : 0, why: lines.length > 0 ? null : written ? CHECKS_REASON : (dropped[0]?.reason ?? SILENT_REASON), facts: JSON.parse(r.facts) as FactSheet };
};

/** The newest note for a subject from the current prompt, if it kept any line; a night kept as facts alone is passed over. */
export async function latestNote(db: D1Database, subject: string): Promise<ShownNote | null> {
  const job = jobOf(subject);
  const row = await db
    .prepare(`SELECT ${NOTE_COLUMNS} FROM ai_notes WHERE subject = ? AND prompt = ? AND reply <> '' ORDER BY id DESC LIMIT 1`)
    .bind(subject, promptLabel(job, PROMPTS[job].current))
    .first<NoteRow>();
  const note = row ? shown(row) : null;
  return note && note.lines.length > 0 ? note : null;
}

export const askInput = z.object({ question: z.string().trim().min(3).max(QUESTION_MAX) });

/** The last two nights' sheets, newest first: every fact, or only those that state a word or a trend. */
export async function lastNights(db: D1Database, asOf: string, only: "states" | "all"): Promise<{ asOf: string; sheets: FactSheet[] }[]> {
  const states = "AND (n.subject = 'market' OR json_extract(f.value, '$.text') LIKE 'Counterfoil''s word:%' OR json_extract(f.value, '$.text') LIKE 'Trend:%')";
  const { results } = await db
    .prepare(
      `SELECT n.subject, n.as_of AS asOf, json_extract(n.facts, '$.title') AS title, json_extract(f.value, '$.id') AS id, json_extract(f.value, '$.text') AS text
       FROM ai_notes n, json_each(n.facts, '$.facts') f
       WHERE n.id IN (SELECT MAX(id) FROM ai_notes
                      WHERE subject <> 'ask' AND as_of IN (SELECT DISTINCT as_of FROM ai_notes WHERE subject <> 'ask' AND as_of <= ? ORDER BY as_of DESC LIMIT 2)
                      GROUP BY subject, as_of) ${only === "states" ? states : ""}
       ORDER BY n.as_of DESC, n.id, f.key`,
    )
    .bind(asOf)
    .all<{ subject: string; asOf: string; title: string; id: string; text: string }>();
  const nights = new Map<string, Map<string, FactSheet>>();
  for (const r of results) {
    const night = nights.get(r.asOf) ?? new Map<string, FactSheet>();
    const sheet = night.get(r.subject) ?? { subject: r.subject, title: r.title, facts: [] };
    sheet.facts.push({ id: r.id, text: r.text });
    night.set(r.subject, sheet);
    nights.set(r.asOf, night);
  }
  return [...nights].map(([day, sheets]) => ({ asOf: day, sheets: [...sheets.values()] }));
}

/** What last night's facts say changed since the night before; null until two nights can be compared. */
export async function nightChanges(db: D1Database, asOf: string): Promise<StateChange[] | null> {
  const [now, before] = await lastNights(db, asOf, "states");
  return now && before && now.asOf === asOf ? changesBetween(before.sheets, now.sheets) : null;
}

/** Everything a question can be answered from: last night's stored sheets (worked out again if that night kept none) and the whole picture. */
async function questionSheet(db: D1Database, today: string, asOf: string): Promise<FactSheet> {
  const [nights, { advice }, flows, health] = await Promise.all([lastNights(db, asOf, "all"), familyAdvice(db, today, asOf), flowsByMonth(db, today, USUAL_MONTHS + 1), dataHealth(db, asOf)]);
  const [now, before] = nights;
  const stored = now?.asOf === asOf ? now.sheets : [];
  const of = (subject: string) => stored.find((x) => x.subject === subject);
  const portfolio = of("portfolio");
  const market = of("market");
  const sheets: Sheets = portfolio && market ? { portfolio, market, holdings: stored.filter((x) => x.subject.startsWith("holding:")) } : await buildSheets(db, asOf);
  const investments = advice.facts.holdings.reduce((s, h) => s + Math.max(0, h.value), 0);
  return askSheet(sheets.portfolio, sheets.market, sheets.holdings, {
    night: periodOf(advice.night),
    changes: stored.length > 0 && before ? changesBetween(before.sheets, stored) : [],
    money: moneyView(flows, today, USUAL_MONTHS),
    checks: checkup(advice.facts),
    unjudged: advice.facts.holdings.filter((h) => h.value > 0).flatMap((h) => {
      const v = verdictFor(h, investments);
      return v.word === "none" && h.kind === "mf" ? [{ name: h.name, reason: v.reason }] : [];
    }),
    staleStatements: health.statementAccounts.filter((a) => a.lastTxnDate === null || daysBetween(a.lastTxnDate, today) > STATEMENT_STALE_DAYS).length,
  });
}

/**
 * A question answered from the stored facts. One about amounts is answered by Counterfoil itself, for one person or the family; for the rest the model only puts
 * the facts into words: without it (its allowance used up, no answer, or not running here) the question still gets its page,
 * with the facts nearest to it. Null before anything is valued.
 */
export async function ask(db: D1Database, ai: AiRunner | undefined, question: string, today: string, asOf: string | null, personId: string | null = null): Promise<{ id: number } | null> {
  if (!asOf) return null;
  const own = await ownAnswer(db, question, today, asOf, personId);
  if (own.length > 0) {
    const kept = await factsOnly("ask", { subject: "ask", title: question, facts: [] }, asOf, { reason: "", model: NO_MODEL }, question);
    return { id: (await insertNote(db, { ...kept, lines: own, dropped: [] }).first<number>("id")) as number };
  }
  const [sheet, left] = await Promise.all([questionSheet(db, today, asOf), neuronsLeft(db)]);
  const without = (why: Parameters<typeof factsOnly>[3]) => factsOnly("ask", sheet, asOf, why, question);
  const note = !ai
    ? await without({ reason: AWAY_REASON, model: NO_MODEL })
    : callNeurons(sheet, question) > left
      ? await without({ reason: LIMIT_REASON, model: NO_MODEL })
      : await writeNote(ai, "ask", PROMPTS.ask.current, sheet, asOf, question).catch((error: unknown) => without({ reason: SILENT_REASON, model: WRITER_MODEL, error }));
  return { id: (await insertNote(db, note).first<number>("id")) as number };
}

export async function askNote(db: D1Database, id: number): Promise<ShownNote | null> {
  const row = await db.prepare(`SELECT ${NOTE_COLUMNS} FROM ai_notes WHERE id = ? AND subject = 'ask'`).bind(id).first<NoteRow>();
  return row ? shown(row) : null;
}

export async function recentAsks(db: D1Database, limit = 5): Promise<{ id: number; question: string; asOf: string }[]> {
  return (await db.prepare("SELECT id, question, as_of AS asOf FROM ai_notes WHERE subject = 'ask' ORDER BY id DESC LIMIT ?").bind(limit).all<{ id: number; question: string; asOf: string }>()).results;
}

export interface Comparison {
  pair: string;
  /** Shown as A and B; which is which is decided by the pair's name, so it stays put between visits. */
  a: ShownNote;
  b: ShownNote;
  aIs: "current" | "candidate";
}

export interface CompareView {
  open: Comparison[];
  decided: { current: number; candidate: number; tie: number; judgeAgrees: number; judged: number };
}

const flip = (pair: string) => [...pair].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 2 === 1;

export async function compareView(db: D1Database): Promise<CompareView> {
  const [open, decided] = await db.batch<NoteRow & { pair: string } | { choice: string; judge: string | null }>([
    db.prepare(`SELECT ${NOTE_COLUMNS}, n.pair FROM ai_notes n JOIN ai_votes v ON v.pair = n.pair WHERE v.choice IS NULL ORDER BY n.id`),
    db.prepare("SELECT choice, judge FROM ai_votes WHERE choice IS NOT NULL"),
  ]);
  const byPair = new Map<string, (NoteRow & { pair: string })[]>();
  for (const r of (open?.results ?? []) as (NoteRow & { pair: string })[]) byPair.set(r.pair, [...(byPair.get(r.pair) ?? []), r]);
  const comparisons: Comparison[] = [];
  for (const [pair, rows] of byPair) {
    const job = rows[0]?.prompt.split("@")[0] as PromptId;
    const current = rows.find((r) => r.prompt === promptLabel(job, PROMPTS[job].current));
    const candidate = rows.find((r) => r !== current);
    if (!current || !candidate) continue;
    const swap = flip(pair);
    comparisons.push({ pair, a: shown(swap ? candidate : current), b: shown(swap ? current : candidate), aIs: swap ? "candidate" : "current" });
  }
  const votes = (decided?.results ?? []) as { choice: string; judge: string | null }[];
  return {
    open: comparisons,
    decided: {
      current: votes.filter((v) => v.choice === "current").length,
      candidate: votes.filter((v) => v.choice === "candidate").length,
      tie: votes.filter((v) => v.choice === "tie").length,
      judged: votes.filter((v) => v.judge !== null).length,
      judgeAgrees: votes.filter((v) => v.judge !== null && v.judge === v.choice).length,
    },
  };
}

export const voteInput = z.object({ pair: z.string().min(1).max(200), pick: z.enum(["a", "b", "tie"]) });

/** Records the pick; A and B are mapped back to the prompts here, so the page never says which is which. */
export async function vote(db: D1Database, input: z.infer<typeof voteInput>): Promise<boolean> {
  const aIs = flip(input.pair) ? "candidate" : "current";
  const choice = input.pick === "tie" ? "tie" : input.pick === "a" ? aIs : aIs === "current" ? "candidate" : "current";
  return (await db.prepare("UPDATE ai_votes SET choice = ?, decided_at = ? WHERE pair = ? AND choice IS NULL RETURNING pair").bind(choice, new Date().toISOString(), input.pair).first()) !== null;
}

/** For Data: the newest night's notes in numbers. */
export async function aiSummary(db: D1Database): Promise<{ asOf: string | null; notes: number; kept: number; dropped: number; open: number }> {
  const [night, open] = await db.batch<{ asOf: string | null; notes: number; kept: number | null; dropped: number | null } | { n: number }>([
    db.prepare(
      // The newest note per subject and prompt, so a second run on the same day isn't counted twice.
      `SELECT MAX(as_of) AS asOf, COUNT(*) AS notes, SUM(json_array_length(lines)) AS kept, SUM(json_array_length(dropped)) AS dropped
       FROM ai_notes WHERE id IN (
         SELECT MAX(id) FROM ai_notes
         WHERE subject != 'ask' AND reply <> '' AND as_of = (SELECT MAX(as_of) FROM ai_notes WHERE subject != 'ask' AND reply <> '')
         GROUP BY subject, prompt)`,
    ),
    db.prepare("SELECT COUNT(*) AS n FROM ai_votes WHERE choice IS NULL"),
  ]);
  const n = night?.results[0] as { asOf: string | null; notes: number; kept: number | null; dropped: number | null } | undefined;
  return { asOf: n?.asOf ?? null, notes: n?.notes ?? 0, kept: n?.kept ?? 0, dropped: n?.dropped ?? 0, open: (open?.results[0] as { n: number } | undefined)?.n ?? 0 };
}
