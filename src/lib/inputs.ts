import { z } from "zod";
import { istDate } from "./dates";

// Checks shared by everything typed in, and what to say when one fails.

/** A problem to show on the form as it is. */
export class FormError extends Error {}

/** YYYY-MM-DD that is a day on the calendar: 31 February and month 13 are not. */
export function isCalendarDate(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

export const calendarDate = z.string().refine(isCalendarDate, "is not a date (YYYY-MM-DD)");
/** Something that has happened: a trade, a purchase, a balance read off a statement. */
export const pastDate = calendarDate.refine((d) => d <= istDate(new Date()), "can't be after today");

const FIELDS: Record<string, string> = {
  personId: "Person", asOf: "The as-of date", ratePct: "The rate", principal: "The amount", monthlyInstallment: "The monthly instalment", monthly: "The monthly amount", balance: "The amount", cover: "The cover",
  startDate: "The start date", maturityDate: "The maturity date", dueDate: "The due date", renewalDate: "The renewal date", acquiredOn: "The purchase date", insured: "Who is insured", counterparty: "The other person",
  institution: "The bank", accountId: "The account", changeMind: "What would change your mind", csv: "The pasted text", goldValue: "The gold value", expectedAmount: "The amount", weightG: "The weight", label: "The name",
};

/** One problem, in a sentence a person can act on. */
function inWords(issue: z.core.$ZodIssue): string {
  const key = String(issue.path[0] ?? "");
  if (key === "") return issue.message;
  const field = FIELDS[key] ?? `The ${key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)}`;
  if (issue.code === "too_big") return issue.origin === "string" ? `${field} is too long (at most ${issue.maximum} characters)` : `${field} is too large`;
  if (issue.code === "too_small") return issue.origin === "number" ? `${field} is too small` : `${field} is missing`;
  if (issue.code === "invalid_type" || issue.code === "invalid_value") return `${field} is missing`;
  return `${field} ${issue.message}`;
}

export const formError = (error: unknown): string =>
  error instanceof z.ZodError ? [...new Set(error.issues.map(inWords))].join(". ") : error instanceof FormError ? error.message : "Could not save";
