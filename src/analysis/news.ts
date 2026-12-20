// Sorting headlines for the page: what kind of story each is, and one row per story when several publishers ran it.
// Rules read titles only (no model, no sentiment scores); anything they can't place shows without a label.

export interface Headline {
  kind: "news" | "filing";
  title: string;
  url: string;
  publisher: string | null;
  publishedAt: string;
}

export interface Story<T extends Headline> {
  /** The row shown: a top publisher's if one ran it, else the newest. */
  lead: T;
  /** Other publishers' versions folded under it. */
  more: number;
  label: string | null;
}

// First match wins, so narrower kinds come before broader ones.
const FILING_LABELS: [RegExp, string][] = [
  [/financial results?|\bresults?\b/i, "Results"],
  [/dividend|bonus|split|buy-?back|record date/i, "Payout"],
  [/board meeting/i, "Board"],
  [/appoint|resign|cessation|director|chief|\bceo\b|\bcfo\b/i, "People"],
];
const NEWS_LABELS: [RegExp, string][] = [
  [/\b(q[1-4]|quarterly|results|earnings|net profit|revenue|eps|guidance|10-q|10-k)\b/i, "Results"],
  [/\b(target price|price target)\b|\b(upgrades?|downgrades?|upgraded|downgraded)\b.*\b(buy|sell|hold|neutral|outperform|underperform|overweight|underweight)\b|\binitiates? (coverage|at)\b/i, "Rating"],
  [/\b(dividend|buy-?back|bonus issue|stock split|record date)\b/i, "Payout"],
  [/\b(sebi|rbi|sec|ftc|doj|probe|subpoena|penalt(y|ies)|lawsuit|sues|sued|court|regulators?|antitrust|export (curbs?|controls?))\b/i, "Regulation"],
  [/\b(appoints?|appointed|resigns?|resignation|steps down|new (ceo|cfo|chairman|chief executive|fund manager))\b/i, "People"],
  [/\b(acquires?|acquisition|merger|to acquire|to buy .* stake|raises stake|cuts stake|stake sale|ipo|joint venture)\b/i, "Deal"],
  [/\b(aum|inflows?|outflows?|nfo|cash holdings?)\b|\bput its money\b/i, "Fund"],
  [/\?$|\b(should you|is it time|must-buy|buy now|best .* (stocks|funds) to)\b/i, "View"],
  [/\b(shares?|stock)\b.*\b(rises?|rose|jumps?|surges?|falls?|fell|drops?|slumps?|rall(y|ies)|tumbles?|sinks?|soars?|slides?)\b/i, "Price"],
];

/** A short label for what a headline is about, or null when no rule fits. */
export function headlineLabel(h: Pick<Headline, "kind" | "title" | "url">): string | null {
  if (h.kind === "filing") return FILING_LABELS.find(([re]) => re.test(h.title))?.[1] ?? "Filing";
  // Seeking Alpha's /article/ pages are contributors' analysis; its /news/ items are reporting.
  if (/^https:\/\/seekingalpha\.com\/article\//.test(h.url)) return "Analysis";
  return NEWS_LABELS.find(([re]) => re.test(h.title))?.[1] ?? null;
}

/** Publishers that lead a story when they ran it. Matched on the name Bing gives, without " on MSN". */
const TOP_PUBLISHERS =
  /^(reuters|bloomberg|the wall street journal|wsj|financial times|cnbc|associated press|the economic times|economic times|mint|business standard|moneycontrol|the hindu businessline|businessline|the financial express|financial express|ndtv profit|cnbctv18|cnbc-tv18|barron'?s|marketwatch|seeking alpha|nse)\b/i;
export const isTopPublisher = (publisher: string | null) => TOP_PUBLISHERS.test((publisher ?? "").replace(/\s+on msn$/i, ""));

const STOP_WORDS = new Set(
  "a an the of to in on for and or is are as at by with from its it this that after amid over into about vs than more most new says say said stock stocks share shares price prices market markets news today".split(" "),
);
/** Share of title words two headlines have in common, from which they count as one story. */
const SAME_STORY = 0.25;
const SAME_STORY_HOURS = 72;

const words = (title: string, skip: Set<string>) =>
  new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9$%.]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w) && !skip.has(w)),
  );

const overlap = (a: Set<string>, b: Set<string>) => {
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  const union = a.size + b.size - common;
  return union === 0 ? 0 : common / union;
};

/**
 * One row per story, newest story first. Headlines within 72 hours sharing a quarter of their words (the holding's
 * own name aside) fold into one; filings never fold.
 */
export function groupStories<T extends Headline>(items: T[], name: string | null = null): Story<T>[] {
  const skip = name ? words(name, new Set()) : new Set<string>();
  const sorted = [...items].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const groups: { members: T[]; words: Set<string>[] }[] = [];
  for (const item of sorted) {
    const w = words(item.title, skip);
    const near = (other: T) => Math.abs(Date.parse(other.publishedAt) - Date.parse(item.publishedAt)) <= SAME_STORY_HOURS * 3_600_000;
    const group =
      item.kind === "filing" ? undefined : groups.find((g) => g.members[0]?.kind === "news" && g.members.some((m, i) => near(m) && overlap(g.words[i] as Set<string>, w) >= SAME_STORY));
    if (group) {
      group.members.push(item);
      group.words.push(w);
    } else groups.push({ members: [item], words: [w] });
  }
  return groups
    .map(({ members }) => {
      const lead = members.find((m) => isTopPublisher(m.publisher)) ?? (members[0] as T);
      return { lead, more: members.length - 1, label: headlineLabel(lead), newest: (members[0] as T).publishedAt };
    })
    .sort((a, b) => b.newest.localeCompare(a.newest))
    .map(({ lead, more, label }) => ({ lead, more, label }));
}

/** Kinds of headline that say something happened, and kinds that retell a price move or give a view. */
const EVENT_LABELS = new Set(["Results", "Payout", "Regulation", "People", "Deal", "Board", "Filing", "Fund"]);
const BACKGROUND_LABELS = new Set(["Price", "View", "Analysis"]);
/** From here up a headline is shown; under it, it folds away. */
export const MATTERS_FROM = 0.5;

/** How likely a headline is to matter to someone holding the share or fund, by rules on its kind: 0 to 1. */
export function ruleMatters(h: Pick<Headline, "kind" | "title" | "url">): number {
  const label = headlineLabel(h);
  return label === null ? MATTERS_FROM : EVENT_LABELS.has(label) ? 0.8 : BACKGROUND_LABELS.has(label) ? 0.2 : MATTERS_FROM;
}
