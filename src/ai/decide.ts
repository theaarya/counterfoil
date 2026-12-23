import { z } from "zod";
import type { StepOutcome } from "../collector/steps";
import { MATTERS_FROM, ruleMatters } from "../analysis/news";
import type { Fetcher } from "../prices/sources";

// Sorting headlines with a decision model: it answers a fixed question with a number and writes nothing, so it is
// cheaper and steadier than a language model for this. Only public headlines and the name of the share or fund go
// out (the free tier may use what it is sent); never an amount, a person or an account. Without a key, the rules in
// src/analysis/news.ts sort alone. The request shape is
// from Google's documentation (ai.google.dev/gemini-api/docs/decisions).

const DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const MODEL = "gemini-decision-2";
const SORTED_BY = "gemini-decision";
const PER_CALL = 20;
const CALLS_PER_RUN = 8;
const TIMEOUT_MS = 20_000;

/**
 * Google refuses some places (the 8 am run of 2026-12-21: HTTP 400 "User location is not supported for the API use."), and
 * Cloudflare runs scheduled work wherever it has room: the placement setting holds only for requests to the Worker. So the
 * nightly question goes through one, to a host nobody outside can reach. It adds no key: the caller sends its own.
 */
const PLACED_HOST = "placed.internal";
export const isPlaced = (url: URL) => url.hostname === PLACED_HOST;
export const askGoogle = async (request: Request, fetcher: Fetcher): Promise<Response> =>
  fetcher(DECISIONS_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": request.headers.get("x-goog-api-key") ?? "" },
    body: await request.text(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
/** Asks from where the Worker is placed. Without the binding (local work) it asks from here. */
export const placed = (self: { fetch: (url: string, init?: RequestInit) => Promise<Response> } | undefined, fetcher: Fetcher): Fetcher =>
  self ? (_url, init) => self.fetch(`https://${PLACED_HOST}/`, init) : fetcher;

const refusal = z.looseObject({ error: z.looseObject({ message: z.string() }) });
const reply = z.looseObject({ answers: z.record(z.string(), z.unknown()) });
/** How sure the model is that the answer is yes. */
const answer = z.looseObject({ noul: z.number().min(0).max(1) });
/** How likely each of the answers offered is; they add up to 1. */
const toneAnswer = z.looseObject({ probabilities: z.looseObject({ good: z.number().min(0).max(1), bad: z.number().min(0).max(1) }) });

interface Unsorted {
  id: number;
  title: string;
  name: string;
}

export function decisionRequest(rows: readonly Unsorted[]) {
  return {
    model: MODEL,
    input: rows.map((r, i) => `${i + 1}. [${r.name}] ${r.title}`).join("\n"),
    questions: Object.fromEntries(
      rows.flatMap((r, i) => [[
        `h${r.id}`,
        {
          type: "noul",
          instructions: `Does headline ${i + 1} matter to someone who has held the share or fund named in its brackets for years?`,
          criteria: {
            true_description: "Something happened that changes the business or the fund: results, guidance, a deal, regulation, a change of management or of the fund's costs or manager.",
            false_description: "A retold price move, an opinion, a list of stocks to buy, or a story about something else.",
          },
        },
      ], [
        `t${r.id}`,
        {
          type: "choice",
          instructions: `Is what headline ${i + 1} reports good or bad for the business or fund named in its brackets?`,
          criteria: {
            good: "It helps: higher profit or sales, a deal or approval won, a case cleared, lower costs, a stronger position.",
            bad: "It hurts: lower profit or sales, a customer or approval lost, a ban, a penalty, a lawsuit, someone important leaving.",
            neither: "Mixed, unclear, about something else, or only what the price did or may do.",
          },
        },
      ]]),
    ),
  };
}

/** Scores the headlines not sorted yet, newest first, and says which are good or bad news. Any failure leaves them to the rules, and without a tone. */
export async function sortNews(db: D1Database, fetcher: Fetcher, key: string | undefined): Promise<StepOutcome> {
  if (!key) return { source: "news_sort", ok: true, rows: 0, skipped: true, detail: "by rules; no decision model is connected" };
  const { results } = await db
    .prepare(
      `SELECT n.id, n.title, COALESCE(i.name, i.symbol) AS name FROM news_items n JOIN instruments i ON n.subject = 'ins:' || i.id
       WHERE (n.matters IS NULL OR n.tone IS NULL) AND n.kind = 'news' ORDER BY n.published_at DESC LIMIT ?`,
    )
    .bind(PER_CALL * CALLS_PER_RUN)
    .all<Unsorted>();
  let rows = 0;
  let differ = 0;
  for (let i = 0; i < results.length; i += PER_CALL) {
    const batch = results.slice(i, i + PER_CALL);
    try {
      const res = await fetcher(DECISIONS_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(decisionRequest(batch)),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Google names the rule a refused request broke, so the next morning's note says it too.
      if (!res.ok) throw new Error([`HTTP ${res.status}`, refusal.safeParse(await res.json().catch(() => null)).data?.error.message].filter(Boolean).join(": "));
      const { answers } = reply.parse(await res.json());
      const scored = batch.flatMap((r) => {
        // Each by itself: one the model couldn't score keeps the rules' reading and the rest go in.
        const one = answer.safeParse(answers[`h${r.id}`]);
        const tone = toneAnswer.safeParse(answers[`t${r.id}`]).data?.probabilities;
        return one.success ? [{ ...r, score: one.data.noul, tone: tone ? tone.good - tone.bad : null }] : [];
      });
      if (scored.length === 0) throw new Error("no answer between 0 and 1");
      await db.batch(scored.map((r) => db.prepare("UPDATE news_items SET matters = ?, tone = ?, sorted_by = ? WHERE id = ?").bind(r.score, r.tone, SORTED_BY, r.id)));
      rows += scored.length;
      differ += scored.filter((r) => (r.score >= MATTERS_FROM) !== (ruleMatters({ kind: "news", title: r.title, url: "" }) >= MATTERS_FROM)).length;
    } catch (error) {
      // The error names the step and status only; the key travels in a header and is never part of it.
      return { source: "news_sort", ok: false, rows, detail: error instanceof z.ZodError ? "unexpected answer from the decision model" : error instanceof Error ? error.message.slice(0, 120) : "unknown" };
    }
  }
  return { source: "news_sort", ok: true, rows, ...(rows > 0 && { detail: `${differ} of ${rows} differ from the rules` }) };
}
