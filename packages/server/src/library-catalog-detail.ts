/**
 * The cached, offline view of one catalog title's rich metadata.
 *
 * The metadata refresh already stores everything the detail page needs; this
 * module maps that record to the wire shape instead of making the page ask
 * TMDB again for a library title.
 */

import { screenTitleFacts, type SubjectMetadataRecord } from "@freebootarr/core";

export function libraryTitleMetadata(record: SubjectMetadataRecord | null) {
  if (record === null) return null;
  const details = record.details;
  const facts = screenTitleFacts(
    details,
    record.provider === "tmdb" ? record.providerId : null,
  );
  return {
    state: record.state,
    fetchedAt: record.fetchedAt,
    updatedAt: record.updatedAt,
    provider: record.provider,
    providerId: record.providerId,
    localNfoPath: record.localNfoPath,
    originalTitle: details?.originalTitle ?? null,
    rating:
      details?.rating == null
        ? null
        : { value: details.rating.value, votes: details.rating.votes },
    ...facts,
    artworkRefs: record.artwork.map((entry) => ({
      kind: entry.kind,
      provider: entry.ref.provider ?? null,
      path: entry.ref.path ?? null,
      size: entry.ref.size ?? null,
    })),
  };
}
