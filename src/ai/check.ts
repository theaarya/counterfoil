// Code checks on every line a model writes, before anything is shown. A line that fails is dropped, with its reason
// kept for review. Pure.

import { LIMITS, type PromptId } from "./prompts";

export interface Fact {
  /** "f1"…, or "n1"… for a headline. */
  id: string;
  text: string;
}

export interface FactSheet {
  /** What the sheet is about: "holding:12", "portfolio", "market", "ask". */
  subject: string;
  /** One line naming the subject, shown to the model first. */
  title: string;
  facts: Fact[];
}

export interface Line {
  text: string;
  cites: string[];
}

export interface Dropped {
  text: string;
  reason: string;
}

/** The sheet as the model reads it. */
export function renderSheet(sheet: FactSheet): string {
  return [sheet.title, ...sheet.facts.map((f) => `[${f.id}] ${f.text}`)].join("\n");
}

// [f1], [f1, n2], and 【f1】, the form gpt-oss writes by habit.
const CITE = /[\[【]\s*([fn]\d+(?:\s*,\s*[fn]\d+)*)\s*[\]】]/g;
// Signs, thousands separators and decimals; "−" is the typographic minus the app writes.
const NUMBER = /[+−-]?\d[\d,]*(?:\.\d+)?/g;
/** Words that turn a description into advice. "buy" and "sell" are allowed only when a cited fact uses them (analysts' ratings). */
const ADVICE = /\b(should|must|recommend\w*|advis\w*|consider (?:buying|selling|adding|exiting)|time to|book (?:profits?|gains)|accumulate|add more|switch to|exit now|forecast\w*|predict\w*|target price|will (?:rise|fall|go up|go down|recover|rebound))\b/i;
// "holding" is left out: the app calls every investment a holding.
const TRADE = /\b(?:buy(?:ing|s)?|sell(?:ing|s)?|hold|holds)\b/gi;

// A headline's date: its hyphens aren't minus signs, so "2026-12-10" can't ground "fell 12%".
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
// Words that say which way an unsigned percentage went: "rose 3%", "3% below", "9% off its high".
const UP = /^(?:up|rose|rise[sn]?|rising|gain(?:s|ed|ing)?|above|higher|climb(?:s|ed|ing)?|jump(?:s|ed)?|advanced?)$/i;
const DOWN = /^(?:down|fell|fall(?:s|en|ing)?|drops?|dropp(?:ed|ing)|declin(?:e|es|ed|ing)|lost|los(?:e|es|ing)|below|lower|slips?|slipp(?:ed|ing)|slid|off)$/i;

interface Num {
  raw: string;
  value: number;
  decimals: number;
  /** Written with a sign, so the sign must match too. */
  signed: boolean;
  percent: boolean;
  /** +1 or −1 from its sign, or for an unsigned percentage from a direction word beside it; else 0. */
  dir: number;
}

/** The direction word nearest the number within its clause: up to three words before it or after it. */
function direction(text: string, start: number, end: number): number {
  const before = (text.slice(0, start).split(/[,;:()]/).at(-1)?.match(/[a-z]+/gi) ?? []).slice(-3).reverse();
  const after = (text.slice(end).split(/[,;:().]/)[0]?.match(/[a-z]+/gi) ?? []).slice(0, 3);
  for (let i = 0; i < 3; i++) {
    for (const w of [before[i], after[i]]) {
      if (w && UP.test(w)) return 1;
      if (w && DOWN.test(w)) return -1;
    }
  }
  return 0;
}

const numbersIn = (source: string): Num[] => {
  const text = source.replace(ISO_DATE, "$1 $2 $3");
  return [...text.matchAll(NUMBER)].map((m) => {
    const raw = m[0];
    const end = m.index + raw.length;
    const clean = raw.replace(/,/g, "").replace("−", "-");
    const decimals = clean.includes(".") ? (clean.split(".")[1] as string).length : 0;
    const value = Number(clean);
    const signed = /^[+−-]/.test(raw);
    const percent = /^\s?%/.test(text.slice(end));
    return { raw, value, decimals, signed, percent, dir: signed ? Math.sign(value) : percent ? direction(text, m.index, end) : 0 };
  });
};

/**
 * True when `n` is a number in the facts, allowing the line to round it (12.43 in a fact grounds 12.4). A percentage
 * needs a percentage, and where both say which way it went (a sign or a word like "fell"), they must agree.
 */
function grounded(n: Num, facts: readonly string[]): boolean {
  const half = 0.5 * 10 ** -n.decimals + 1e-9;
  return facts.some((f) =>
    numbersIn(f).some(
      (m) =>
        m.decimals >= n.decimals &&
        (!n.percent || m.percent) &&
        Math.abs(Math.abs(m.value) - Math.abs(n.value)) <= half &&
        // A fact with no sign or word reads as positive to a signed line, as before.
        (m.dir !== 0 ? n.dir === 0 || n.dir === m.dir : !n.signed || n.value >= 0),
    ),
  );
}

/** Splits the model's reply into lines and keeps those that pass every check. */
export function checkReply(reply: string, sheet: FactSheet, job: PromptId): { lines: Line[]; dropped: Dropped[] } {
  const limit = LIMITS[job];
  const known = new Map(sheet.facts.map((f) => [f.id, f.text]));
  const lines: Line[] = [];
  const dropped: Dropped[] = [];
  const candidates = reply
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, "").replace(/\*\*/g, "").trim())
    .filter((l) => l.length > 0);
  for (const raw of candidates) {
    const cites = [...new Set([...raw.matchAll(CITE)].flatMap((m) => (m[1] as string).split(/\s*,\s*/)))];
    const text = raw.replace(CITE, "").replace(/\s+([.,;:])/g, "$1").replace(/\s{2,}/g, " ").trim();
    const drop = (reason: string) => dropped.push({ text: raw, reason });
    if (lines.length >= limit.lines) {
      drop("over the line limit");
      continue;
    }
    if (text.length === 0) continue;
    if (text.length > limit.chars) {
      drop(`longer than ${limit.chars} characters`);
      continue;
    }
    const unknown = cites.filter((c) => !known.has(c));
    if (unknown.length > 0) {
      drop(`cites ${unknown.join(", ")}, which the sheet doesn't have`);
      continue;
    }
    const cited = cites.map((c) => known.get(c) as string);
    const numbers = numbersIn(text);
    if (cites.length === 0 && (numbers.length > 0 || !limit.uncitedPlain)) {
      drop("cites no fact");
      continue;
    }
    // The title names the subject, so a number in its name ("Midcap 150") needs no fact.
    const loose = numbers.filter((n) => !grounded(n, [...cited, sheet.title]));
    if (loose.length > 0) {
      drop(`${loose.map((n) => n.raw).join(", ")} not in the cited facts`);
      continue;
    }
    const advice = ADVICE.exec(text)?.[0] ?? [...text.matchAll(TRADE)].map((m) => m[0]).find((w) => !cited.some((f) => new RegExp(`\\b${w}\\b`, "i").test(f)));
    if (advice) {
      drop(`advice word "${advice}"`);
      continue;
    }
    lines.push({ text, cites });
  }
  return { lines, dropped };
}
