"use client";

/**
 * Catalog policy verbs and their option model: tracking choices per media type
 * and the PATCH the drawer and bulk selection both send.
 */

import { ApiError, apiJson, errorText } from "../../lib/api";
import type { CatalogTracking, LibraryPolicyResponse, MediaType } from "../../lib/types";

export type TrackingOption = { readonly value: CatalogTracking; readonly label: string };

export const TRACKING_STOP: readonly TrackingOption[] = [
  { value: "never", label: "Never — exclude from discovery, keep the files" },
  { value: "owned", label: "Owned — keep what exists, no pursuit" },
];

// Forward is a TV-series verb: a film or a release group has no future seasons
// and the policy route refuses `future` for them. The non-TV choice that
// pursues a missing copy is `all` — shown as Wanted — which is what the
// library backfill reads.
export const TRACKING_BY_MEDIA: Readonly<Record<MediaType, readonly TrackingOption[]>> = {
  tv: [
    ...TRACKING_STOP,
    { value: "future", label: "Forward — from my latest season onward" },
    { value: "all", label: "All — backfill missing episodes and seasons, pursue forward" },
  ],
  movie: [
    ...TRACKING_STOP,
    { value: "all", label: "Wanted — add a missing copy to Wanted" },
  ],
  music: [
    ...TRACKING_STOP,
    { value: "all", label: "Wanted — add a missing release to Wanted" },
  ],
};

// A bulk selection may mix media types, so Forward is offered only when every
// selected title is a TV series.
export function bulkTrackingOptions(onlyTv: boolean): readonly TrackingOption[] {
  if (onlyTv) return TRACKING_BY_MEDIA.tv;
  return [
    ...TRACKING_STOP,
    { value: "all", label: "All — backfill missing items and pursue future ones" },
  ];
}

export function trackingHelp(media: MediaType): string {
  if (media === "tv") {
    return "Forward pursues aired seasons after the latest season you own or have wanted. All also adds missing whole seasons as season packs and missing episodes inside seasons you already have. The scheduled series-tracking job refreshes tracked TV series.";
  }
  if (media === "music") {
    return "Wanted lets the library backfill add a missing release to Wanted and lets music discovery promote new releases. Owned pursues nothing; Never hides the title from discovery. Nothing runs on a schedule for tracked music.";
  }
  return "Wanted lets the library backfill add a missing movie to Wanted, where acquisition searches for a release. Owned keeps the file and pursues nothing; Never hides the title from discovery. Nothing runs on a schedule for tracked movies.";
}

export function trackingOption(media: MediaType, value: CatalogTracking): TrackingOption | undefined {
  return TRACKING_BY_MEDIA[media].find((entry) => entry.value === value);
}

/** The short verb from an option label, for status lines and button tooltips. */
export function trackingName(media: MediaType, value: CatalogTracking): string {
  const label = trackingOption(media, value)?.label ?? value;
  const [name] = label.split(" — ");
  return name ?? value;
}

export function policyFailureText(failure: unknown): string {
  if (failure instanceof ApiError && failure.status === 404) {
    return "This server does not serve the catalog policy route yet, so nothing was saved. The change can be retried once that route is deployed.";
  }
  return errorText(failure);
}

/** A partial update: the policy route keeps every field the body omits. */
export type PolicyPatch = {
  readonly tracking?: CatalogTracking;
  readonly favourite?: boolean;
};

export function patchPolicy(
  catalogKey: string,
  body: PolicyPatch,
): Promise<LibraryPolicyResponse> {
  return apiJson<LibraryPolicyResponse>(
    `/api/library/policy/${encodeURIComponent(catalogKey)}`,
    "PATCH",
    body,
  );
}
