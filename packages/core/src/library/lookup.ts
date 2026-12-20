/**
 * The one seam between the scan's rung 4 and a metadata provider.
 *
 * The ladder needs two facts a provider can give: search hits for an album and
 * the track durations of one release. Keeping the seam this narrow means a test
 * can prove the count-and-duration rule without a network, and the production
 * adapter is the existing provider — its throttle, cache and User-Agent are not
 * reimplemented here.
 */

import { isRecord } from "../json.js";
import type {
  MetadataProvider,
  ProviderCandidate,
  ReleaseEntity,
} from "../metadata/index.js";

export interface ReleaseCandidate {
  readonly id: string;
  readonly title: string;
  readonly artist: string | null;
  readonly confidence: number | null;
}

export interface ReleaseTracks {
  readonly id: string;
  readonly title: string;
  /** One entry per track, in disc/position order; null when a length was absent. */
  readonly durationsMs: readonly (number | null)[];
  readonly trackCount: number;
}

export interface ReleaseLookup {
  search(query: {
    readonly artist: string | null;
    readonly album: string;
    readonly limit: number;
  }): Promise<readonly ReleaseCandidate[]>;
  tracks(releaseId: string): Promise<ReleaseTracks | null>;
}

function durationsOf(entity: ReleaseEntity): ReleaseTracks | null {
  const raw = entity.raw;
  if (!isRecord(raw) || !Array.isArray(raw.media)) return null;
  const durations: (number | null)[] = [];
  for (const medium of raw.media) {
    if (!isRecord(medium)) return null;
    const tracks = medium.tracks;
    if (tracks === undefined || tracks === null) return null;
    if (!Array.isArray(tracks)) return null;
    for (const track of tracks) {
      if (!isRecord(track)) return null;
      const length = track.length;
      durations.push(
        typeof length === "number" && Number.isFinite(length) && length > 0 ? length : null,
      );
    }
  }
  return {
    id: entity.id,
    title: entity.title,
    durationsMs: durations,
    trackCount: durations.length,
  };
}

/** Wrap the configured MusicBrainz provider in the two calls the ladder needs. */
export function metadataReleaseLookup(provider: MetadataProvider): ReleaseLookup {
  return {
    async search(query) {
      const hits: readonly ProviderCandidate[] = await provider.search("release", {
        ...(query.artist === null ? {} : { artist: query.artist }),
        title: query.album,
        limit: query.limit,
      });
      return hits.map((hit) => ({
        id: hit.providerId,
        title: hit.name,
        artist: hit.artist,
        confidence: hit.confidence,
      }));
    },
    async tracks(releaseId) {
      const entity = await provider.lookup(
        { provider: provider.id, providerId: releaseId, kind: "release" },
        ["recordings", "media"],
      );
      return entity.kind === "release" ? durationsOf(entity) : null;
    },
  };
}
