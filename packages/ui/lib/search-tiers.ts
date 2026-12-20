import type { SearchSkipReason, SearchTierStatus } from "./types";

/**
 * The words and badge tones for the tiered-search wire contract, in one place
 * so no screen has to invent a label or compare status strings by hand.
 */

export type TierTone = "ready" | "deferred" | "rejected" | "neutral";

export const TIER_STATUS_LABELS = {
  answered: "answered",
  empty: "found nothing",
  "not-reached": "not reached",
  deadline: "deadline reached",
} as const satisfies Readonly<Record<SearchTierStatus, string>>;

export const TIER_STATUS_TONES = {
  answered: "ready",
  empty: "neutral",
  "not-reached": "deferred",
  deadline: "rejected",
} as const satisfies Readonly<Record<SearchTierStatus, TierTone>>;

export const SKIP_REASON_LABELS = {
  "not-in-tiers": "not in any tier",
  "later-tier-not-reached": "earlier tier answered",
  "deadline-exceeded": "search deadline reached",
} as const satisfies Readonly<Record<SearchSkipReason, string>>;
