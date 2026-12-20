/**
 * Metadata summary, write, undo and refresh routes.
 *
 * The refresh sweep pages the catalogue until the provider stops returning a
 * full page, and records one run for the whole walk.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  CONFIG,
  LIBRARY_METADATA_REFRESHED_EVENT,
  METADATA_REFRESH_RUN_STATE,
  MetadataWriteError,
  appendEvent,
  effectiveSettings,
  type MetadataRefreshOptions,
  type MetadataRefreshReport,
} from "@freebootarr/core";
import {
  CACHE_CONTROL_NO_STORE,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_TYPE,
  NDJSON_CONTENT_TYPE,
  HttpError,
  bodyRecordOrEmpty,
  dryRunOf,
  optionalBoolean,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { wantsNdjson, writeNdjsonLine } from "./ndjson.js";
import {
  refreshSubjectTotal,
  writeMetadataPages,
  type MetadataRefreshWriteSummary,
} from "./library-metadata.js";
import {
  METADATA_REFRESH_ACTIVITY_PHASE,
  METADATA_REFRESH_ACTIVITY_SOURCE,
  METADATA_REFRESH_RUNNING_CODE,
  addMetadataRefreshOutcome,
  beginMetadataRefreshActivity,
  currentMetadataRefreshActivity,
  emptyMetadataRefreshActivityCounts,
  endMetadataRefreshActivity,
  pickMetadataRefreshCounts,
  updateMetadataRefreshActivity,
} from "./metadata-refresh-activity.js";
import type { LibraryCatalogDeps } from "./library-catalog-deps.js";
import {
  mergeRefreshReports,
  metadataRefreshFailure,
  metadataWriteFailure,
  metadataWriteRunId,
  optionalCatalogKeys,
  optionalEnrichLimit,
  optionalEnrichOffset,
  optionalMediaTypeValue,
} from "./library-catalog-request.js";

export async function handleLibraryCatalogMetadata(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  deps: LibraryCatalogDeps,
  actor: string,
): Promise<boolean> {
  if (path === "/api/library/metadata") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const summary = deps.summary();
    send(response, 200, {
      ...summary,
      providers: deps.providers(),
      activeRefresh: currentMetadataRefreshActivity(),
    });
    return true;
  }

  if (path === "/api/library/metadata/write") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = bodyRecordOrEmpty(body);
    const dryRun = optionalBoolean(raw.dryRun, "dryRun", "dryRun must be true or false") ?? true;
    const confirm = optionalBoolean(raw.confirm, "confirm", "confirm must be true or false") ?? false;
    const includeArtwork =
      optionalBoolean(raw.includeArtwork, "includeArtwork", "includeArtwork must be true or false") ??
      true;
    const mediaType = optionalMediaTypeValue(raw.mediaType);
    const offset = optionalEnrichOffset(raw.offset);
    const maxLimit =
      CONFIG.library.metadataWriteLimit.max ?? CONFIG.library.metadataWriteLimit.default;
    const limit = optionalEnrichLimit(
      raw.limit,
      maxLimit,
      CONFIG.library.metadataWriteLimit.default,
    );
    const catalogKeys = optionalCatalogKeys(raw.catalogKeys);
    try {
      const report = await deps.writeNfoArtwork({
        dryRun,
        confirm,
        includeArtwork,
        limit,
        offset,
        actor,
        ...(mediaType === undefined ? {} : { mediaType }),
        ...(catalogKeys === undefined ? {} : { catalogKeys }),
      });
      send(response, 200, report);
    } catch (error) {
      throw metadataWriteFailure(error);
    }
    return true;
  }

  const metadataUndo = /^\/api\/library\/metadata\/write\/([^/]+)\/undo$/.exec(path);
  if (metadataUndo !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const runId = metadataWriteRunId(metadataUndo[1]);
    const body = await readJson(request);
    const raw = bodyRecordOrEmpty(body);
    const dryRun = dryRunOf(raw);
    let catalogKey: string | undefined;
    if (raw.catalogKey !== undefined) {
      if (typeof raw.catalogKey !== "string" || raw.catalogKey.trim().length === 0) {
        throw new HttpError(400, "catalogKey must be a non-empty string");
      }
      catalogKey = raw.catalogKey.trim();
    }
    try {
      const report = await deps.undoMetadataWrite(runId, {
        dryRun,
        actor,
        ...(catalogKey === undefined ? {} : { catalogKey }),
      });
      send(response, 200, report);
    } catch (error) {
      throw metadataWriteFailure(error);
    }
    return true;
  }

  if (path === "/api/library/metadata/refresh") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = bodyRecordOrEmpty(body);
    const dryRun = optionalBoolean(raw.dryRun, "dryRun", "dryRun must be true or false");
    if (dryRun === true) {
      throw new HttpError(
        400,
        "metadata refresh always saves its results; a preview that queries providers is not supported",
      );
    }
    const force = raw.force === true;
    const writeMetadataEnabled = effectiveSettings().library.write_metadata === true;
    const mediaType = optionalMediaTypeValue(raw.mediaType);
    const offset = optionalEnrichOffset(raw.offset);
    const maxLimit =
      CONFIG.library.metadataRefreshLimit.max ?? CONFIG.library.metadataRefreshLimit.default;
    const limit = optionalEnrichLimit(
      raw.limit,
      maxLimit,
      CONFIG.library.metadataRefreshLimit.default,
    );
    const runId = `metadata-${randomUUID()}`;
    const startedAt = deps.now();
    const scope = {
      force,
      limit,
      offset,
      mediaType: mediaType ?? null,
      writeMetadata: writeMetadataEnabled,
    };
    const streaming = wantsNdjson(request);
    const catalogTotal = Math.max(0, refreshSubjectTotal(deps.groups(mediaType)) - offset);
    // A sweep that pages itself.
    //
    // One batch is not a refresh. The catalogue is ordered by `last_added_at`,
    // which does not move, and a subject with no metadata stays that way until
    // somebody gives it some — so batch one (the newest twenty-five) came back
    // "skipped" every time and titles past it were never looked at. The batch
    // size stays the bound; the loop is what makes "refresh" mean the library
    // rather than its head. It runs to the end of the catalogue; only the
    // caller's connection stops it early.
    const activity = beginMetadataRefreshActivity({
      source: METADATA_REFRESH_ACTIVITY_SOURCE.request,
      startedAt,
      total: catalogTotal,
    });
    if (activity === null) {
      const running = currentMetadataRefreshActivity();
      const actorLabel =
        running === null
          ? null
          : running.source === METADATA_REFRESH_ACTIVITY_SOURCE.job
            ? "scheduled job"
            : "another request";
      throw new HttpError(
        409,
        `A metadata refresh is already running${actorLabel === null ? "" : ` (${actorLabel})`}. Wait for it to finish${actorLabel === null ? "" : "; its progress is shown on the Library metadata page"}.`,
        { code: METADATA_REFRESH_RUNNING_CODE, active: running },
      );
    }
    const activityId = activity.id;
    try {
      // Cancellation is the caller's connection: the sweep is serial against one
      // paced provider, so a client that walks away must be able to stop it, and
      // the run records `cancelled` rather than pretending it finished.
      const abort = new AbortController();
      // `response`, not `request`: a request's `close` fires when its body has been
      // read, which happened above, so a listener there never hears a disconnect.
      // The `writableEnded` guard is the other half — `close` also fires after a
      // response that finished normally.
      const onClose = (): void => {
        if (!response.writableEnded) abort.abort();
      };
      response.once("close", onClose);
      if (response.destroyed) {
        // Gone already, while the body was being read. The signal is set so the
        // sweep refuses to start rather than walking a library nobody awaits.
        abort.abort();
        response.off("close", onClose);
        return true;
      }
      const liveCounts = emptyMetadataRefreshActivityCounts();
      let lastProgressAt = 0;
      const onProgress =
        (base: number): NonNullable<MetadataRefreshOptions["onProgress"]> =>
        (event) => {
          if (event.phase === "done") addMetadataRefreshOutcome(liveCounts, event.source);
          const done = Math.min(catalogTotal, base + event.processed);
          const counts = pickMetadataRefreshCounts(liveCounts);
          const outcome =
            event.phase === "done"
              ? { source: event.source ?? null, state: event.state ?? null }
              : null;
          updateMetadataRefreshActivity(activityId, {
            current: event.subject,
            done,
            counts,
            outcome,
          });
          if (!streaming) return;
          const now = Date.now();
          const force = event.phase === "start" || event.processed >= event.total;
          if (!force && now - lastProgressAt < CONFIG.library.metadataProgressMs.default) {
            return;
          }
          lastProgressAt = now;
          writeNdjsonLine(response, {
            type: "progress",
            phase: event.phase,
            done,
            total: catalogTotal,
            current: event.subject,
            counts,
            ...(outcome === null
              ? {}
              : {
                  source: outcome.source,
                  state: outcome.state,
                  warnings: event.warnings ?? [],
                }),
          });
        };
      if (streaming) {
        response.writeHead(200, {
          [HEADER_CONTENT_TYPE]: NDJSON_CONTENT_TYPE,
          [HEADER_CACHE_CONTROL]: CACHE_CONTROL_NO_STORE,
          "x-accel-buffering": "no",
        });
        writeNdjsonLine(response, {
          type: "started",
          id: activityId,
          startedAt,
          total: catalogTotal,
          catalogTotal,
          truncated: false,
          mediaType: mediaType ?? null,
          limit,
          offset,
        });
      }
      let report: MetadataRefreshReport | undefined;
      let cancelled = false;
      let nextOffset: number | null = null;
      let writeSummary: MetadataRefreshWriteSummary = {
        enabled: writeMetadataEnabled,
        scanned: 0,
        written: 0,
        skipped: 0,
        refused: 0,
        failed: 0,
        pages: 0,
        complete: !writeMetadataEnabled,
        nextOffset: null,
      };
      const refreshCountsOf = (value: MetadataRefreshReport) => ({
        scanned: value.scanned,
        written: value.written,
        local: value.local,
        online: value.online,
        review: value.review,
        missing: value.missing,
        skipped: value.skipped,
        errors: value.errors,
      });
      try {
        let batchBase = 0;
        report = await deps.refresh({
          dryRun: false,
          force,
          limit,
          matchFloor: CONFIG.library.metadataMatchFloor.default,
          ...(offset === 0 ? {} : { offset }),
          ...(mediaType === undefined ? {} : { mediaType }),
          signal: abort.signal,
          onProgress: onProgress(0),
        });
        // The cursor advances by the page's own count and the "is there more"
        // question is asked of the same number. The merged report is the answer to
        // the caller, so reading it back here would page by the running total and
        // skip subjects while looking like it had covered them.
        let page = report.scanned;
        let cursor = offset + page;
        batchBase = page;
        const sweptItems: (MetadataRefreshReport["items"][number])[] = [];
        while (page === limit) {
          if (abort.signal.aborted) break;
          const next = await deps.refresh({
            dryRun: false,
            force,
            limit,
            matchFloor: CONFIG.library.metadataMatchFloor.default,
            offset: cursor,
            ...(mediaType === undefined ? {} : { mediaType }),
            signal: abort.signal,
            onProgress: onProgress(batchBase),
          });
          report = mergeRefreshReports(report, next);
          sweptItems.push(...next.items);
          page = next.scanned;
          cursor += page;
          batchBase += page;
        }
        if (sweptItems.length > 0) {
          report = { ...report, items: [...report.items, ...sweptItems] };
        }
        // The sweep stops between subjects, so an abort leaves nothing half-read:
        // whatever was written is written and the run says it was cut short.
        cancelled = abort.signal.aborted;
        // A short page is the catalogue ending; a cancelled sweep resumes at the
        // cursor. There is no ceiling on the walk, so a complete run visits every
        // matching title.
        nextOffset = cancelled ? cursor : page < limit ? null : cursor;

        if (writeMetadataEnabled) {
          const writeResult = await writeMetadataPages(deps.writeNfoArtwork.bind(deps), {
            limit: CONFIG.library.metadataWriteLimit.default,
            actor,
            signal: abort.signal,
            onProgress: ({ counts, pages }) => {
              updateMetadataRefreshActivity(activityId, {
                phase: METADATA_REFRESH_ACTIVITY_PHASE.write,
                current: null,
                outcome: null,
                done: counts.scanned,
                total: 0,
                write: { ...counts },
              });
              if (!streaming) return;
              writeNdjsonLine(response, {
                type: "write",
                write: { ...counts, pages },
              });
            },
          });
          if (writeResult.aborted) cancelled = true;
          writeSummary = {
            enabled: true,
            ...writeResult.counts,
            pages: writeResult.pages,
            complete: writeResult.complete,
            nextOffset: writeResult.nextOffset,
          };
        }
      } catch (error) {
        const failure =
          error instanceof MetadataWriteError
            ? metadataWriteFailure(error)
            : metadataRefreshFailure(error);
        deps.recordRefreshRun({
          id: runId,
          state: METADATA_REFRESH_RUN_STATE.failed,
          startedAt,
          finishedAt: deps.now(),
          scope,
          counts: report === undefined ? {} : refreshCountsOf(report),
          report: {
            ...(report === undefined ? {} : { items: report.items }),
            write: writeSummary,
          },
          reason: failure.message,
        });
        if (streaming) {
          if (!abort.signal.aborted && !response.destroyed) {
            writeNdjsonLine(response, {
              type: "error",
              message: failure.message,
            });
            if (!response.writableEnded) response.end();
          }
          return true;
        }
        throw failure;
      } finally {
        response.off("close", onClose);
      }
      if (report === undefined) {
        throw new Error("metadata refresh finished without a report");
      }
      const counts = refreshCountsOf(report);
      deps.recordRefreshRun({
        id: runId,
        state: cancelled
          ? METADATA_REFRESH_RUN_STATE.cancelled
          : METADATA_REFRESH_RUN_STATE.done,
        startedAt,
        finishedAt: deps.now(),
        scope,
        counts: {
          ...counts,
          ...(writeMetadataEnabled
            ? {
                writeScanned: writeSummary.scanned,
                writeWritten: writeSummary.written,
                writeSkipped: writeSummary.skipped,
                writeRefused: writeSummary.refused,
                writeFailed: writeSummary.failed,
              }
            : {}),
        },
        report: { items: report.items, write: writeSummary },
        reason: null,
      });
      appendEvent({
        type: LIBRARY_METADATA_REFRESHED_EVENT,
        actor,
        at: deps.now(),
        runId,
        payload: {
          ...counts,
          writesEnabled: writeMetadataEnabled,
          writePages: writeSummary.pages,
          writeScanned: writeSummary.scanned,
          writeWritten: writeSummary.written,
          writeSkipped: writeSummary.skipped,
          writeRefused: writeSummary.refused,
          writeFailed: writeSummary.failed,
        },
      });
      const finalReport = {
        ...report,
        complete: nextOffset === null && !cancelled,
        nextOffset,
        write: writeSummary,
      };
      if (streaming) {
        writeNdjsonLine(response, { type: "report", report: finalReport });
        if (!response.writableEnded && !response.destroyed) response.end();
        return true;
      }
      send(response, 200, finalReport);
      return true;
    } finally {
      endMetadataRefreshActivity(activityId);
    }
  }

  return false;
}
