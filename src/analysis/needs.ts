// "Needs you": everything that is off, in one list, shared by Home and the phone. Pure: facts in, items out. Each item
// says what happened and what to do about it in plain words, and carries a key naming this one occurrence, so done,
// snoozed and sent are remembered against it and a new occurrence asks again.

import type { Kind, Limits } from "../db/prefs";
import { ACTIONS, type dueChecks } from "../db/decisions";
import type { DataHealth } from "../db/queries";
import type { TaxPosition } from "../db/tax";
import { STALE_VALUATION_DAYS, STATEMENT_STALE_DAYS, type Due } from "../dashboard/attention";
import { plainName } from "../ai/questions";
import { categoryLabel, compactInr, dayMonth, dueIn, inr, pct } from "../dashboard/format";
import { daysBetween } from "../lib/dates";
import type { Card } from "./advice";
import type { CheckedHolding } from "./checks";
import type { MoneyView } from "./money";
import type { Odd, Sip } from "./sips";
import { RULES } from "./tax";

export type Group = "investments" | "spending" | "bills" | "upkeep";

export interface Need {
  key: string;
  /** Which switch in Settings it answers to; null for what is always said. */
  kind: Kind | null;
  group: Group;
  /** Asks for something, or is only to know. */
  act: boolean;
  title: string;
  why: string;
  /** What the link does, in a word or two. */
  go: string;
  href: string;
  /** Behind a tap: what a suggestion rests on. */
  more?: [label: string, text: string][];
}

/** One day's unusual move, worked out by the nightly run. */
export interface HoldingMove {
  instrumentId: number;
  name: string;
  date: string;
  move: number;
  usual: number;
}

export interface NeedFacts {
  today: string;
  limits: Limits;
  off: readonly Kind[];
  money: MoneyView;
  /** This month's payments without a tag. */
  untagged: number;
  odd: readonly Odd[];
  dues: readonly Due[];
  holdings: readonly CheckedHolding[];
  moves: readonly HoldingMove[];
  sips: readonly Sip[];
  cards: readonly Card[];
  tax: TaxPosition | null;
  /** One person's view, or null for the family. */
  personId: string | null;
  health: DataHealth;
  /** Sources with no sign-in. */
  unconnected: readonly { source: string; label: string }[];
  lookBacks: Awaited<ReturnType<typeof dueChecks>>;
  staleBalances: readonly { label: string }[];
  sourceLabel: (source: string) => string;
}

export interface Needs {
  items: Need[];
  /** What was looked at and is fine, one line each. */
  fine: string[];
}

/** A category has to be over by at least this much (₹1,000): a small one doubles easily. */
const OVER_MIN_MINOR = 100_000;
/** Spending in a category a usual month doesn't have is named from this share of a usual month's spending. */
const NEW_CATEGORY_SHARE = 0.1;
/** This far under what was paid for it, a holding is worth knowing about. */
export const UNDER_COST = 0.15;
/** Tax lines are named once this share of the way is gone. */
const NEAR = 0.9;
const NEAR_GST = 0.8;
const NEW_TOOL_DAYS = 14;
/** Yesterday's and today's moves: an older one is history. */
const MOVE_DAYS = 3;
const NEWS_SHOWN = 3;

