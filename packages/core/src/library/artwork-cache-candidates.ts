/**
 * Cache candidates and reference protection: which provider references are
 * worth fetching, and which cached sources the catalog still names.
 */

import { tryParseJson } from "../json.js";
import { artworkDir } from "../paths.js";
import { selectSubjectArtworkRefs } from "../persist/metadata.js";
import type { ArtworkRef } from "./catalog.js";
import { readMetaRecords } from "./artwork-cache-fs.js";
import {
  artworkSourceKey,
  artworkSourceOf,
  type ArtworkCacheSource,
} from "./artwork-cache-source.js";

/** The source keys the catalog still references, for `pruneArtworkCache`. */
export function referencedArtworkKeys(): Set<string> {
  const keys = new Set<string>();
  for (const row of selectSubjectArtworkRefs()) {
    for (const raw of [row.posterRefJson, row.backdropRefJson]) {
      if (raw === null) continue;
      const parsed = tryParseJson(raw);
      if (!parsed.ok) continue;
      try {
        const source = artworkSourceOf(parsed.value as ArtworkRef);
        if (source !== null) keys.add(artworkSourceKey(source));
      } catch {
        // A malformed historical row cannot protect a file it cannot name.
      }
    }
  }
  return keys;
}

export interface ArtworkCacheCandidate {
  readonly catalogKey: string;
  readonly kind: "poster" | "backdrop";
  readonly source: ArtworkCacheSource;
}

/**
 * Provider references worth caching, newest metadata first. `missingOnly`
 * skips sources that already have a file, so a backfill converges.
 */
export async function listArtworkCacheCandidates(options: {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly missingOnly?: boolean | undefined;
  readonly dir?: string | undefined;
} = {}): Promise<ArtworkCacheCandidate[]> {
  const dir = options.dir ?? artworkDir();
  const rows = selectSubjectArtworkRefs({ limit: options.limit, offset: options.offset });
  const existing = options.missingOnly === true ? new Set((await readMetaRecords(dir)).map(({ key }) => key)) : null;
  const out: ArtworkCacheCandidate[] = [];
  for (const row of rows) {
    for (const [kind, raw] of [
      ["poster", row.posterRefJson],
      ["backdrop", row.backdropRefJson],
    ] as const) {
      if (raw === null) continue;
      const parsed = tryParseJson(raw);
      if (!parsed.ok) continue;
      const ref = parsed.value as ArtworkRef;
      const source = artworkSourceOf(ref);
      if (source === null) continue;
      if (existing !== null && existing.has(artworkSourceKey(source))) continue;
      out.push({ catalogKey: row.catalogKey, kind, source });
    }
  }
  return out;
}
