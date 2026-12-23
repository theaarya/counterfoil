import type { Line } from "../ai/check";
import { UNTAGGED, moneyView } from "../analysis/money";
import { duesFor, mergeDues, taxDues, upcomingDues } from "../dashboard/attention";
import { categoryLabel, dayMonth, dueIn, inr, monthYear } from "../dashboard/format";
import { addMonths } from "../lib/dates";
import { familyAdvice, USUAL_MONTHS } from "./advice";
import { flowsByMonth, netWorthSnapshot } from "./queries";

// Questions about amounts, answered by Counterfoil itself for whoever the page is on, Me or Family. The model is never given a
// rupee or a name, so it can't answer these, and nothing here reaches it.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_WORD = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|(?<=\b(?:in|for|during|of|last) )may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?: (20\d\d))?/i;
/** Stretches of time there is no ready total for. */
const OTHER_PERIOD = /\b(years?|yearly|weeks?|weekly|today|yesterday|quarter|since|20\d\d|months)\b/i;

/** The month a question is about, "2026-11": the latest one of that name, or this one when it names none. Null for any other stretch of time. */
export function monthAsked(question: string, today: string): string | null {
  const now = today.slice(0, 7);
  const named = question.match(MONTH_WORD);
  if (named) {
    const month = String(MONTHS.indexOf(named[1]!.slice(0, 3).toLowerCase()) + 1).padStart(2, "0");
    const year = named[2] ?? (`${now.slice(0, 4)}-${month}` <= now ? now.slice(0, 4) : String(Number(now.slice(0, 4)) - 1));
    return `${year}-${month}`;
  }
  if (/\b(last|previous) month\b/i.test(question)) return addMonths(`${now}-01`, -1).slice(0, 7);
  return OTHER_PERIOD.test(question) ? null : now;
}

const SPENT = /\bhow much\b.*\b(spen[dt]|spending)\b|\bspen[dt] (on|in|for|this|last)\b|\bdid (i|we) spend\b/i;
/** "How much groceries last month": spending, when a tag has that name. */
const PERHAPS_SPENT = /^how much\b.*\bmonth\b/i;
const OPINION = /\b(should|afford|why)\b/i;
const TOPICS = {
  tax: /\btax(es)?\b/i,
  bills: /\b(bills?|premiums?|renewals?)\b/i,
  dues: /\b(coming up|falls? due(?! to)|due (next|soon|this|in))\b/i,
  worth: /\bnet ?worth\b|\bwhat am i worth\b|\bhow much (money )?(do|have) (i|we)( have)?( got)?( in (all|total))?\s*\??$/i,
} as const;
type Topic = keyof typeof TOPICS | "spent" | "perhaps";

export function topicsOf(question: string): Topic[] {
  const found: Topic[] = (Object.keys(TOPICS) as (keyof typeof TOPICS)[]).filter((t) => TOPICS[t].test(question));
  if (SPENT.test(question) && !OPINION.test(question)) found.push("spent");
  else if (found.length === 0 && (PERHAPS_SPENT.test(question) || (/^how much\b/i.test(question) && MONTH_WORD.test(question)))) found.push("perhaps");
  return found;
}

const stem = (word: string) => word.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
const wordsOf = (text: string) => text.split(/[^A-Za-z]+/).filter((w) => w.length > 2).map(stem);

const DUES_SHOWN = 5;
const YEAR_DAYS = 366;
const KINDS_SHOWN = 6;
const paise = (rupees: number) => Math.round(rupees) * 100;