const key = (...parts: (string | number)[]) => parts.map((p) => String(p).replace(/[^A-Za-z0-9_-]+/g, "-")).join(":");
const quarter = (date: string) => `${date.slice(0, 4)}Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const rupees = (amount: number) => inr(Math.round(amount) * 100);
const CARD_KIND: Record<string, Kind> = { idle: "idle", harvest: "tax", regular: "fund", steer: "risk", sellback: "risk" };

function investments(f: NeedFacts): Needs {
  const items: Need[] = [];
  const fine: string[] = [];
  const at = quarter(f.today);
  for (const { fact, verdict } of f.holdings) {
    if ((fact.kind === "mf" || fact.kind === "etf") && verdict.word === "watch") {
      items.push({ key: key("trail", fact.instrumentId, at), kind: "fund", group: "investments", act: true, title: `${plainName(fact.name)} trails its index`, why: verdict.reason, go: "Compare", href: `/wealth/${fact.instrumentId}` });
    }
  }
  const big = f.holdings.filter((h) => h.fact.kind === "stock" && h.share > f.limits.share / 100);
  for (const h of big) {
    items.push({ key: key("share", h.fact.instrumentId, at), kind: "risk", group: "investments", act: true, title: `${plainName(h.fact.name)} is ${pct(h.share, false, 0)} of your investments`, why: `Your limit for one share is ${f.limits.share}%. New money elsewhere brings it down without a sale.`, go: "Open", href: `/wealth/${h.fact.instrumentId}` });
  }
  for (const h of f.holdings) {
    const cost = h.fact.cost ?? 0;
    const under = cost > 0 ? 1 - h.fact.value / cost : 0;
    if (under >= UNDER_COST) items.push({ key: key("under", h.fact.instrumentId, at), kind: "risk", group: "investments", act: false, title: `${plainName(h.fact.name)} is ${pct(under, false, 0)} under what you paid`, why: "Worth a look at whether the reason you bought it still holds.", go: "Open", href: `/wealth/${h.fact.instrumentId}` });
  }
  const held = new Set(f.holdings.map((h) => h.fact.instrumentId));
  const moved = f.moves.filter((m) => held.has(m.instrumentId) && daysBetween(m.date, f.today) <= MOVE_DAYS);
  for (const m of moved) {
    items.push({ key: key("move", m.instrumentId, m.date), kind: "move", group: "investments", act: false, title: `${plainName(m.name)} ${m.move > 0 ? "rose" : "fell"} ${pct(Math.abs(m.move))} on ${dayMonth(m.date)}`, why: `About ${(Math.abs(m.move) / m.usual).toFixed(1)} times its usual day.`, go: "Open", href: `/wealth/${m.instrumentId}` });
  }
  const stories = f.holdings.filter((h) => h.story !== null).slice(0, NEWS_SHOWN);
  for (const h of stories) {
    const s = h.story as NonNullable<typeof h.story>;
    items.push({ key: key("news", h.fact.instrumentId, s.publishedAt.slice(0, 10)), kind: "news", group: "investments", act: false, title: `News on ${plainName(h.fact.name)}`, why: `${s.title} · ${dayMonth(s.publishedAt)}`, go: "Read", href: `/wealth/${h.fact.instrumentId}#news` });
  }
  if (f.holdings.length > 0) {
    const has = (kind: string) => items.some((i) => i.key.startsWith(`${kind}:`));
    const funds = f.holdings.filter((h) => h.fact.kind === "mf" || h.fact.kind === "etf");
    if (funds.length > 0 && !has("trail")) fine.push("No fund trails its index");
    if (funds.length > 0 && funds.every((h) => h.fact.fund?.plan !== "regular")) fine.push("No fund pays a distributor's fee");
    if (!has("share")) fine.push(`No single share is over ${f.limits.share}% of investments`);
    if (!has("under")) fine.push(`Nothing is ${Math.round(UNDER_COST * 100)}% or more under what you paid`);
    if (!has("move")) fine.push("Nothing you hold made an unusual move");
    if (!has("news")) fine.push("No news changes the case for anything you hold");
  }
  return { items, fine };
}

