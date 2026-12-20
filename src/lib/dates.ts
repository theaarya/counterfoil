const IST_OFFSET_MINUTES = 330;

function assertCalendarDate(year: number, month: number, day: number, input: string): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Not a calendar date: "${input}"`);
  }
  return date.toISOString().slice(0, 10);
}

/** "06/12/2026" or "06-12-2026" (day first) → "2026-12-06". */
export function parseDayFirstDate(text: string): string {
  const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text.trim());
  if (!match) throw new Error(`Not a DD/MM/YYYY date: "${text}"`);
  return assertCalendarDate(Number(match[3]), Number(match[2]), Number(match[1]), text);
}

export function isDayFirstDate(text: string): boolean {
  return /^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(text.trim());
}

/** IST wall-clock "2026-04-10T09:15:32" → UTC ISO "2026-04-10T03:45:32.000Z". */
export function istLocalToUtcIso(local: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})$/.exec(local.trim());
  if (!match) throw new Error(`Not an IST timestamp: "${local}"`);
  const [, y, mo, d, h, mi, s] = match.map(Number) as [number, number, number, number, number, number, number];
  return new Date(Date.UTC(y, mo - 1, d, h, mi - IST_OFFSET_MINUTES, s)).toISOString();
}

/** IST calendar day of an instant (India has no DST). */
export function istDate(instant: Date): string {
  return new Date(instant.getTime() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** Midnight UTC of a date, read by position: a page does this thousands of times, and parsing the text costs far more. */
const utcOf = (isoDate: string) => Date.UTC(Number(isoDate.slice(0, 4)), Number(isoDate.slice(5, 7)) - 1, Number(isoDate.slice(8, 10)));
const two = (n: number) => (n < 10 ? `0${n}` : `${n}`);

export function addDays(isoDate: string, days: number): string {
  return new Date(utcOf(isoDate) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Now as an ISO timestamp, for created_at and finished_at columns. */
export const nowIso = () => new Date().toISOString();

export const DAYS_PER_YEAR = 365;

export function daysBetween(fromIsoDate: string, toIsoDate: string): number {
  return Math.round((utcOf(toIsoDate) - utcOf(fromIsoDate)) / 86_400_000);
}

/** Same day-of-month `months` later, clamped to the month's last day (Jan 31 + 1 → Feb 28/29). */
export function addMonths(isoDate: string, months: number): string {
  const count = Number(isoDate.slice(0, 4)) * 12 + Number(isoDate.slice(5, 7)) - 1 + months;
  const year = Math.floor(count / 12);
  const month = (count % 12) + 1;
  const lastDay = month === 2 ? ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28) : month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
  return `${String(year).padStart(4, "0")}-${two(month)}-${two(Math.min(Number(isoDate.slice(8, 10)), lastDay))}`;
}

/** Whole calendar months from one date to a later one (Jan 31 → Feb 28 is 1; Jan 15 → Feb 14 is 0). */
export function wholeMonthsBetween(fromIsoDate: string, toIsoDate: string): number {
  const [y1 = 0, m1 = 0] = fromIsoDate.split("-").map(Number);
  const [y2 = 0, m2 = 0] = toIsoDate.split("-").map(Number);
  const months = (y2 - y1) * 12 + (m2 - m1);
  return addMonths(fromIsoDate, months) <= toIsoDate ? months : months - 1;
}
