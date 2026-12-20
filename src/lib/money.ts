const AMOUNT_PATTERN = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

/**
 * "1,23,456.78" | "1,234.50Cr" | "12.00 Dr" | "-5" → signed minor units (paise), exactly (no float maths).
 * A "Dr" suffix on a balance means overdrawn, so it turns the value negative.
 */
export function parseAmountToMinor(text: string): number {
  const cleaned = text.replace(/[,\s₹]/g, "");
  const drCr = /(Cr|Dr)$/i.exec(cleaned);
  const body = drCr ? cleaned.slice(0, -2) : cleaned;
  const match = AMOUNT_PATTERN.exec(body);
  if (!match) throw new Error(`Not an amount: "${text.length > 20 ? `${text.slice(0, 20)}…` : text}"`);
  const [, minus, whole = "0", fraction = ""] = match;
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  const negative = Boolean(minus) !== (drCr?.[1]?.toLowerCase() === "dr");
  return negative ? -minor : minor;
}

export function majorToMinor(major: number): number {
  return Math.round(major * 100);
}

const INR_FORMAT = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** Paise to rupees; a missing amount counts as zero. */
export const minorToMajor = (minor: number | null | undefined) => (minor ?? 0) / 100;

export function formatInrPaise(paise: number): string {
  return INR_FORMAT.format(paise / 100);
}
