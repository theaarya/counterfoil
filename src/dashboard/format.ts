import { formatInrPaise } from "../lib/money";

// Display formatting for the Ledger UI: full Indian figures in rows, compact ones on chart ticks and
// summaries, a real minus sign (U+2212) and an explicit + on changes.

export const MINUS = "−";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const PAISE_PER_CRORE = 1e9;
const PAISE_PER_LAKH = 1e7;
const RUPEES_PER_LAKH = PAISE_PER_LAKH / 100;

const parts = (iso: string) => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) - 1, d: Number(iso.slice(8, 10)) });

/** ₹1,23,45,600 and −₹12,300. */
// `+ 0` turns −0 into 0, so an empty sum never prints "-₹0".
export const inr = (paise: number) => (paise < 0 ? `${MINUS}${formatInrPaise(-paise)}` : formatInrPaise(paise + 0));
/** +₹1,20,000 and −₹12,300; zero has no sign (₹0, never +₹0), as Signed in advice.tsx shows it. */
export const signedInr = (paise: number) => (Math.round(paise) === 0 ? inr(0) : paise < 0 ? inr(paise) : `+${formatInrPaise(paise)}`);
/** The colour of a change: gain, loss, or muted for nothing. */
export const changeTone = (paise: number) => (Math.round(paise) === 0 ? "muted" : paise < 0 ? "loss" : "gain");
/** The label of the person who reads the app as themselves. */
export const SELF_LABEL = "Me";
/** Me: the person the family's labels call so; null in a family without one. */
export const meIn = (people: readonly { id: string; displayName: string }[]): string | null => people.find((p) => p.displayName === SELF_LABEL)?.id ?? null;
/** "Parent 1's", and "My" for Me (never "Me's"). */
export const whose = (name: string) => (name === SELF_LABEL ? "My" : `${name}'s`);
/** ₹1.23 Cr, ₹1.2 L, ₹12,300. */
export function compactInr(paise: number): string {
  const abs = Math.abs(paise);
  const sign = paise < 0 ? MINUS : "";
  // A no-break space keeps "₹1.2 L" on one line. Whole hundredths of a crore (tenths of a lakh) are rounded first:
  // 1.15 has no exact binary form, so toFixed alone turned ₹1,15,000 into ₹1.1 L.
  if (abs >= PAISE_PER_CRORE) return `${sign}₹${(Math.round(abs / (PAISE_PER_CRORE / 100)) / 100).toFixed(2)}\u00a0Cr`;
  if (abs >= PAISE_PER_LAKH) return `${sign}₹${(Math.round(abs / (PAISE_PER_LAKH / 10)) / 10).toFixed(1).replace(/\.0$/, "")}\u00a0L`;
  return inr(paise);
}
/** 0.183 → 18.3%; signed adds + to gains. The sign follows the rounded figure, so a tiny loss reads 0.0%, never −0.0%. */
export function pct(ratio: number, signed = false, digits = 1): string {
  const shown = Number((ratio * 100).toFixed(digits));
  return `${shown < 0 ? MINUS : signed && shown > 0 ? "+" : ""}${Math.abs(shown).toFixed(digits)}%`;
}
export const share = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "");

/** 2026-12-07 → 7 Dec 2026. */
export const longDate = (iso: string) => {
  const { y, m, d } = parts(iso);
  return `${d} ${MONTHS[m]} ${y}`;
};
/** 2026-12-07 → 7 Dec. */
export const dayMonth = (iso: string) => {
  const { m, d } = parts(iso);
  return `${d} ${MONTHS[m]}`;
};
/** 2026-12 or 2026-12-07 → Dec; long → December. */
export const monthName = (iso: string, long = false) => (long ? MONTHS_LONG : MONTHS)[parts(`${iso.slice(0, 7)}-01`).m]!;
/** 2026-12 → December 2026. */
export const monthYear = (iso: string) => `${monthName(iso, true)} ${iso.slice(0, 4)}`;
/** 2026-12 → Dec 2026. */
export const shortMonthYear = (iso: string) => `${monthName(iso)} ${iso.slice(0, 4)}`;