/** The amounts a question asks for, one line each; empty when it asks for none of them. */
export async function ownAnswer(db: D1Database, question: string, today: string, asOf: string, viewed: string | null): Promise<Line[]> {
  const topics = topicsOf(question);
  const month = monthAsked(question, today);
  const spending = month !== null && (topics.includes("spent") || topics.includes("perhaps"));
  if (!spending && !topics.some((t) => t in TOPICS)) return [];
  const personId = /\b(family|everyone|we|our)\b/i.test(question) ? null : viewed;
  const thisMonth = month === today.slice(0, 7);
  const [{ assets, people, flows, tax }, worth, then] = await Promise.all([
    familyAdvice(db, today, asOf, personId),
    topics.includes("worth") ? netWorthSnapshot(db, asOf, "names", personId ?? undefined) : null,
    spending && !thisMonth ? flowsByMonth(db, `${month}-01`, 1, personId ?? undefined, ["spent"]) : [],
  ]);
  const name = (id: string) => people.find((p) => p.id === id)?.displayName ?? id;
  const whose = personId === null ? "Family" : name(personId);
  const lines: string[] = [];

  if (worth) {
    lines.push(`${whose} · Net worth: ${inr(worth.totalInrPaise)}`);
    if (personId === null) lines.push(...worth.byPerson.map((p) => `${p.label}: ${inr(p.valueInrPaise)}`));
    lines.push(...worth.byAssetClass.slice(0, KINDS_SHOWN).map((k) => `${k.label}: ${inr(k.valueInrPaise)}`));
  }
  if (spending) {
    const view = moneyView(flows, today, USUAL_MONTHS);
    const inMonth = then.filter((f) => f.month === month);
    const asked = new Set(wordsOf(question));
    const tags = [...new Set([...view.categories.map((c) => c.category), ...inMonth.map((f) => f.category)])];
    const named = tags.filter((t) => t !== UNTAGGED && wordsOf(t).some((w) => asked.has(w)));
    const when = `in ${monthYear(month)}${thisMonth ? " so far" : ""}`;
    const spent = (tag: string | null) => (thisMonth ? (tag === null ? view.now.spent : (view.categories.find((c) => c.category === tag)?.now ?? 0)) : inMonth.reduce((s, f) => (tag === null || f.category === tag ? s + f.totalMinor : s), 0));
    const usual = (tag: string | null) => Math.round((tag === null ? view.usual?.spent : view.categories.find((c) => c.category === tag)?.usual) ?? 0);
    const line = (tag: string | null) => `${whose} · Spent ${tag === null ? "in all " : `on ${categoryLabel(tag)} `}${when}: ${inr(spent(tag))}${thisMonth && usual(tag) > 0 ? `; a usual month takes ${inr(usual(tag))}` : ""}`;
    if (!thisMonth && inMonth.length === 0) lines.push(`${whose} · No spending is recorded ${when}`);
    else if (named.length > 0) lines.push(...named.map(line));
    else if (topics.includes("spent")) {
      if (/\bspen[dt] on\b|\bspending on\b/i.test(question)) lines.push("No tag has that name, so this is everything spent");
      lines.push(line(null));
    }
  }
  if (topics.includes("tax")) {
    const before = lines.length;
    for (const p of tax?.people ?? []) {
      const paid = p.paid.tds + p.paid.advance;
      if (p.minor || (personId !== null && p.id !== personId) || (p.tax.total < 1 && paid < 1)) continue;
      const left = p.due >= 1 ? `${inr(paise(p.due))} to go` : `${inr(paise(paid - p.tax.total))} more than it takes`;
      lines.push(`${p.name}: about ${inr(paise(p.tax.total))} for the year to 31 March${paid < 1 ? "" : `; ${inr(paise(paid))} is paid, ${left}`}`);
    }
    if (tax && lines.length === before) lines.push(`${whose} · No tax to pay so far this year`);
  }
  const bills = topics.includes("bills") && !topics.includes("dues");
  if (bills || topics.includes("dues") || topics.includes("tax")) {
    // A bill is money to pay: what comes in, and a date with nothing to pay on it, only count as "coming up".
    const from = bills ? { ...assets, deposits: [], ious: assets.ious.filter((l) => l.direction !== "lent") } : assets;
    const own = bills || topics.includes("dues") ? upcomingDues(from, name, today, YEAR_DAYS) : [];
    const taxes = taxDues(tax ?? null, today, YEAR_DAYS).filter((d) => !bills || topics.includes("tax") || d.amount !== null);
    const all = mergeDues(own, taxes).filter((d) => d.days >= 0);
    const mine = duesFor(all, personId);
    if (mine.length === 0) lines.push(`${whose} · Nothing${bills ? " to pay" : ""} falls due in the next year${all.length > 0 ? ". For the rest of the family:" : ""}`);
    const next = mine.length > 0 ? mine : all;
    lines.push(...next.slice(0, DUES_SHOWN).map((d) => `${d.title}, ${dayMonth(d.date)} (${dueIn(d.days)}): ${[d.amount, d.detail].filter(Boolean).join(" · ")}`));
  }
  return lines.map((text) => ({ text, cites: [] }));
}
