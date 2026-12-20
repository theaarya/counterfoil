// Which phone notifications to send after the nightly run. Pure: facts in, messages out.
// Settings switches each kind off: a bill or tax date, a verdict that changed, an unusual move, a source that stopped, and
// the rest of what Home lists under "Needs you". The Sunday summary always goes out.

import { WORDS, type Card, type Word } from "../analysis/advice";
import type { PhoneNeed } from "../analysis/needs";
import type { Due } from "../dashboard/attention";
import type { Kind } from "../db/prefs";
import { dayMonth } from "../dashboard/format";
import { adjustUnitChanges } from "../lab/series";
import { daysBetween } from "../lib/dates";
import { formatInrPaise } from "../lib/money";
import type { PushMessage } from "./webpush";

/** A bill, renewal or maturity is announced in its last days (this many or fewer), and once before: as early as Settings says. */
export const ALERT_DUE_DAYS = 7;
/** A day's move counts as unusual past this many standard deviations of the holding's own daily moves. */
export const MOVE_SIGMAS = 3;
/** ...and only past this size, so a calm debt fund's 0.1% day never counts. */
export const MOVE_MIN = 0.02;
/** Daily moves the usual size is measured over (about a year of trading days), and the fewest that will do. */
export const MOVE_WINDOW = 250;
export const MOVE_MIN_DAYS = 120;
/** The newest price must be this recent, and the day before it this close, or the move spans a gap in the data. */
export const MOVE_FRESH_DAYS = 5;
/** A move this close to a whole ratio (1:2, 1:5, 2:1…) is taken as a split or bonus, not a price move. */
const SPLIT_TOLERANCE = 0.01;
/** Wider for days already past: a split day also carries that day's own move, and it only has to stay out of the usual size. */
const PAST_SPLIT_TOLERANCE = 0.05;
/** A source that keeps failing is mentioned again after this many days. */
export const FAILED_AGAIN_DAYS = 7;
/** At most this many notifications in one night; the rest wait (a data error can't flood the phone). */
export const MAX_ALERTS = 8;

export interface PricePoint {
  date: string;
  price: number;
}

export interface Move {
  instrumentId: number;
  name: string;
  date: string;
  /** The day's move, 0.05 for +5%. */
  move: number;
  /** One standard deviation of the past year's daily moves. */
  usual: number;
}

const looksLikeSplit = (ratio: number, tolerance = SPLIT_TOLERANCE) => {
  const r = ratio >= 1 ? ratio : 1 / ratio;
  return Math.round(r) >= 2 && Math.abs(r / Math.round(r) - 1) <= tolerance;
};

/** The newest day's move, when it is unusual for that holding. Points oldest first. */
export function unusualMove(instrumentId: number, name: string, points: readonly PricePoint[], today: string): Move | null {
  if (points.length < MOVE_MIN_DAYS + 2) return null;
  const last = points.at(-1) as PricePoint;
  const prev = points.at(-2) as PricePoint;
  if (daysBetween(last.date, today) > MOVE_FRESH_DAYS || daysBetween(prev.date, last.date) > MOVE_FRESH_DAYS) return null;
  if (looksLikeSplit(last.price / prev.price)) return null;
  const adjusted = adjustUnitChanges(points.map((p) => ({ date: p.date, value: p.price }))).points;
  const returns: number[] = [];
  for (let i = Math.max(1, adjusted.length - MOVE_WINDOW - 1); i < adjusted.length; i++) {
    const ratio = (adjusted[i] as { value: number }).value / (adjusted[i - 1] as { value: number }).value;
    // An earlier split or bonus stays in stored prices as a halving; left in, it would swamp the usual move for a year.
    if (i < adjusted.length - 1 && looksLikeSplit(ratio, PAST_SPLIT_TOLERANCE)) continue;
    returns.push(ratio - 1);
  }
  const move = returns.pop() as number;
  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const usual = Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1));
  if (!(usual > 0) || Math.abs(move) < MOVE_MIN || Math.abs(move) < MOVE_SIGMAS * usual) return null;
  return { instrumentId, name, date: last.date, move, usual };
}

export interface HoldingWord {
  instrumentId: number;
  name: string;
  word: Word;
  reason: string;
}

export interface AlertFacts {
  today: string;
  dues: readonly Due[];
  words: readonly HoldingWord[];
  moves: readonly Move[];
  /** Sundays only: the week's change in net worth (rupees) and the To do cards still open, largest first. */
  week: { change: number | null; todo: readonly Card[] } | null;
  /** Sources the night could not read, with what went wrong. */
  failed: readonly { source: string; label: string; detail: string | null }[];
  /** Kinds switched off in Settings, and how many days ahead a bill is first mentioned. */
  off: readonly Kind[];
  dueDays: number;
  /** What else Home lists; null when it could not be worked out tonight. */
  needs: readonly PhoneNeed[] | null;
  /** alert_state: `word:<instrument>` → last word, `sent:<key>` → the day it went out. */
  state: ReadonlyMap<string, string>;
}