/** "in 13 days", "today", "3 days overdue". */
export function dueIn(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} overdue`;
  return `in ${days} days`;
}

/** groceries / food_dining → Groceries / Food dining. */
export const categoryLabel = (category: string) => {
  const text = category.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** An amount in its own currency: ₹ figures as above, others as $1,234.50. */
export const money = (minor: number, currency: string) =>
  currency === "INR" ? inr(minor) : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100).replace("-", MINUS);
/** A price per unit in its own currency (major units, up to 4 decimals for NAVs). */
export const unitPrice = (price: number, currency: string) =>
  new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(price);
/** A price for a list, where a long figure is noise: a lakh or more in rupees is shortened (₹75 L), the rest to 2 places. */
export const shortUnitPrice = (price: number, currency: string) =>
  currency === "INR" && price >= RUPEES_PER_LAKH
    ? compactInr(Math.round(price * 100))
    : new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(price);
/** Units held or traded: whole numbers plain, fractions to 4 places. */
export const units = (quantity: number) => (Number.isInteger(quantity) ? String(quantity) : quantity.toFixed(4).replace(/0+$/, ""));

const SMALL_WORDS = new Set(["of", "and", "the", "for", "to", "in", "on", "at", "by", "a"]);
/** "sample person" and "STATE BANK OF INDIA" → "Sample Person", "State Bank of India"; mixed case is kept as written. */
export function tidyName(name: string): string {
  const text = name.replace(/\s+/g, " ").trim();
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) return text;
  return text
    .toLowerCase()
    .split(" ")
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

// Bank codes and filler around the payee in a narration.
const NARRATION_CODES = new Set(["UPI", "DR", "CR", "NEFT", "IMPS", "RTGS", "ACH", "NACH", "POS", "ECOM", "BY", "TO", "TRANSFER", "TRF", "TFR", "WDL", "DEP", "INB", "UTR", "NO", "REF", "PAY", "PAYMENT"]);
/** A word that is a reference, handle or account rather than a name: has digits or an @. */
const isReference = (word: string) => /\d|@/.test(word);

/**
 * Who a bank row paid or came from, read off its narration when the source gives no payee: "UPI/DR/123/SAMPLE
 * GROCER/PAY" → "Sample Grocer", "NEFT CR PENSION SAMPLE" → "Pension Sample". null when nothing name-like is left.
 */
export function payeeFromNarration(narration: string | null): string | null {
  const parts = (narration ?? "").split("/").map((p) => p.trim()).filter(Boolean);
  const upi = parts.findIndex((p) => /(^|[\s-])UPI$/i.test(p));
  if (upi >= 0) {
    const name = parts.slice(upi + 1).find((p) => /[a-z]{2}/i.test(p) && !isReference(p) && !NARRATION_CODES.has(p.toUpperCase()));
    return name ? tidyName(name) : null;
  }
  const words = parts
    .join(" ")
    .split(/[\s*:\-]+/)
    .filter((w) => /[a-z]{2}/i.test(w) && !isReference(w) && !NARRATION_CODES.has(w.toUpperCase()));
  return words.length > 0 ? tidyName(words.slice(0, 4).join(" ")) : null;
}

/** "Today", "Yesterday", "Sat 6 Dec", or "Sat 6 Dec 2025" outside this year. */
export function dayLabel(iso: string, today: string): string {
  if (iso === today) return "Today";
  const { y, m, d } = parts(iso);
  const yesterday = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) - 1)).toISOString().slice(0, 10);
  if (iso === yesterday) return "Yesterday";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(Date.UTC(y, m, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS[m]}${iso.slice(0, 4) === today.slice(0, 4) ? "" : ` ${y}`}`;
}
