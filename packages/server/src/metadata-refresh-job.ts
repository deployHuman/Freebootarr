/**
 * The scheduled metadata refresh.
 *
 * The Library page's refresh is an HTTP request and dies with its connection.
 * This handler is the browser-independent equivalent: the scheduler owns it,
 * so a timer tick and a force-run share the same single-flight job slot, and
 * one page at a time is bounded by the scheduler's timeout. When
 * `library.write_metadata` is on, the same run follows the refresh sweep with
 * the NFO and artwork writer, using the exact composition the Library tools use.
 */

import { randomUUID } from "node:crypto";

import {
  messageOf,
  CONFIG,
  LIBRARY_METADATA_REFRESHED_EVENT,
  METADATA_REFRESH_RUN_STATE,
  appendEvent,
  effectiveSettings,
  recordMetadataRefreshRun,
  type JobHandler,
  type MetadataRefreshProgress,
  type MetadataRefreshReport,
} from "@freebootarr/core";

import {
  createLibraryMetadataComposition,
  writeMetadataPages,
  type LibraryMetadataComposition,
  type MetadataRefreshWriteResult,
  type MetadataRefreshWriteSummary,
} from "./library-metadata.js";
import {
  METADATA_REFRESH_ACTIVITY_PHASE,
  METADATA_REFRESH_ACTIVITY_SOURCE,
  acquireMetadataRefreshActivity,
  addMetadataRefreshOutcome,
  emptyMetadataRefreshActivityCounts,
  endMetadataRefreshActivity,
  pickMetadataRefreshCounts,
  updateMetadataRefreshActivity,
} from "./metadata-refresh-activity.js";

export const METADATA_REFRESH_JOB_ID = "metadata-refresh";

const AUTOMATIC_SCOPE = { automatic: true, jobId: METADATA_REFRESH_JOB_ID } as const;

export interface MetadataRefreshJobSummary {
  readonly refreshed: {
    readonly scanned: number;
    readonly written: number;
    readonly local: number;
    readonly online: number;
    readonly review: number;
    readonly missing: number;
    readonly skipped: number;
    readonly errors: number;
    readonly pages: number;
  };
  readonly written: MetadataRefreshWriteSummary;
  readonly complete: boolean;
  readonly nextOffset: number | null;
}

export interface MetadataRefreshJobOptions {
  readonly composition?: Pick<LibraryMetadataComposition, "refresh" | "write"> &
    Partial<Pick<LibraryMetadataComposition, "subjectTotal">>;
  readonly writeEnabled?: () => boolean;
  readonly recordRefreshRun?: typeof recordMetadataRefreshRun;
  readonly appendEvent?: (event: Parameters<typeof appendEvent>[0]) => unknown;
  readonly now?: () => string;
  readonly actor?: string;
}

interface RefreshCounts {
  scanned: number;
  written: number;
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
}

function emptyRefreshCounts(): RefreshCounts {
  return {
    scanned: 0,
    written: 0,
    local: 0,
    online: 0,
    review: 0,
    missing: 0,
    skipped: 0,
    errors: 0,
  };
}

function addRefresh(counts: RefreshCounts, report: MetadataRefreshReport): void {
  counts.scanned += report.scanned;
  counts.written += report.written;
  counts.local += report.local;
  counts.online += report.online;
  counts.review += report.review;
  counts.missing += report.missing;
  counts.skipped += report.skipped;
  counts.errors += report.errors;
}

