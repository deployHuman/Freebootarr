/**
 * Closed action vocabularies for the series-tracking summary: one action per
 * wanted item (created, already present or refused) and one per tracked policy.
 */

export type SeriesTrackingItemAction = "created" | "exists" | "refused";

export const SERIES_TRACKING_ITEM_ACTION = {
  created: "created",
  exists: "exists",
  refused: "refused",
} as const satisfies Readonly<Record<SeriesTrackingItemAction, SeriesTrackingItemAction>>;

export type SeriesTrackingPolicyAction = "synced" | "up-to-date" | "skipped" | "error";

export const SERIES_TRACKING_POLICY_ACTION = {
  synced: "synced",
  "up-to-date": "up-to-date",
  skipped: "skipped",
  error: "error",
} as const satisfies Readonly<Record<SeriesTrackingPolicyAction, SeriesTrackingPolicyAction>>;
