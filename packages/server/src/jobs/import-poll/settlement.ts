/**
 * Post-import settlement for the import-poll job: the wanted-item state, the
 * discovery provenance, and the metadata/enrichment/subtitle refresh that
 * follows a committed import.
 */

import {
  ACTION,
  WANTED_REASON,
  WANTED_STATE,
  catalogKeyOf,
  effectiveSettings,
  enqueueMusicEnrichment,
  fetchSubtitles,
  getDecision,
  isVideoPath,
  messageOf,
  recordMusicDiscoveryAddition,
  type JobContext,
} from "@freebootarr/core";
import { enrichScreenSubject, refreshMusicSubject } from "../../screen-metadata.js";
import { subtitleProviderSource } from "../../subtitles-deps.js";
import { defaultWantedStore } from "../../wanted.js";

/**
 * A committed import moves its wanted item to `imported`, records discovery
 * provenance and queues the metadata refresh that follows. Every step is a
 * warning on failure, never a failed tick: the import already committed.
 */
export async function settleImported(
  decisionId: number,
  grabId: string,
  root: string,
  at: string,
  context: JobContext,
  placedPaths: readonly string[] = [],
): Promise<void> {
  const decision = getDecision(decisionId);
  if (decision === null || decision.action !== ACTION.grab) return;
  const store = defaultWantedStore();
  let wantedId: string | null = null;
  let discoveryWanted: { readonly wantedId: string; readonly runId: string | null } | null = null;
  for (const item of store.listWhere(
    (entry) =>
      entry.mediaType === decision.mediaType &&
      entry.subjectKind === decision.subjectKind &&
      entry.subjectId === decision.subjectId &&
      entry.state === WANTED_STATE.grabbed,
  )) {
    if (item.origin === "discovery") {
      discoveryWanted ??= { wantedId: item.id, runId: item.runId };
    }
    try {
      store.setState(
        item.id,
        WANTED_STATE.imported,
        `imported by grab ${grabId}`,
        "job:import-poll",
        WANTED_REASON["imported-by-grab"],
      );
      wantedId ??= item.id;
    } catch (error) {
      context.log.warn("a wanted item could not be marked imported", {
        wantedId: item.id,
        reason: messageOf(error),
      });
    }
  }
  if (decision.mediaType === "music") {
    const catalogKey = catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId);
    if (discoveryWanted !== null) {
      try {
        recordMusicDiscoveryAddition({
          decisionId,
          wantedId: discoveryWanted.wantedId,
          subjectId: decision.subjectId,
          discoveryRunId: discoveryWanted.runId,
          importedAt: at,
        });
      } catch (error) {
        context.log.warn("the discovery provenance of an imported album could not be recorded", {
          subjectId: decision.subjectId,
          wantedId: discoveryWanted.wantedId,
          reason: messageOf(error),
        });
      }
    }
    try {
      enqueueMusicEnrichment({
        catalogKey,
        subjectId: decision.subjectId,
        root,
        decisionId,
        wantedId,
        at,
      });
    } catch (error) {
      context.log.warn("the imported album could not be queued for music enrichment", {
        subjectId: decision.subjectId,
        reason: messageOf(error),
      });
    }
    // The tile's cover and tags come from the metadata cache, not from the
    // media server's view of the folder. Read the album's sidecar or
    // embedded art now instead of waiting for the nightly sweep.
    try {
      const refreshed = await refreshMusicSubject(catalogKey, { now: () => at });
      if (refreshed !== null) {
        context.log.info("music metadata refreshed after import", {
          catalogKey,
          refreshed: refreshed.written,
        });
      }
    } catch (error) {
      context.log.warn("music metadata refresh after import failed", {
        catalogKey,
        reason: messageOf(error),
      });
    }
  }
  if (decision.mediaType === "movie" || decision.mediaType === "tv") {
    try {
      const catalogKey = catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId);
      const enriched = await enrichScreenSubject(catalogKey, {
        actor: "job:import-poll",
        now: () => at,
      });
      if (enriched !== null) {
        context.log.info("screen metadata refreshed after import", {
          catalogKey,
          refreshed: enriched.refreshed.written,
          written: enriched.written?.written ?? 0,
          refused: enriched.written?.refused ?? 0,
        });
      }
    } catch (error) {
      context.log.warn("screen metadata enrichment after import failed", {
        subjectId: decision.subjectId,
        reason: messageOf(error),
      });
    }
    // Subtitle lookup follows the metadata refresh: ids are available now and
    // a provider error is a warning on the tick, never an import failure.
    const subtitlePaths = placedPaths.filter(isVideoPath);
    if (subtitlePaths.length > 0) {
      const subtitleSettings = effectiveSettings();
      if (
        subtitleSettings.subtitles.enabled &&
        subtitleSettings.subtitles.auto_fetch &&
        subtitleSettings.subtitles.write
      ) {
        const source = subtitleProviderSource();
        if (source.providers.size > 0) {
          try {
            const report = await fetchSubtitles(
              {
                actor: "job:import-poll",
                dryRun: false,
                catalogKeys: [catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId)],
                mediaPaths: subtitlePaths,
                limit: subtitlePaths.length,
              },
              {
                providers: source.providers,
                unavailable: source.unavailable,
                providerOrder: source.providerOrder,
              },
            );
            if (report.written > 0 || report.failed > 0 || report.refused > 0) {
              context.log.info("subtitle lookup after import", {
                catalogKey: catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId),
                written: report.written,
                refused: report.refused,
                failed: report.failed,
                skipped: report.skipped,
              });
            }
          } catch (error) {
            context.log.warn("subtitle lookup after import failed", {
              subjectId: decision.subjectId,
              reason: messageOf(error),
            });
          }
        }
      }
    }
  }
}
