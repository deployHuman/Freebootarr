import {
  mediaEnabled,
  TMDB_PROVIDER_ID,
  TmdbProvider,
  type DiscoverProviderStatus,
  type OmdbRatings,
  type ScreenDiscoverMedia,
  type WantedStore,
} from "@freebootarr/core";
import {
  defaultAcquisitionDeps,
  type AcquisitionDeps,
} from "../acquisition.js";
import { HttpError } from "../http.js";
import type { MetadataDeps } from "../metadata.js";

export interface DiscoverDeps {
  /** The current TMDB provider, or null when no key/credential is configured. */
  readonly tmdb: () => TmdbProvider | null;
  /** Why TMDB is unavailable, phrased for the operator; never a credential. */
  readonly unavailableReason: () => string | null;
  readonly ratings?: () => Pick<OmdbRatings, "lookup"> | null;
  /** Lazy so creating the app does not open the wanted store before a route needs it. */
  readonly store: () => Pick<WantedStore, "list" | "addMany" | "get">;
  /** Test seam: an ISO timestamp clock. */
  readonly now?: () => string;
  /**
   * Acquisition composition for availability checks and forced fetches.
   * A getter when the app builds Discover before acquisition; the default is
   * the process wiring.
   */
  readonly acquisition?: AcquisitionDeps | (() => AcquisitionDeps);
}

export function acquisitionFor(deps: DiscoverDeps): AcquisitionDeps {
  const value = deps.acquisition;
  return typeof value === "function" ? value() : value ?? defaultAcquisitionDeps();
}

export interface DiscoverDepsOptions {
  readonly metadata: MetadataDeps;
  readonly store: () => Pick<WantedStore, "list" | "addMany" | "get">;
  readonly now?: () => string;
}

export function discoverDepsFor(options: DiscoverDepsOptions): DiscoverDeps {
  const { metadata } = options;
  return {
    tmdb: () => {
      const provider = metadata.providers?.get(TMDB_PROVIDER_ID);
      return provider instanceof TmdbProvider ? provider : null;
    },
    unavailableReason: () => {
      const unavailable = metadata.unavailable?.find(
        (entry) => entry.providerId === TMDB_PROVIDER_ID,
      );
      return (
        unavailable?.reason ??
        "set `lookups.tmdb_api_key` in Setup → External lookups (or `FREEBOOTARR_TMDB_API_KEY`); TMDB answers 401 without a v3 key or a v4 read token"
      );
    },
    ratings: () => metadata.ratings ?? null,
    store: options.store,
    ...(options.now === undefined ? {} : { now: options.now }),
  };
}

export function nowOf(deps: DiscoverDeps): string {
  return deps.now === undefined ? new Date().toISOString() : deps.now();
}

export function providerStatus(deps: DiscoverDeps): DiscoverProviderStatus {
  const tmdb = deps.tmdb();
  if (tmdb === null) {
    return { available: false, reason: deps.unavailableReason() };
  }
  return { available: true, reason: null };
}

export function requireProvider(deps: DiscoverDeps): TmdbProvider {
  const tmdb = deps.tmdb();
  if (tmdb === null) {
    throw new HttpError(
      503,
      `metadata provider ${TMDB_PROVIDER_ID} is not available: ${deps.unavailableReason() ?? "not configured"}`,
    );
  }
  return tmdb;
}

export function requireMediaEnabled(media: ScreenDiscoverMedia): void {
  if (!mediaEnabled(media)) {
    throw new HttpError(
      403,
      `${media} is disabled; enable media.${media}.enabled before using Discover for ${media}`,
      { code: "media-disabled", mediaType: media },
    );
  }
}
