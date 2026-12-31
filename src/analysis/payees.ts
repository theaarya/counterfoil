// Everyone money went to or came from, added up by name. Pure; amounts are paise.

/** What the database adds up before names are told apart: one payee can come as several of these. */
export interface PayeePart {
  /** The latest payment among them: how a page about this payee is asked for. */
  id: number;
  merchant: string | null;
  /** The bank text, where the name is read off it. */
  narration: string | null;
  /** The latest payment's tag. */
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
