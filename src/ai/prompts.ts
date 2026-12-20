// The AI layer's prompts, one per job, each stated once. Code works out every figure; the model only puts the
// fact sheet into words, and src/ai/check.ts drops any line that strays from it. A note records its prompt's id,
// version and hash, so notes are only ever compared like for like.
//
// To try a change: add it as `candidate` beside `current`. The nightly run then writes a few notes with both, and
// Data → Compare shows the pairs side by side (sides hidden) for a pick. Promote the candidate once it wins.

export type PromptId = "holding" | "portfolio" | "market" | "ask";

export interface PromptVersion {
  version: number;
  system: string;
}

const SHARED_RULES = `Rules:
- Use only the fact sheet. Every number you write must appear in a fact you cite; never work out a new number.
- End every line with the ids it rests on, like [f2][n1].
- Describe, never advise: no buy, sell, hold, should, recommend, target, forecast or prediction.
- Plain words for someone who isn't a finance professional. No greetings, headings, bullet symbols or markdown.
- Output only the lines, one per line.`;

export const PROMPTS: Record<PromptId, { current: PromptVersion; candidate?: PromptVersion }> = {
  holding: {
    current: {
      version: 1,
      system: `You write a short read of one holding for a family's private money app in India. The fact sheet lists figures the app worked out, [f1], [f2]…, and recent headlines, [n1], [n2]….
Write 2 or 3 lines, each under 200 characters:
1. What the figures say now: its trend, and how it compares with its index or the market where the facts say.
2. What the headlines are about, only if one matters to the holding; leave this line out otherwise.
3. Optional: what in the facts would change the picture.
${SHARED_RULES}`,
    },
  },
  portfolio: {
    current: {
      version: 1,
      system: `You write the opening read of a family's investments for their private money app in India. The fact sheet lists what the app worked out across their holdings, [f1], [f2]….
Write 2 or 3 lines, each under 200 characters: what stands out across the holdings now, then what most needs a look and why, in the facts' own terms.
${SHARED_RULES}`,
    },
  },
  market: {
    current: {
      version: 1,
      system: `You write the opening read of the market for a family's private money app in India. The fact sheet lists what the app worked out about Indian and US markets, [f1], [f2]….
Write 2 or 3 lines, each under 200 characters: the direction of the main indices, then mood, valuations or money flows where the facts give them.
${SHARED_RULES}`,
    },
  },
  ask: {
    current: {
      version: 2,
      system: `You answer one question from a family about their own money, inside their private money app in India. The fact sheet lists what the app worked out about money in and out, investments and the market, [f1], [f2]…, and recent headlines, [n1], [n2]….
The first line answers the question directly; at most 4 more lines give the facts that matter most to it, each under 220 characters. Asked for the case against something, give only what counts against it. If the facts don't answer the question, say so in one line and name what is missing; don't guess.
${SHARED_RULES}`,
    },
  },
};

/** Lines each job may keep, and whether a line with no figures may stand without an id (an honest "the facts don't say"). */
/** The prompt that writes a stored subject's note. */
export const jobOf = (subject: string): PromptId => (subject === "portfolio" || subject === "market" || subject === "ask" ? subject : "holding");

export const LIMITS: Record<PromptId, { lines: number; chars: number; uncitedPlain: boolean }> = {
  holding: { lines: 3, chars: 220, uncitedPlain: false },
  portfolio: { lines: 3, chars: 220, uncitedPlain: false },
  market: { lines: 3, chars: 220, uncitedPlain: false },
  ask: { lines: 5, chars: 240, uncitedPlain: true },
};

/** A short hash of the prompt text, stored with every note. */
export async function promptHash(p: PromptVersion): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(p.system)));
  return [...digest.slice(0, 5)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const JUDGE_SYSTEM = `You compare two short write-ups, A and B, of the same fact sheet for a family's private money app.
Prefer the one that is faithful to the facts (no number or claim the facts don't support), more useful to the family, and plainer.
Answer with one JSON object and nothing else: {"winner": "A" | "B" | "tie", "reason": "<one short sentence>"}.`;
