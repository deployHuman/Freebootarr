/**
 * The MusicBrainz provider used by music enrichment, resolved once.
 *
 * The scheduled enrich job and the catalog routes look up the same provider;
 * the job reports an unavailable source as a reason where the request route
 * refuses with a 503, so the shared part is the lookup, not the response.
 */

import type { MetadataProvider } from "@freebootarr/core";
import { metadataProviderSource } from "./metadata-deps.js";

export type MusicBrainzEnrichSource =
  | { readonly provider: MetadataProvider }
  | { readonly reason: string };

export function musicBrainzEnrichSource(): MusicBrainzEnrichSource {
  const source = metadataProviderSource();
  const provider = source.providers.get("musicbrainz");
  if (provider === undefined) {
    const unavailable = source.unavailable.find((entry) => entry.providerId === "musicbrainz");
    return { reason: unavailable?.reason ?? "MusicBrainz is not configured" };
  }
  return { provider };
}