export function createMetadataRefreshHandler(
  options: MetadataRefreshJobOptions = {},
): JobHandler {
  const composition = options.composition ?? createLibraryMetadataComposition();
  const writeEnabled =
    options.writeEnabled ?? (() => effectiveSettings().library.write_metadata === true);
  const recordRefreshRun = options.recordRefreshRun ?? recordMetadataRefreshRun;
  const append =
    options.appendEvent ?? ((event: Parameters<typeof appendEvent>[0]) => appendEvent(event));
  const now = options.now ?? (() => new Date().toISOString());
  const actor = options.actor ?? `job:${METADATA_REFRESH_JOB_ID}`;
  const refreshLimit = CONFIG.library.metadataRefreshLimit.default;
  const writeLimit = CONFIG.library.metadataWriteLimit.default;

  return async (context) => {
    const startedAt = now();
    const counts = emptyRefreshCounts();
    let refreshPages = 0;
    let writeOutcome: MetadataRefreshWriteResult | null = null;
    let nextOffset: number | null = null;
    let aborted = false;
    const writesEnabled = writeEnabled();
    let totalSubjects = 0;
    try {
      totalSubjects = composition.subjectTotal?.() ?? 0;
    } catch (error) {
      context.log.warn("the metadata-refresh subject count could not be read", {
        reason: messageOf(error),
      });
    }
    const scope = AUTOMATIC_SCOPE;
    const activity = await acquireMetadataRefreshActivity(
      {
        source: METADATA_REFRESH_ACTIVITY_SOURCE.job,
        startedAt,
        total: totalSubjects,
      },
      { signal: context.signal },
    );
    const activityId = activity?.id ?? null;
    const liveCounts = emptyMetadataRefreshActivityCounts();
    const onProgress =
      (base: number) =>
      (event: MetadataRefreshProgress): void => {
        if (activityId === null) return;
        if (event.phase === "done") addMetadataRefreshOutcome(liveCounts, event.source);
        const done =
          totalSubjects > 0 ? Math.min(totalSubjects, base + event.processed) : base + event.processed;
        updateMetadataRefreshActivity(activityId, {
          current: event.subject,
          done,
          counts: pickMetadataRefreshCounts(liveCounts),
          outcome:
            event.phase === "done"
              ? { source: event.source ?? null, state: event.state ?? null }
              : null,
        });
      };

    try {
      let cursor = 0;
      for (;;) {
        if (context.signal.aborted) {
          aborted = true;
          nextOffset = cursor;
          break;
        }
        const page = await composition.refresh({
          dryRun: false,
          force: false,
          limit: refreshLimit,
          offset: cursor,
          matchFloor: CONFIG.library.metadataMatchFloor.default,
          signal: context.signal,
          onProgress: onProgress(cursor),
        });
        refreshPages += 1;
        addRefresh(counts, page);
        cursor += page.scanned;
        const settledCounts = pickMetadataRefreshCounts(counts);
        Object.assign(liveCounts, settledCounts);
        if (activityId !== null) {
          updateMetadataRefreshActivity(activityId, {
            done: cursor,
            counts: settledCounts,
          });
        }
        if (page.scanned < refreshLimit) {
          nextOffset = null;
          break;
        }
      }
      if (context.signal.aborted) {
        aborted = true;
        nextOffset = cursor;
      }

      if (writesEnabled) {
        writeOutcome = await writeMetadataPages(composition.write, {
          limit: writeLimit,
          actor,
          signal: context.signal,
          onProgress: ({ counts: progress }) => {
            if (activityId === null) return;
            updateMetadataRefreshActivity(activityId, {
              phase: METADATA_REFRESH_ACTIVITY_PHASE.write,
              current: null,
              outcome: null,
              done: progress.scanned,
              total: 0,
              write: { ...progress },
            });
          },
        });
        if (writeOutcome.aborted) aborted = true;
      }

      const writeSummary: MetadataRefreshWriteSummary =
        writeOutcome === null
          ? {
              enabled: writesEnabled,
              scanned: 0,
              written: 0,
              skipped: 0,
              refused: 0,
              failed: 0,
              pages: 0,
              complete: !aborted,
              nextOffset: null,
            }
          : {
              enabled: true,
              ...writeOutcome.counts,
              pages: writeOutcome.pages,
              complete: writeOutcome.complete,
              nextOffset: writeOutcome.nextOffset,
            };
      const state = aborted
        ? METADATA_REFRESH_RUN_STATE.cancelled
        : METADATA_REFRESH_RUN_STATE.done;
      recordRefreshRun({
        id: `metadata-job-${randomUUID()}`,
        state,
        startedAt,
        finishedAt: now(),
        scope,
        counts: {
          ...counts,
          refreshPages,
          ...(writesEnabled
            ? {
                writeScanned: writeSummary.scanned,
                writeWritten: writeSummary.written,
                writeSkipped: writeSummary.skipped,
                writeRefused: writeSummary.refused,
                writeFailed: writeSummary.failed,
              }
            : {}),
        },
        report: {
          ...AUTOMATIC_SCOPE,
          pages: refreshPages,
          writesEnabled,
          writePages: writeSummary.pages,
        },
        reason: null,
      });
      append({
        type: LIBRARY_METADATA_REFRESHED_EVENT,
        actor,
        at: now(),
        payload: {
          ...counts,
          pages: refreshPages,
          writesEnabled,
          writePages: writeSummary.pages,
          writeScanned: writeSummary.scanned,
          writeWritten: writeSummary.written,
          writeSkipped: writeSummary.skipped,
          writeRefused: writeSummary.refused,
          writeFailed: writeSummary.failed,
        },
      });
      return {
        refreshed: { ...counts, pages: refreshPages },
        written: writeSummary,
        complete: nextOffset === null && !aborted,
        nextOffset,
      } satisfies MetadataRefreshJobSummary;
    } catch (error) {
      const reason = messageOf(error);
      try {
        recordRefreshRun({
          id: `metadata-job-${randomUUID()}`,
          state: METADATA_REFRESH_RUN_STATE.failed,
          startedAt,
          finishedAt: now(),
          scope,
          counts: { ...counts, refreshPages },
          report: AUTOMATIC_SCOPE,
          reason,
        });
      } catch (recordError) {
        context.log.warn("the failed metadata-refresh run could not be recorded", {
          reason: messageOf(recordError),
        });
      }
      throw error;
    } finally {
      if (activityId !== null) endMetadataRefreshActivity(activityId);
    }
  };
}
