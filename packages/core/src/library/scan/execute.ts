import path from "node:path";

import { appendEvent } from "../../events/stream.js";
import { EVENT_TYPE } from "../../events/types.js";
import { loggerFor } from "../../logs/root.js";
import { finishScan, insertScanItems } from "../../persist/library-scan.js";
import { effectiveSettings } from "../../settings.js";
import type { Settings } from "../../settings/specs.js";
import { albumFolderOf, identifyFiles, type IdentifiedFile } from "../identify.js";
import { metadataReleaseLookup, type ReleaseLookup } from "../lookup.js";
import { defaultAdoptionRater } from "../rating.js";
import { SCAN_STATE } from "../scan-types.js";
import type { LibraryScanRequest } from "../scan-types.js";
import { walkLibraryRoot } from "../walk.js";
import { batchesOf, partition } from "./batches.js";
import { nowIso, type LibraryScanDeps } from "./deps.js";
import type { PreparedScan } from "./discovery.js";
import { itemsFor } from "./media.js";
import { getLibraryScan } from "./read.js";
import { FileRefusals, WalkRefusals } from "./refusals.js";
import { messageOf } from "../../errors.js";

function scanSettings(settings: Settings): {
  readonly maxFiles: number;
  readonly maxDepth: number;
  readonly timeBudgetMs: number;
  readonly lookupBudget: number;
  readonly lookupCandidates: number;
  readonly trackDurationToleranceMs: number;
  readonly batchSize: number;
  readonly readConcurrency: number;
  readonly foregroundResumeMs: number;
} {
  return {
    maxFiles: settings.library.max_files,
    maxDepth: settings.library.max_depth,
    timeBudgetMs: settings.library.time_budget_ms,
    lookupBudget: settings.library.lookup_budget,
    lookupCandidates: settings.library.lookup_candidates,
    trackDurationToleranceMs: settings.library.track_duration_tolerance_ms,
    batchSize: settings.library.scan_batch_size,
    readConcurrency: settings.library.read_concurrency,
    foregroundResumeMs: settings.library.foreground_resume_ms,
  };
}

