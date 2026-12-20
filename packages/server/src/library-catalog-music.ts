/**
 * The music enrichment queue, enqueue and revert routes.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  CONFIG,
  LIBRARY_MUSIC_EVENT,
  METADATA_WRITE_ERROR_CODE,
  MUSIC_ENRICHMENT_STATUSES,
  MusicEnrichRevertError,
  appendEvent,
  catalogIdentityOf,
  catalogKeyOf,
  claimMusicEnrichment,
  countMusicEnrichmentByStatus,
  effectiveSettings,
  enrichMusicAlbum,
  enqueueMusicEnrichment,
  finishMusicEnrichment,
  isMusicEnrichmentStatus,
  libraryRootFor,
  loggerFor,
  musicEnrichDetail,
  musicEnrichProviderFromMetadata,
  revertMusicEnrichment,
  selectMusicEnrichmentCatalogKeys,
  selectMusicEnrichmentRows,
  type MusicEnrichProvider,
  type MusicEnrichResult,
  type MusicEnrichmentStatus,
} from "@freebootarr/core";
import {
  HttpError,
  isRecord,
  listPageBounds,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { musicBrainzEnrichSource } from "./music-enrich-provider.js";
import { convertMusicArtwork } from "./library-catalog-artwork.js";
import { refreshMusicSubject } from "./screen-metadata.js";
import type { LibraryCatalogDeps } from "./library-catalog-deps.js";
import {
  optionalCatalogKeys,
  optionalEnrichLimit,
  optionalEnrichOffset,
  optionalEnrichString,
} from "./library-catalog-request.js";

function defaultMusicEnrichProvider(deps: LibraryCatalogDeps): MusicEnrichProvider {
  if (deps.musicEnrichProvider !== undefined) return deps.musicEnrichProvider;
  const resolved = musicBrainzEnrichSource();
  if ("reason" in resolved) {
    throw new HttpError(
      503,
      "MusicBrainz is not configured; set lookups.musicbrainz_contact before enriching music",
      { code: "metadata-provider-unavailable" },
    );
  }
  return musicEnrichProviderFromMetadata(resolved.provider, { convertImage: convertMusicArtwork });
}

export async function handleLibraryCatalogMusic(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: LibraryCatalogDeps,
  actor: string,
): Promise<boolean> {
  if (path === "/api/library/music/enrich/revert") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = isRecord(body) ? body : {};
    const catalogKey = optionalEnrichString(raw.catalogKey, "catalogKey");
    if (catalogKey === undefined) throw new HttpError(400, "catalogKey is required");
    const runId = optionalEnrichString(raw.runId, "runId");
    if (raw.dryRun !== undefined && typeof raw.dryRun !== "boolean") {
      throw new HttpError(400, "dryRun must be true or false");
    }
    const dryRun = raw.dryRun !== false;
    try {
      const report = await revertMusicEnrichment({
        catalogKey,
        ...(runId === undefined ? {} : { runId }),
        dryRun,
        actor,
        now: deps.now(),
      });
      if (!dryRun) {
        // The revert restores tags and removes the written sidecars; the
        // catalog poster must match the folder again rather than point at a
        // cover that is no longer there.
        try {
          await refreshMusicSubject(catalogKey, {
            now: () => deps.now(),
            composition: { refresh: (refreshOptions) => deps.refresh(refreshOptions) },
          });
        } catch (error) {
          loggerFor("music").warn("the reverted album's catalog metadata could not be refreshed", {
            catalogKey,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      send(response, 200, report);
    } catch (error) {
      if (error instanceof MusicEnrichRevertError) {
        throw new HttpError(
          error.code === "run-not-found" ? 404 : 400,
          error.message,
          { code: error.code },
        );
      }
      throw error;
    }
    return true;
  }

  if (path === "/api/library/music/enrich") {
    const settings = effectiveSettings();
    if (method === "GET") {
      const statusRaw = queryValue(url, "status");
      let status: MusicEnrichmentStatus | undefined;
      if (statusRaw !== undefined) {
        if (!isMusicEnrichmentStatus(statusRaw)) {
          throw new HttpError(400, `status must be one of ${MUSIC_ENRICHMENT_STATUSES.join(", ")}`);
        }
        status = statusRaw;
      }
      const orderRaw = queryValue(url, "order");
      if (orderRaw !== undefined && orderRaw !== "oldest" && orderRaw !== "recent") {
        throw new HttpError(400, "order must be oldest or recent");
      }
      const order = orderRaw === undefined ? undefined : (orderRaw);
      const attentionRaw = queryValue(url, "attention");
      if (attentionRaw !== undefined && attentionRaw !== "true" && attentionRaw !== "false") {
        throw new HttpError(400, "attention must be true or false");
      }
      const attention = attentionRaw === "true";
      if (attention && status !== undefined) {
        throw new HttpError(400, "attention cannot be combined with status");
      }
      const bounds = listPageBounds(url);
      const rows = selectMusicEnrichmentRows({
        ...(status === undefined ? {} : { status }),
        ...(attention ? { attention: true } : {}),
        limit: Math.min(bounds.limit, 500),
        offset: bounds.offset,
        ...(order === undefined ? {} : { order }),
      });
      const counts = countMusicEnrichmentByStatus();
      const albums = new Set(
        deps
          .groups("music")
          .filter((group) => group.fileCount > 0)
          .map((group) => catalogKeyOf("music", group.subjectKind, group.subjectId)),
      );
      const tracked = new Set(selectMusicEnrichmentCatalogKeys());
      send(response, 200, {
        rows: rows.map((row) => ({
          catalogKey: row.catalog_key,
          subjectId: row.subject_id,
          root: row.root,
          status: row.status,
          attempts: row.attempts,
          nextAttemptAt: row.next_attempt_at,
          releaseMbid: row.release_mbid,
          lastError: row.last_error,
          enqueuedAt: row.enqueued_at,
          updatedAt: row.updated_at,
          processedAt: row.processed_at,
          runId: row.run_id,
          detail: row.detail_json === null ? null : (JSON.parse(row.detail_json) as unknown),
        })),
        counts,
        albums: albums.size,
        untracked: [...albums].filter((key) => !tracked.has(key)).length,
        writeTags: settings.music.write_tags === true,
        writeMetadata: settings.library.write_metadata === true,
      });
      return true;
    }
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = isRecord(body) ? body : {};
    const dryRun = raw.dryRun !== false;
    if (raw.dryRun !== undefined && typeof raw.dryRun !== "boolean") {
      throw new HttpError(400, "dryRun must be true or false");
    }
    if (raw.confirm !== undefined && typeof raw.confirm !== "boolean") {
      throw new HttpError(400, "confirm must be true or false");
    }
    if (!dryRun && raw.confirm !== true) {
      throw new HttpError(
        400,
        "music enrichment applies writes; send confirm: true with dryRun: false",
        { code: METADATA_WRITE_ERROR_CODE.confirmRequired },
      );
    }
    const mode = raw.mode === undefined ? "album" : optionalEnrichString(raw.mode, "mode");
    if (mode !== "album" && mode !== "backfill") {
      throw new HttpError(400, 'mode must be "album" or "backfill"');
    }
    const root = libraryRootFor("music", settings);
    if (root.trim().length === 0) {
      throw new HttpError(409, "media.music.library_root (or import.library_root) is not configured", {
        code: "no-root",
      });
    }
    const at = deps.now();
    const runId = randomUUID();
    if (mode === "album") {
      const catalogKey = optionalEnrichString(raw.catalogKey, "catalogKey");
      if (catalogKey === undefined) {
        throw new HttpError(400, "catalogKey is required for album enrichment");
      }
      const releaseHint = optionalEnrichString(raw.releaseMbid, "releaseMbid") ?? null;
      const provider = defaultMusicEnrichProvider(deps);
      const result: MusicEnrichResult = await enrichMusicAlbum({
        catalogKey,
        root,
        settings,
        provider,
        dryRun,
        runId,
        actor,
        at,
        ...(releaseHint === null ? {} : { releaseMbidHint: releaseHint }),
      });
      if (!dryRun) {
        const identity = catalogIdentityOf(catalogKey);
        enqueueMusicEnrichment({
          catalogKey,
          subjectId: identity.subjectId,
          root,
          at,
        });
        claimMusicEnrichment(catalogKey, runId, at);
        const status =
          result.status === "done" ||
          result.status === "review" ||
          result.status === "skipped" ||
          result.status === "failed"
            ? result.status
            : "failed";
        finishMusicEnrichment({
          catalogKey,
          status,
          at,
          releaseMbid: result.releaseMbid,
          lastError: status === "done" ? null : result.reason,
          detail: musicEnrichDetail(result),
          processed: true,
        });
        if (status === "done") {
          try {
            await refreshMusicSubject(catalogKey, {
              now: () => at,
              composition: { refresh: (refreshOptions) => deps.refresh(refreshOptions) },
            });
          } catch (error) {
            loggerFor("music").warn("the enriched album's catalog metadata could not be refreshed", {
              catalogKey,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      send(response, 200, { result, runId: dryRun ? null : runId });
      return true;
    }

    if (raw.requeue !== undefined && typeof raw.requeue !== "boolean") {
      throw new HttpError(400, "requeue must be true or false");
    }
    const keys = optionalCatalogKeys(raw.catalogKeys);
    const maxLimit = Math.min(CONFIG.library.metadataWriteLimit.max ?? 500, 500);
    const limit = optionalEnrichLimit(raw.limit, maxLimit);
    const offset = optionalEnrichOffset(raw.offset);
    const matching = deps
      .groups("music")
      .filter((group) => group.fileCount > 0)
      .map((group) => catalogKeyOf("music", group.subjectKind, group.subjectId))
      .filter((key) => keys === undefined || keys.includes(key))
      .sort((left, right) => left.localeCompare(right));
    const tracked = new Set(selectMusicEnrichmentCatalogKeys());
    // Explicit keys and `requeue` are deliberate re-runs. A plain backfill
    // only fills gaps, so clicking Queue all twice does not reset finished or
    // in-progress rows and re-query MusicBrainz for the whole library.
    const includeTracked = keys !== undefined || raw.requeue === true;
    const eligible = includeTracked ? matching : matching.filter((key) => !tracked.has(key));
    const page = matching.slice(offset, offset + limit);
    const pageKeys = includeTracked ? page : page.filter((key) => !tracked.has(key));
    let queued = 0;
    const queuedKeys: string[] = [];
    if (!dryRun) {
      for (const catalogKey of pageKeys) {
        const identity = catalogIdentityOf(catalogKey);
        enqueueMusicEnrichment({
          catalogKey,
          subjectId: identity.subjectId,
          root,
          at,
        });
        queued += 1;
        queuedKeys.push(catalogKey);
      }
      appendEvent({
        type: LIBRARY_MUSIC_EVENT.enrichQueued,
        actor,
        at,
        mediaType: "music",
        payload: {
          runId,
          queued,
          limit,
          offset,
          skipped: page.length - pageKeys.length,
          complete: offset + page.length >= matching.length,
        },
      });
    }
    send(response, 200, {
      dryRun,
      runId: dryRun ? null : runId,
      scanned: page.length,
      matched: matching.length,
      eligible: eligible.length,
      wouldQueue: dryRun ? pageKeys.length : 0,
      queued,
      keys: pageKeys,
      ...(dryRun ? {} : { queuedKeys }),
      complete: offset + page.length >= matching.length,
      nextOffset: offset + page.length < matching.length ? offset + page.length : null,
    });
    return true;
  }

  return false;
}