function spending(f: NeedFacts): Needs {
  const items: Need[] = [];
  const fine: string[] = [];
  const month = f.today.slice(0, 7);
  const line = 1 + f.limits.over / 100;
  const usualAll = f.money.usual?.spent ?? 0;
  if (f.money.usual) {
    const over = f.money.categories
      .filter((c) => c.category !== "uncategorised" && (c.usual > 0 ? c.now > c.usual * line && c.now - c.usual >= OVER_MIN_MINOR : c.now >= Math.max(OVER_MIN_MINOR, usualAll * NEW_CATEGORY_SHARE)))
      .sort((a, b) => b.now - b.usual - (a.now - a.usual));
    for (const c of over) {
      items.push({
        key: key("over", c.category, month),
        kind: "spend",
        group: "spending",
        act: true,
        title: c.usual > 0 ? `${categoryLabel(c.category)} is ${pct(c.now / c.usual - 1, false, 0)} over usual` : `${categoryLabel(c.category)} isn't in a usual month`,
        why: c.usual > 0 ? `${inr(c.now)} so far, ${inr(c.usual)} in a usual month` : `${inr(c.now)} so far this month`,
        go: "See",
        href: `/cash?category=${encodeURIComponent(c.category)}#payments`,
      });
    }
    if (over.length === 0) fine.push("No category runs over a usual month");
  }
  const odd = { twice: (o: Odd) => `${inr(o.minor)} went to ${o.payee} twice`, new: (o: Odd) => `${inr(o.minor)} went to someone new`, charge: (o: Odd) => `The bank charged ${inr(o.minor)}` };
  for (const o of f.odd) {
    items.push({
      key: key("odd", o.id),
      kind: "odd",
      group: "spending",
      act: o.why !== "new",
      title: odd[o.why](o),
      why: o.why === "twice" ? `Around ${dayMonth(o.date)}. Right if you meant it; else ask for one back.` : o.why === "new" ? `${o.payee}, ${dayMonth(o.date)}. Nothing was ever paid to them before.` : `${dayMonth(o.date)}. Banks often take a charge back when asked.`,
      go: "See",
      href: `/cash?month=${o.date.slice(0, 7)}#p-${o.id}`,
    });
  }
  if (!f.odd.some((o) => o.why === "twice")) fine.push("No payment was made twice");
  if (!f.odd.some((o) => o.why === "charge")) fine.push("No unusual bank charge");
  if (f.untagged > 0) items.push({ key: key("untagged", month, f.untagged), kind: "spend", group: "spending", act: false, title: `${plural(f.untagged, "payment")} without a tag`, why: f.untagged > 10 ? "A few minutes to sort" : "About a minute to sort", go: "Tag", href: "/cash?category=uncategorised#payments" });
  else if (f.money.now.spent > 0) fine.push("Every payment this month has a tag");
  return { items, fine };
}

function bills(f: NeedFacts): Needs {
  const items: Need[] = [];
  const fine: string[] = [];
  const near = f.dues.filter((d) => d.days <= f.limits.days);
  for (const d of near) {
    const tax = d.kind === "tax";
    items.push({ key: key("due", d.id, d.date), kind: tax ? "tax" : "bill", group: "bills", act: d.days <= 7 || d.kind !== "deposit", title: d.title, why: [d.detail, `${dayMonth(d.date)}, ${dueIn(d.days)}`, d.amount].filter(Boolean).join(" · "), go: "View", href: `/cash/coming#${d.id}` });
  }
  if (!near.some((d) => d.days < 0)) fine.push("No bill is overdue");
  if (near.length === 0) fine.push(`Nothing falls due in the next ${plural(f.limits.days, "day")}`);

  const year = f.tax?.year.label ?? "";
  let quiet = true;
  for (const p of (f.tax?.people ?? []).filter((x) => (f.personId === null || x.id === f.personId) && !x.minor)) {
    const name = f.personId === null ? `${p.name}: ` : "";
    const income = p.income.normal + p.income.stcgEquity + p.income.ltcgEquity + p.income.ltcgOther + p.income.vda;
    const top = RULES.newRebate.incomeUpTo;
    if (p.regime === "new" && income >= top * NEAR) {
      quiet = false;
      items.push({ key: key("rebate", p.id, year, income > top ? "over" : "near"), kind: "tax", group: "bills", act: income > top, title: income > top ? `${name}income is past ${compactInr(top * 100)}, where tax starts` : `${name}${rupees(top - income)} more income before tax starts`, why: `This year's estimate is ${rupees(income)}; up to ${compactInr(top * 100)} there is no tax on it.`, go: "Open Tax", href: "/tax" });
    }
    const gst = RULES.gstReceipts;
    if (p.basis === "presumptive_professional" && p.receiptsYtd >= gst * NEAR_GST) {
      quiet = false;
      items.push({ key: key("gst", p.id, year, p.receiptsYtd > gst ? "over" : "near"), kind: "tax", group: "bills", act: p.receiptsYtd > gst, title: `${name}work income is ${p.receiptsYtd > gst ? "past" : "close to"} ${compactInr(gst * 100)}, the GST line`, why: `${rupees(p.receiptsYtd)} since April. Past the line a GST registration is needed, even for clients abroad. Ask a CA.`, go: "Open Tax", href: "/tax" });
    }
  }
  for (const p of (f.tax?.people ?? []).filter((x) => f.personId === null || x.id === f.personId)) {
    const unsaid = p.payers.filter((x) => x.work === null).length;
    if (unsaid === 0) continue;
    quiet = false;
    items.push({ key: key("payers", p.id, year, unsaid), kind: "tax", group: "bills", act: true, title: f.personId === null ? `Say who pays ${p.name} for work` : "Say who pays you for work", why: `${plural(unsaid, "payer")} since April ${unsaid === 1 ? "isn't" : "aren't"} counted as income until you do, so this year's tax may read too low.`, go: "Choose", href: f.personId === null ? `/tax?person=${encodeURIComponent(p.id)}#payers` : "/tax#payers" });
  }
  if (quiet && f.tax) fine.push("No tax line is close");
  return { items, fine };
}

