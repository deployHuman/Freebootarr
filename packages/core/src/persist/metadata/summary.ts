import { db } from "../../db.js";
import type { CatalogMetadataState, MetadataSummary } from "../../library/catalog.js";

export function metadataSummary(): MetadataSummary {
  const rows = db()
    .prepare(
      `SELECT state, COUNT(*) AS count
         FROM subject_metadata
        GROUP BY state`,
    )
    .all() as unknown as { state: string; count: number }[];
  const counts: Record<CatalogMetadataState, number> = {
    local: 0,
    online: 0,
    partial: 0,
    stale: 0,
    missing: 0,
    review: 0,
  };
  for (const row of rows) {
    if (row.state in counts) counts[row.state as CatalogMetadataState] = row.count;
  }
  const pending = db()
    .prepare("SELECT COUNT(*) AS count FROM metadata_candidates WHERE state = 'pending'")
    .get() as unknown as { count: number };
  const missingArt = db()
    .prepare(
      `SELECT COUNT(*) AS count
         FROM subject_metadata
        WHERE poster_ref_json IS NULL AND local_art_json = '[]'`,
    )
    .get() as unknown as { count: number };
  return {
    counts,
    pendingCandidates: pending.count,
    missingArtwork: missingArt.count,
  };
}
