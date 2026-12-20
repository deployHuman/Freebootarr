/**
 * Dashboard-side mirror of the Discover card state vocabulary.
 *
 * The wire keeps the names core writes; comparing through this map keeps the
 * Discover screens from spelling a strict state inline.
 */

import type { DiscoverCardView } from "./types";

export type DiscoverCardState = DiscoverCardView["state"];

export const DISCOVER_CARD_STATE = {
  new: "new",
  owned: "owned",
  wanted: "wanted",
  dismissed: "dismissed",
} as const satisfies Record<DiscoverCardState, DiscoverCardState>;
