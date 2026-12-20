import type { AccountView, AssetsView } from "../db/queries";
import { bankPlatform } from "../lib/banks";
import { depositValueMinor, type DepositTerms } from "../valuation/deposits";

// Insurance in rupees: what covers whom, what it costs a year, and which bank money is past the deposit insurance.

type Policy = AssetsView["policies"][number];

const PREMIUMS_A_YEAR: Record<string, number> = { monthly: 12, quarterly: 4, half_yearly: 2, yearly: 1, single: 0 };

/** A policy's premiums over a year; one with no frequency given counts as yearly. */
export const premiumPerYearMinor = (p: Pick<Policy, "premiumMinor" | "premiumFrequency">) => (p.premiumMinor ?? 0) * (PREMIUMS_A_YEAR[p.premiumFrequency ?? "yearly"] ?? 1);

export interface Cover {
  policies: number;
  /** Sum of the covers given; 0 when none of the policies says. */
  coverMinor: number;
}
export interface PersonCover {
  id: string;
  name: string;
  health: Cover;
  life: Cover;
}

export interface InsuranceView {
  people: PersonCover[];
  premiumsMinor: number;
  /** A policy covers more than one person, so its cover shows in full beside each. */
  shared: boolean;
}

const insuredBy = (p: Policy) => (p.insured ?? "").split(",").filter(Boolean);

export function insuranceView(policies: readonly Policy[], people: readonly { id: string; displayName: string }[]): InsuranceView {
  const cover = (personId: string, kinds: readonly string[]): Cover => {
    const theirs = policies.filter((p) => kinds.includes(p.kind) && insuredBy(p).includes(personId));
    return { policies: theirs.length, coverMinor: theirs.reduce((s, p) => s + (p.coverMinor ?? 0), 0) };
  };
  return {
    people: people.map((p) => ({ id: p.id, name: p.displayName, health: cover(p.id, ["health"]), life: cover(p.id, ["life", "term"]) })),
    premiumsMinor: policies.reduce((s, p) => s + premiumPerYearMinor(p), 0),
    shared: policies.some((p) => p.kind === "health" && insuredBy(p).length > 1),
  };
}

/** Deposit insurance per depositor per bank, interest included (DICGC, ₹5 lakh since 4 February 2020). */
export const DICGC_LIMIT_MINOR = 5_00_000_00;
/** Backed by the government itself, so the limit doesn't apply. */
const GOVERNMENT = /post office|india post|treasury/i;

/** Each person's money at one bank (accounts and deposits) past the insured limit, largest first. */
export function overInsuredLimit(accounts: readonly AccountView[], deposits: AssetsView["deposits"], asOf: string, personId: string | null): { personId: string; bank: string; minor: number }[] {
  const totals = new Map<string, { personId: string; bank: string; minor: number }>();
  const add = (owner: string, name: string, minor: number) => {
    const bank = bankPlatform(name);
    if (minor <= 0 || GOVERNMENT.test(name) || (personId !== null && owner !== personId)) return;
    const key = `${owner}:${bank.toLowerCase()}`;
    const row = totals.get(key) ?? { personId: owner, bank, minor: 0 };
    totals.set(key, { ...row, minor: row.minor + minor });
  };
  for (const a of accounts) if (a.kind === "bank" && a.currency === "INR") for (const o of a.owners) add(o.personId, a.platform, (a.balanceInrPaise ?? 0) * o.share);
  for (const d of deposits) if (d.status === "active" && (d.maturityDate > asOf || d.autoRenews)) add(d.personId, d.institution, depositValueMinor(d as DepositTerms, asOf));
  return [...totals.values()].filter((t) => t.minor > DICGC_LIMIT_MINOR).sort((a, b) => b.minor - a.minor);
}
