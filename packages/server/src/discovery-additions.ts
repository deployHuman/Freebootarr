/**
 * Backfill discovery provenance for imports recorded before the additions
 * table existed. Kept in its own module so both the playlist job and the sync
 * route can call it without the integrations router importing the job handler.
 */

import { WANTED_STATE, backfillMusicDiscoveryAdditions } from "@freebootarr/core";
import { defaultWantedStore } from "./wanted.js";

export function backfillDiscoveryImports(): number {
  const items = defaultWantedStore()
    .listWhere(
      (item) =>
        item.mediaType === "music" && item.origin === "discovery" && item.state === WANTED_STATE.imported,
    )
    .map((item) => ({
      subjectId: item.subjectId,
      wantedId: item.id,
      runId: item.runId,
    }));
  return backfillMusicDiscoveryAdditions(items);
}