function upkeep(f: NeedFacts): Needs {
  const items: Need[] = [];
  const fine: string[] = [];
  const add = (k: string, act: boolean, title: string, why: string, go: string, href: string, kind: Kind | null = "conn") => items.push({ key: k, kind, group: "upkeep", act, title, why, go, href });
  const h = f.health;
  for (const s of f.unconnected) add(key("off", s.source), true, `${s.label} isn't connected`, "Its figures stay as they are until you sign in again.", "Connect", "/settings#connections");
  const age = h.latestValuation ? daysBetween(h.latestValuation, f.today) : null;
  if (age !== null && age > STALE_VALUATION_DAYS) add(key("old", h.latestValuation as string), true, `Figures are ${age} days old`, `Last worked out on ${dayMonth(h.latestValuation as string)}. The nightly run may have stopped.`, "Check", "/settings#data");
  const off = new Set(f.unconnected.map((u) => u.source));
  const wrong = h.sources.filter((s) => (s.status === "failing" || s.status === "partial") && !off.has(s.source));
  for (const s of wrong) {
    add(key("src", s.source, s.runDate), s.status === "failing", `${f.sourceLabel(s.source)} ${s.status === "failing" ? "could not be read" : "was read in part"}`, s.detail ?? `Last try ${dayMonth(s.runDate)}. It is tried again tonight.`, "Check", `/settings/data#src-${s.source}`);
  }
  if (wrong.length === 0 && off.size === 0 && h.sources.length > 0) fine.push("Every source was read last night");
  for (const a of h.statementAccounts) {
    const days = a.lastTxnDate === null ? null : daysBetween(a.lastTxnDate, f.today);
    if (days !== null && days <= STATEMENT_STALE_DAYS) continue;
    add(key("stmt", a.accountId, a.lastTxnDate ?? "none"), true, `${a.label} needs a new statement`, a.lastTxnDate ? `Its last row is from ${dayMonth(a.lastTxnDate)}.` : "None has been added yet.", "Add", "/settings/data#statements");
  }
  for (const s of f.sips.filter((x) => x.late > 0)) {
    add(key("sip", s.instrumentId, s.next), true, `${plainName(s.name)}: this ${s.every}'s buy isn't here`, `It usually shows about ${dayMonth(s.next)}. Check that the money went and the units came.`, "Check", "/wealth/sips", "sip");
  }
  if (f.sips.length > 0 && f.sips.every((s) => s.late === 0)) fine.push("Every regular buy has shown up");
  for (const t of h.newTools) {
    if (daysBetween(t.since, f.today) <= NEW_TOOL_DAYS) add(key("tool", t.source, t.name), false, `${f.sourceLabel(t.source)} can do something new`, `${t.name.replaceAll("_", " ")}, since ${dayMonth(t.since)}.`, "See", "/settings#connections");
  }
  if (h.openReviewItems.length > 0) add(key("review", h.openReviewItems[0]?.id ?? 0), false, `${plural(h.openReviewItems.length, "row")} to review`, "Transfers or rows that could not be placed.", "Review", "/settings/data#review");
  if (h.stalePrices.length > 0) add(key("price", h.stalePrices.length, f.today.slice(0, 7)), false, plural(h.stalePrices.length, "old price"), h.stalePrices.slice(0, 3).map((p) => p.symbol).join(", "), "See", "/settings/data#prices");
  else if (h.latestValuation) fine.push("Every price is recent");
  for (const d of f.lookBacks) add(key("look", d.id, d.months), false, `Look back: ${plainName(d.name)}`, `You decided "${ACTIONS[d.action].toLowerCase()}" ${d.months} months ago. Was it right?`, "Answer", `/wealth/decisions#d-${d.id}`, null);
  if (f.staleBalances.length > 0) add(key("typed", f.staleBalances.length, quarter(f.today)), false, `${plural(f.staleBalances.length, "balance")} to check`, f.staleBalances.slice(0, 3).map((b) => b.label).join(", "), "Check", "/wealth/assets", null);
  return { items, fine };
}