export async function execute(
  scanId: string,
  prepared: PreparedScan,
  deps: LibraryScanDeps,
  signal: AbortSignal,
): Promise<void> {
  const settings = deps.settings ?? effectiveSettings();
  const bounds = scanSettings(settings);
  const lookup: ReleaseLookup | undefined =
    deps.lookup ??
    (deps.metadata === undefined ? undefined : metadataReleaseLookup(deps.metadata.provider));
  const rater = deps.rater ?? defaultAdoptionRater();
  const warnings = [...prepared.warnings];
  const fileRefusals = new FileRefusals();
  const walkRefusals = new WalkRefusals();
  for (const root of prepared.roots) {
    if (root.error !== null) warnings.push(`root-unreadable: ${root.path || root.mediaType}: ${root.error}`);
  }
  let reason: string | null = null;
  let wrote = 0;
  const budget = { remaining: bounds.lookupBudget };
  const external = new Map<string, { subject: NonNullable<IdentifiedFile["subject"]>; reason: string }>();
  if (deps.identitySource !== undefined) {
    const loaded = await deps.identitySource.load();
    warnings.push(...loaded.warnings);
    for (const group of prepared.groups) {
      for (const entry of loaded.entries) {
        if (!group.mediaTypes.includes(entry.mediaType)) continue;
        external.set(path.join(group.realPath, entry.relativePath), {
          subject: entry.subject,
          reason: entry.reason,
        });
      }
    }
    if (loaded.stats.unmapped > 0) {
      warnings.push(
        `identity-source-unmapped: ${loaded.stats.unmapped} of ${loaded.stats.trackFiles} files were outside every source root`,
      );
    }
  }

  try {
    if (prepared.groups.length === 0) {
      finishScan({
        id: scanId,
        state: SCAN_STATE.failed,
        finishedAt: nowIso(deps),
        warnings,
        reason: "no readable library roots",
      });
      return;
    }
    for (const group of prepared.groups) {
      if (signal.aborted) throw new DOMException("scan cancelled", "AbortError");
      const remaining = bounds.maxFiles - wrote;
      if (remaining <= 0) {
        reason = `file cap reached (${bounds.maxFiles})`;
        warnings.push(`scan-stopped: ${reason}`);
        break;
      }
      const walked = await walkLibraryRoot(group.realPath, {
        maxFiles: Math.min(remaining, bounds.maxFiles),
        maxDepth: bounds.maxDepth,
        timeBudgetMs: bounds.timeBudgetMs,
        ...(signal === undefined ? {} : { signal }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
      });
      for (const refusal of walked.refusals) {
        walkRefusals.note(refusal.reason, refusal.path);
      }
      if (walked.stopped !== null) {
        reason = walked.stopped === "max-files"
          ? `file cap reached (${bounds.maxFiles})`
          : walked.stopped === "time-budget"
            ? `time budget reached (${bounds.timeBudgetMs} ms)`
            : `depth cap reached (${bounds.maxDepth})`;
        warnings.push(`scan-stopped: ${reason}`);
      }

      const byType = partition(walked.files, group.mediaTypes);
      for (const [mediaType, files] of byType) {
        // Bounded by the batch, not by the root: what is recorded survives a
        // cancellation or a crash, and the preview fills while the walk is
        // still going instead of appearing all at once at the end.
        // A walk sorted by path keeps an album's files contiguous, including
        // the discs of a multi-disc release, so a boundary cut here is a cut
        // between albums.
        const batches = batchesOf(
          files,
          bounds.batchSize,
          mediaType === "music" ? albumFolderOf : null,
        );
        for (const batch of batches) {
          if (signal.aborted) throw new DOMException("scan cancelled", "AbortError");
          const identified = await identifyFiles(batch, {
            root: group.realPath,
            mediaType,
            rater,
            ...(lookup === undefined ? {} : { lookup }),
            ...(prepared.fingerprint && deps.fingerprint !== undefined
              ? { fingerprint: deps.fingerprint.identify, fingerprintEnabled: true }
              : { fingerprintEnabled: false }),
            ...(external.size === 0 ? {} : { external }),
            lookupBudget: budget,
            lookupCandidates: bounds.lookupCandidates,
            trackDurationToleranceMs: bounds.trackDurationToleranceMs,
            ...(deps.pause === undefined ? {} : { pause: deps.pause }),
            // The operator's value, not the shipped default: this is a published
            // setting and the one number a small NAS needs lowered.
            readConcurrency: bounds.readConcurrency,
            signal,
            onRefusal: (refusal) => fileRefusals.note(refusal),
          });
          const items = itemsFor(identified, mediaType, group.mediaTypes);
          insertScanItems(scanId, items);
          wrote += items.length;
          const scan = getLibraryScan(scanId);
          if (scan !== null) deps.onProgress?.(scan);
        }
      }

      if (walked.stopped !== null) break;
    }

    warnings.push(...walkRefusals.warnings());
    warnings.push(...fileRefusals.warnings());
    const state = signal.aborted ? SCAN_STATE.cancelled : SCAN_STATE.done;
    const finished = finishScan({
      id: scanId,
      state,
      finishedAt: nowIso(deps),
      warnings,
      reason: signal.aborted ? "cancelled" : reason,
    });
    appendEvent({
      type: EVENT_TYPE.libraryScanFinished,
      actor: "core:library",
      subjectKind: "library-scan",
      subjectId: scanId,
      at: finished.finished_at ?? nowIso(deps),
      payload: {
        state,
        items: wrote,
        warnings: warnings.length,
        refusals: fileRefusals.counts(),
      },
    });
    loggerFor("library").info("library scan finished", {
      scanId,
      state,
      items: wrote,
      warnings: warnings.length,
      refusals: fileRefusals.counts(),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      finishScan({
        id: scanId,
        state: SCAN_STATE.cancelled,
        finishedAt: nowIso(deps),
        warnings,
        reason: "cancelled",
      });
      return;
    }
    finishScan({
      id: scanId,
      state: SCAN_STATE.failed,
      finishedAt: nowIso(deps),
      warnings,
      reason: messageOf(error),
    });
    loggerFor("library").error("library scan failed", {
      scanId,
      error: messageOf(error),
    });
  }
}

export async function notifyFinished(
  scanId: string,
  request: LibraryScanRequest,
  deps: LibraryScanDeps,
): Promise<void> {
  if (deps.onFinished === undefined) return;
  const scan = getLibraryScan(scanId);
  if (scan === null) return;
  try {
    await deps.onFinished(scan, request);
  } catch (error) {
    // A failed follow-up must not make a completed walk look failed. The scan
    // row is the evidence of what was read; the callback's own work reports or
    // records its own failure.
    loggerFor("library").error("library scan follow-up failed", {
      scanId,
      error: messageOf(error),
    });
  }
}
