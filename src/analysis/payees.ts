// Everyone money went to or came from, added up by name, and what is still out with each person. Pure; amounts are paise.

/** What the database adds up before names are told apart: one payee can come as several of these. */
export interface PayeePart {
  /** The latest payment among them: how a page about this payee is asked for. */
  id: number;
  merchant: string | null;
  /** The bank text, where the name is read off it. */
  narration: string | null;
  /** The latest payment's tag, or the one they all share when loans are asked for. */
  category: string;
  last: string;
  paidMinor: number;
  cameMinor: number;
  paid: number;
  came: number;
}

export interface Payee extends Omit<PayeePart, "merchant" | "narration"> {
  name: string;
}

type Named = (part: Pick<PayeePart, "merchant" | "narration">) => string;

/** One entry per name, most paid first; those who only paid in come after, most first. */
export function byPayee(parts: readonly PayeePart[], name: Named): Payee[] {
  const all = new Map<string, Payee>();
  for (const { merchant, narration, ...part } of parts) {
    const who = name({ merchant, narration });
    const seen = all.get(who);
    if (!seen) {
      all.set(who, { name: who, ...part });
      continue;
    }
    if (part.last > seen.last || (part.last === seen.last && part.id > seen.id)) Object.assign(seen, { id: part.id, category: part.category, last: part.last });
    seen.paidMinor += part.paidMinor;
    seen.cameMinor += part.cameMinor;
    seen.paid += part.paid;
    seen.came += part.came;
  }
  return [...all.values()].sort((a, b) => b.paidMinor - a.paidMinor || b.cameMinor - a.cameMinor || a.name.localeCompare(b.name));
}

/** Money lent and borrowed with one person. */
export interface Loans {
  id: number;
  name: string;
  last: string;
  lent: number;
  borrowed: number;
  /** Paid back by them, and by you. */
  theyPaid: number;
  youPaid: number;
  /** Went out less came in: above zero, that much is still with them. */
  out: number;
}

/** `parts` split by tag, loans only. Largest difference first. */
export function loansByPerson(parts: readonly PayeePart[], name: Named): Loans[] {
  const all = new Map<string, Loans>();
  for (const p of parts) {
    const who = name(p);
    const l = all.get(who) ?? { id: p.id, name: who, last: p.last, lent: 0, borrowed: 0, theyPaid: 0, youPaid: 0, out: 0 };
    all.set(who, l);
    if (p.last > l.last) Object.assign(l, { id: p.id, last: p.last });
    const returned = p.category.trim().toLowerCase() === "return";
    l[returned ? "youPaid" : "lent"] += p.paidMinor;
    l[returned ? "theyPaid" : "borrowed"] += p.cameMinor;
    l.out += p.paidMinor - p.cameMinor;
  }
  return [...all.values()].sort((a, b) => Math.abs(b.out) - Math.abs(a.out) || b.last.localeCompare(a.last));
}
