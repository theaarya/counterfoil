// Workers AI: an open model on Cloudflare's own network, inside the free 10,000 neurons a day (one allowance for the
// whole Cloudflare account); Cloudflare doesn't train on what it's sent. The writer and the judge come from different
// families, so the judge doesn't favour its own phrasing.

export const WRITER_MODEL = "@cf/openai/gpt-oss-120b";
export const JUDGE_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
/** Room for the model's reasoning as well as the answer (Workers AI defaults to 256, which reasoning can use up). */
const MAX_TOKENS = 2048;

/** Neurons per million tokens in and out (Cloudflare's price list, December 2026). */
const NEURONS_PER_MILLION: Record<string, readonly [input: number, output: number]> = {
  [WRITER_MODEL]: [31_818, 68_182],
  [JUDGE_MODEL]: [26_668, 204_805],
};
/** Low on purpose (English runs near 4), so a prompt is never counted as smaller than it is. */
const CHARS_PER_TOKEN = 3;
/** The most counterfoil may use a day: half the account's free 10,000, leaving the rest to whatever else runs there. */
export const DAILY_NEURONS = 5_000;

/** The most `calls` calls can use, with `chars` characters of prompt between them and every reply at its full length. */
export function neuronsAtMost(chars: number, calls = 1, model = WRITER_MODEL): number {
  const [input, output] = NEURONS_PER_MILLION[model] as readonly [number, number];
  return ((chars / CHARS_PER_TOKEN) * input + calls * MAX_TOKENS * output) / 1_000_000;
}

/** The one call this layer makes; typed loosely because the binding's model map changes with every release. */
export interface AiRunner {
  run(model: string, input: object): Promise<unknown>;
}

/** The answer's text from either response shape Workers AI returns (chat completions, or `response`). */
export function replyText(res: unknown): string | null {
  const r = res as { choices?: { message?: { content?: unknown } }[]; response?: unknown; output_text?: unknown } | null;
  const text = r?.choices?.[0]?.message?.content ?? r?.response ?? r?.output_text;
  return typeof text === "string" && text.trim().length > 0 ? text : null;
}

/** Field names of a response, for an error message: never its content. */
export const shapeOf = (res: unknown) => (res && typeof res === "object" ? Object.keys(res).join(",") : typeof res);

export async function write(ai: AiRunner, system: string, user: string, model = WRITER_MODEL): Promise<string> {
  const res = await ai.run(model, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: MAX_TOKENS,
    ...(model === WRITER_MODEL && { reasoning_effort: "low" }),
  });
  const text = replyText(res);
  if (text === null) throw new Error(`no text in the model's reply (fields: ${shapeOf(res)})`);
  return text;
}
