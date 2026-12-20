// Questions to tap, and the facts nearest a question when the model can't put an answer into words. Pure.

import type { Fact } from "./check";

interface Preset {
  question: string;
  /** The facts that answer it, by how they start. */
  facts: RegExp;
}

export const PRESETS = {
  changed: { question: "What changed since last night?", facts: /^Since last night · / },
  flow: { question: "Where does my money go?", facts: /^Money · / },
  most: { question: "What do I hold most of?", facts: /^Investments · (?:Largest holdings|Mix of investments|Spread)/ },
  trailing: { question: "Which of my funds trail their index?", facts: /^Investments · Funds|· Fund return over 1 year/ },
  markets: { question: "How are the markets doing?", facts: /^Market · / },
  missing: { question: "What is missing from the picture?", facts: /^Missing · |^Checkup · .* fails\b/ },
} satisfies Record<string, Preset>;

/** A holding's name without its plan and option, as the app's facts and questions call it. */
export const plainName = (name: string) => name.replace(/\s*[-(]\s*(?:direct|regular|growth)\b.*$/i, "").trim() || name;
export const caseAgainst = (name: string) => `What is the case against ${plainName(name)}?`;

const COMMON = new Set("a about after all am an and any are as at be been best but by can did do does for from had has have how i if in into is it its last me more most much my of on or our out since so than that the their them there these they this to up us was we were what when which who why will with you your against case".split(" "));
const wordsOf = (text: string) => (text.toLowerCase().match(/[a-z0-9&]+/g) ?? []).filter((w) => w.length > 1 && !COMMON.has(w));
/** "funds" finds "fund", "markets" finds "market". */
const stem = (w: string) => (w.length > 4 ? w.replace(/(?:ing|es|s)$/, "") : w);

const FACTS_SHOWN = 10;

/** The facts nearest a question: a tapped question's own, a named holding's, else those sharing the most words. */
export function closestFacts(question: string, facts: readonly Fact[], limit = FACTS_SHOWN): Fact[] {
  const preset = Object.values(PRESETS).find((p) => p.question.toLowerCase() === question.trim().toLowerCase());
  if (preset) return facts.filter((f) => preset.facts.test(f.text)).slice(0, limit);
  const asked = question.toLowerCase();
  const named = facts.filter((f) => {
    const subject = f.text.split(" · ")[0] as string;
    return subject.length > 3 && asked.includes(subject.toLowerCase());
  });
  if (named.length > 0) return named.slice(0, limit);
  const words = [...new Set(wordsOf(question).map(stem))];
  return facts
    .map((f, i) => ({ f, i, score: words.filter((w) => f.text.toLowerCase().includes(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.f);
}

/** The facts as a list under one question: a label they all carry ("Money · ") is said by the question already. */
export function withoutSharedLabel(facts: readonly Fact[]): string[] {
  const label = facts[0]?.text.split(" · ")[0];
  const shared = label !== undefined && facts.every((f) => f.text.startsWith(`${label} · `));
  return facts.map((f) => (shared ? f.text.slice(label.length + " · ".length) : f.text));
}
