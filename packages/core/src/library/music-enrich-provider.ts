/**
 * The metadata provider port a music enrichment pass reads from.
 *
 * MusicBrainz search and release lookup are adapted here, along with the
 * Cover Art Archive fetcher and the transport outage classification.
 * `music-enrich.ts` owns the orchestration and re-exports the public names.
 */

import {
  ProviderError,
  type MetadataProvider,
  type ProviderCandidate,
} from "../metadata/types.js";
import { blockReasonFor, type ProviderBlockReason } from "../persist/provider-blocks.js";
import { fetchArtworkBytes } from "./artwork-cache.js";

export interface MusicEnrichProvider {
  searchReleases(query: {
    readonly artist: string | null;
    readonly album: string | null;
    readonly limit: number;
  }): Promise<readonly ProviderCandidate[]>;
  /** The raw MusicBrainz release payload, or null when the id is unknown. */
  lookupRelease(releaseId: string): Promise<unknown>;
  fetchCover(
    releaseId: string,
    size: "500" | "1200" | "original",
  ): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | null>;
  convertImage?(input: {
    readonly bytes: Uint8Array;
    readonly mime: string;
    readonly format: "jpeg" | "png";
  }): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | null>;
}

/**
 * The provider refused the transport, and with which instruction.
 *
 * `throttled` means it named a wait — the queue has already deferred by that
 * much, so the next album may be asked at once. `degraded` and `blocked` are
 * our own long pauses: every further request would just wait on the queue, so
 * a pass stops instead. `null` means the provider answered, well or not.
 */
export function providerOutageOf(error: unknown): ProviderBlockReason | null {
  if (!ProviderError.is(error)) return null;
  if (error.kind !== "unavailable" && error.kind !== "rate-limited") return null;
  return (
    error.fault ??
    blockReasonFor({ kind: error.kind, status: error.status, retryAfterMs: error.retryAfterMs })
  );
}

const RELEASE_INCLUDES = [
  "artist-credits",
  "artists",
  "labels",
  "recordings",
  "media",
  "release-groups",
  "isrcs",
  "genres",
  "tags",
] as const;

/**
 * Adapt the metadata provider port to the enrichment service. Cover Art
 * Archive fetches use the shared artwork fetcher and cache; the optional
 * converter turns a provider image into the configured sidecar format.
 */
export function musicEnrichProviderFromMetadata(
  provider: MetadataProvider,
  options: {
    readonly fetchCover?: MusicEnrichProvider["fetchCover"];
    readonly convertImage?: MusicEnrichProvider["convertImage"];
  } = {},
): MusicEnrichProvider {
  const fetchCover =
    options.fetchCover ??
    (async (releaseId: string, size: "500" | "1200" | "original") => {
      const fetched = await fetchArtworkBytes({
        kind: "provider",
        provider: "cover-art-archive",
        id: releaseId,
        size,
      });
      return fetched === null ? null : { bytes: fetched.bytes, mime: fetched.mime };
    });
  return {
    searchReleases: async ({ artist, album, limit }) =>
      provider.search("release", {
        ...(artist === null ? {} : { artist }),
        ...(album === null ? {} : { title: album }),
        limit,
      }),
    lookupRelease: async (releaseId) => {
      try {
        const entity = await provider.lookup(
          { provider: provider.id, providerId: releaseId, kind: "release" },
          RELEASE_INCLUDES,
        );
        return entity.raw ?? null;
      } catch (error) {
        if (ProviderError.is(error) && error.kind === "missing") return null;
        throw error;
      }
    },
    fetchCover,
    ...(options.convertImage === undefined ? {} : { convertImage: options.convertImage }),
  };
}
