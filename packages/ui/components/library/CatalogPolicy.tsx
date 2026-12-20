"use client";

/**
 * Catalog policy verbs and their option model: tracking choices per media type
 * and the PATCH the drawer and bulk selection both send.
 */

import { ApiError, apiJson, errorText } from "../../lib/api";
import type { CatalogTracking, LibraryPolicyResponse, MediaType } from "../../lib/types";

export type TrackingOption = { readonly value: CatalogTracking; readonly label: string };

export const TRACKING_STOP: readonly TrackingOption[] = [
  { value: "never", label: "Never — hide from discovery, keep files" },
  { value: "owned", label: "Owned — keep files, stop searching" },
];

// Forward is a TV-series verb: a film or a release group has no future seasons
// and the policy route refuses `future` for them. The non-TV choice that
// pursues a missing copy is `all` — shown as Wanted — which is what the
// library backfill reads.
export const TRACKING_BY_MEDIA: Readonly<Record<MediaType, readonly TrackingOption[]>> = {
  tv: [
    ...TRACKING_STOP,
    { value: "future", label: "Forward — track new seasons after my latest" },
    { value: "all", label: "All — fill missing episodes and seasons, keep tracking" },
  ],
  movie: [
    ...TRACKING_STOP,
    { value: "all", label: "Wanted — search for a missing copy" },
  ],
  music: [
    ...TRACKING_STOP,
    { value: "all", label: "Wanted — search for a missing release" },
  ],
};

// A bulk selection may mix media types, so Forward is offered only when every
// selected title is a TV series.
export function bulkTrackingOptions(onlyTv: boolean): readonly TrackingOption[] {
  if (onlyTv) return TRACKING_BY_MEDIA.tv;
  return [
    ...TRACKING_STOP,
    { value: "all", label: "All — fill missing items and keep tracking" },
  ];
}

export function trackingHelp(media: MediaType): string {
  if (media === "tv") {
    return "Forward follows seasons after the latest one you own or want. All also fills in missing seasons and episodes.";
  }
  if (media === "music") {
    return "Wanted searches for missing releases and lets music discovery suggest new ones. Owned keeps existing files and stops searching; Never hides the title from Discovery.";
  }
  return "Wanted searches for a missing copy and sends it to your download client. Owned keeps existing files and stops searching; Never hides the title from Discovery.";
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
    return "Saving the policy isn't available on this server yet, so nothing was changed.";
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