export interface Alert {
  /** Kept as sent once a phone took it, so it never goes out twice. */
  key: string;
  message: PushMessage;
}

const when = (days: number) => (days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`);
const pct = (x: number) => `${(Math.abs(x) * 100).toFixed(1)}%`;
const rupees = (x: number) => `${x < 0 ? "−" : "+"}${formatInrPaise(Math.round(Math.abs(x) * 100))}`;
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Set once the list Home shows has reached the phone's memory: until then what is already there is only remembered. */
const KNOWS_NEEDS = "knows:needs";

/** The night's messages, and what to keep: each holding's word for tomorrow's comparison, and things known without a message. */
export function pickAlerts(f: AlertFacts): { alerts: Alert[]; words: [key: string, word: Word][]; known: [key: string, value: string][] } {
  const alerts: Alert[] = [];
  const known: [string, string][] = [];
  const on = (kind: Kind) => !f.off.includes(kind);
  const first = f.needs !== null && !f.state.has(KNOWS_NEEDS);
  const unsent = (key: string) => !f.state.has(`sent:${key}`);

  // First, so the nightly limit never drops it: every other figure depends on these.
  for (const s of on("conn") ? f.failed : []) {
    const key = `failed:${s.source}`;
    const last = f.state.get(`sent:${key}`);
    if (last !== undefined && daysBetween(last, f.today) < FAILED_AGAIN_DAYS) continue;
    const signIn = /reconnect/.test(s.detail ?? "");
    alerts.push({
      key,
      message: {
        title: signIn ? `${s.label} needs signing in again` : `${s.label} could not be read last night`,
        body: signIn ? "Its figures stay as they were until you do: Settings, Connections" : "Its figures stay as they were. It is tried again tonight",
        url: signIn ? "/settings#connections" : `/settings/data#src-${s.source}`,
        tag: key,
      },
    });
  }

  for (const d of f.dues) {
    const near = d.days <= Math.min(ALERT_DUE_DAYS, f.dueDays);
    const key = `due:${near ? "" : "early:"}${d.id}:${d.date}`;
    if (!on(d.kind === "tax" ? "tax" : "bill") || d.days < 0 || d.days > f.dueDays || !unsent(key)) continue;
    if (first && !near) {
      known.push([`sent:${key}`, f.today]);
      continue;
    }
    alerts.push({
      key,
      message: { title: `${d.title}${d.kind === "policy" ? " due" : ""} ${when(d.days)}`, body: [d.amount, d.detail].filter(Boolean).join(" · "), url: `/cash/coming#${d.id}`, tag: `due-${d.id}` },
    });
  }

  // A holding's first word is only remembered; a word with no data behind it ("none") changes nothing.
  const words: [string, Word][] = [];
  for (const w of f.words) {
    if (w.word === "none") continue;
    const key = `word:${w.instrumentId}`;
    const before = f.state.get(key);
    words.push([key, w.word]);
    if (before === undefined || before === w.word || !on("fund")) continue;
    alerts.push({
      key: `${key}:${w.word}:${f.today}`,
      message: { title: `${w.name} moved to ${WORDS[w.word].label}`, body: sentence(w.reason), url: `/wealth/${w.instrumentId}`, tag: `word-${w.instrumentId}` },
    });
  }

  for (const m of on("move") ? f.moves : []) {
    const key = `move:${m.instrumentId}:${m.date}`;
    if (!unsent(key)) continue;
    alerts.push({
      key,
      message: {
        title: `${m.name} ${m.move > 0 ? "rose" : "fell"} ${pct(m.move)} on ${dayMonth(m.date)}`,
        body: `About ${(Math.abs(m.move) / m.usual).toFixed(1)}× its usual daily move over the past year`,
        url: `/wealth/${m.instrumentId}`,
        tag: `move-${m.instrumentId}`,
      },
    });
  }

  if (f.week && unsent(`week:${f.today}`)) {
    const { change, todo } = f.week;
    const top = todo[0];
    alerts.push({
      key: `week:${f.today}`,
      message: {
        title: change === null ? "This week" : `This week: net worth ${rupees(change)}`,
        body: todo.length === 0 ? "Nothing to do" : `${todo.length} ${todo.length === 1 ? "thing" : "things"} to do${top?.impactLabel ? `, largest ${top.impactLabel}` : ""}`,
        url: "/",
        tag: "week",
      },
    });
  }

  for (const n of f.needs ?? []) {
    if (!unsent(n.key)) continue;
    if (first) known.push([`sent:${n.key}`, f.today]);
    else alerts.push({ key: n.key, message: { title: n.title, body: n.why, url: n.href, tag: n.key.replaceAll(":", "-") } });
  }
  if (first) known.push([KNOWS_NEEDS, f.today]);

  return { alerts: alerts.slice(0, MAX_ALERTS), words, known };
}
