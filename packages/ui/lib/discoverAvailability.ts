import type { DiscoverAvailabilityOutcome } from "./types";

/**
 * The manual availability check's answers. Mirrors the core constant; the UI
 * keeps its own copy because it has no core dependency.
 */
export const DISCOVER_AVAILABILITY_OUTCOME = {
  "not-released": "not-released",
  available: "available",
  "below-quality": "below-quality",
  none: "none",
} as const satisfies Record<DiscoverAvailabilityOutcome, DiscoverAvailabilityOutcome>;
