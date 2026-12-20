import type { StepOutcome } from "./steps";

/** The daily run is a chain of instances, one per part, so each part gets its own outside-call budget. */
export const COLLECTOR_PARTS = ["indmoney", "prices", "history", "markets", "research", "ai", "alerts"] as const;
export type CollectorPart = (typeof COLLECTOR_PARTS)[number];

export interface CollectorParams {
  /** IST calendar date the run values holdings for, YYYY-MM-DD. */
  asOf: string;
  /** The part this instance runs; the cron and a manual trigger start at the first. */
  part?: CollectorPart;
  /** Carried down the chain so the last part records one source_runs row per source for the whole run. */
  startedAt?: string;
  outcomes?: StepOutcome[];
  /** A manual run of this part alone: it records its own source runs and starts no other part. */
  single?: boolean;
}