/** Counterfoil's suggestions, each with what it rests on. */
function suggestions(f: NeedFacts): Need[] {
  return f.cards.map((c): Need => {
    const what = c.id.split(":")[0] as string;
    return {
      key: c.id,
      kind: CARD_KIND[what] ?? null,
      group: what === "harvest" ? "bills" : "investments",
      act: true,
      title: c.title,
      why: c.because,
      go: "Why and how",
      href: c.href ?? "/",
      more: [["Rule", c.rule], ["Cost", c.cost], ["Changes if", c.changes], ["Evidence", c.evidence], ["Data", c.data]],
    };
  });
}

/** Every item, those that ask for something first, then the order each group gives them; and what is fine. */
export function needsFrom(f: NeedFacts): Needs {
  const parts = [{ items: suggestions(f), fine: [] }, investments(f), spending(f), bills(f), upkeep(f)];
  const on = (n: Need) => n.kind === null || !f.off.includes(n.kind);
  return {
    items: parts.flatMap((p) => p.items).filter(on).sort((a, b) => Number(b.act) - Number(a.act)),
    fine: parts.flatMap((p) => p.fine),
  };
}

/** One thing for the phone. */
export interface PhoneNeed {
  key: string;
  title: string;
  why: string;
  href: string;
}

/** What buzzes: new things worth knowing away from Home. Bills, moves and changed verdicts have their own messages; chores wait on Home. */
const PHONE = /^(over|odd|rebate|gst|share|under|news|sip|idle|harvest|regular|steer|sellback):/;

export function forPhone(needs: Needs & { holdings: readonly CheckedHolding[] }, today: string, off: readonly Kind[], hidden: ReadonlySet<string>): PhoneNeed[] {
  const strong = off.includes("strong")
    ? []
    : needs.holdings.filter((h) => h.checks.strong).map((h) => ({ key: key("strong", h.fact.instrumentId, quarter(today)), title: `${plainName(h.fact.name)} passes every check`, why: `${h.checks.why}. A reason to look, not a forecast.`, href: `/wealth/${h.fact.instrumentId}` }));
  return [...needs.items.filter((n) => PHONE.test(n.key)).map(({ key, title, why, href }) => ({ key, title, why, href })), ...strong].filter((n) => !hidden.has(n.key));
}
