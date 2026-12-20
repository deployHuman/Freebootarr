/**
 * Turning a completed scan into the library a person came to see.
 *
 * The scan is deliberately read-only: its rows are a preview. This module is
 * the composition step that says "what the scan named is what is on disk", so
 * the catalog can be a projection over the placement ledger rather than a
 * second inventory. It never touches a media file; it writes the same adopted
 * rows the explicit adopt route writes.
 *
 * A matched item with a subject is imported whether the ladder called it
 * `confirmed` or `possible`. A folder-shaped name is still the name the files
 * on disk carry, and hiding it behind a checkbox made the library look empty.
 * The unmatched rows stay out of the ledger and remain visible as attention
 * rows in the scan preview.
 */

import { randomUUID } from "node:crypto";

import {
  CONFIG,
  EVENT_TYPE,
  appendEvent,
  catalogIdentityOf,
  catalogKeyOf,
  effectiveSettings,
  getLibraryScanPage,
  loggerFor,
  METADATA_REFRESH_RUN_STATE,
  SCAN_STATE,
  messageOf,
  type LibraryAdoptRequest,
  type LibraryAdoptResult,
  type LibraryScan,
  type LibraryScanPage,
  type LibraryScanQuery,
  type LibraryScanRequest,
  type MetadataRefreshOptions,
  type MetadataRefreshReport,
} from "@freebootarr/core";

type MetadataRefreshRunState =
  (typeof METADATA_REFRESH_RUN_STATE)[keyof typeof METADATA_REFRESH_RUN_STATE];

export interface AutoImportRefreshOptions extends MetadataRefreshOptions {
  /** The subjects this import created; absent means every catalog group. */
  readonly catalogKeys?: readonly string[];
  /** Skip this many matching subjects, for a bounded batch loop. */
  readonly offset?: number;
}

export interface AutoImportDeps {
  readonly adopt: (request: LibraryAdoptRequest) => Promise<LibraryAdoptResult>;
  readonly refresh: (options: AutoImportRefreshOptions) => Promise<MetadataRefreshReport>;
  readonly page?: (scanId: string, query: LibraryScanQuery) => LibraryScanPage | null;
  /** Targeted NFO/artwork pass for screen titles newly imported by the scan. */
  readonly writeScreenMedia?: (input: {
    readonly catalogKeys: readonly string[];
    readonly actor: string;
    readonly at: string;
  }) => Promise<void>;
  readonly recordRefreshRun?: (input: {
    readonly id: string;
    readonly state: MetadataRefreshRunState;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly scope: Readonly<Record<string, unknown>>;
    readonly counts: Readonly<Record<string, number>>;
    readonly report: Readonly<Record<string, unknown>>;
    readonly reason: string | null;
  }) => void;
  readonly now?: () => string;
}

export interface AutoImportSummary {
  readonly scanId: string;
  readonly imported: number;
  readonly alreadyOwned: number;
  readonly refused: number;
  readonly catalogKeys: number;
  readonly refreshed: {
    readonly scanned: number;
    readonly written: number;
    readonly local: number;
    readonly online: number;
    readonly review: number;
    readonly missing: number;
    readonly skipped: number;
    readonly errors: number;
  };
}

function nowIso(deps: AutoImportDeps): string {
  return (deps.now ?? (() => new Date().toISOString()))();
}

function isMusicCatalogKey(catalogKey: string): boolean {
  try {
    return catalogIdentityOf(catalogKey).mediaType === "music";
  } catch {
    // Keys come from catalogKeyOf; a malformed one keeps the older prefix test.
    return catalogKey.startsWith("music:");
  }
}

function pageOf(
  deps: AutoImportDeps,
  scanId: string,
  query: LibraryScanQuery,
): LibraryScanPage | null {
  return (deps.page ?? getLibraryScanPage)(scanId, query);
}

/**
 * Import every adoptable row, then ask the metadata cache to fill in the new
 * subjects. The refresh is local-first: sidecar and embedded art are read from
 * the files, and an online provider only sees a subject that still needs it.
 */
export async function autoImportScan(
  scan: LibraryScan,
  request: LibraryScanRequest,
  deps: AutoImportDeps,
  options: { readonly allowPartial?: boolean; readonly refreshOnline?: boolean } = {},
): Promise<AutoImportSummary | null> {
  if (request.autoImport !== true) return null;
  if (scan.state !== SCAN_STATE.done && !(options.allowPartial === true && scan.state !== SCAN_STATE.running)) {
    return null;
  }

  // The scan's own write unit, as the operator resolved it: a scan reads
  // `scan_batch_size` through the effective settings, and this must read the same
  // number or the two disagree the moment somebody changes it.
  const batchSize = Math.min(
    effectiveSettings().library.scan_batch_size,
    CONFIG.list.maxLimit.default,
  );
  const keys = new Set<string>();
  let imported = 0;
  let alreadyOwned = 0;
  let refused = 0;
  let offset = 0;

  for (;;) {
    const page = pageOf(deps, scan.id, {
      action: "adopt",
      limit: batchSize,
      offset,
    });
    if (page === null || page.items.length === 0) break;

    const items = page.items
      .filter((item) => item.subject !== null)
      .map((item) => item.id);
    if (items.length > 0) {
      const result = await deps.adopt({
        scanId: scan.id,
        items,
        dryRun: false,
      });
      imported += result.counts.adopted;
      alreadyOwned += result.counts.alreadyOwned;
      refused += result.counts.refused;
      for (const outcome of result.items) {
        if (outcome.entry === null) continue;
        keys.add(
          catalogKeyOf(
            outcome.entry.mediaType,
            outcome.entry.subjectKind,
            outcome.entry.subjectId,
          ),
        );
      }
    }

    offset += page.items.length;
    if (page.items.length < batchSize) break;
  }

  const refresh = {
    scanned: 0,
    written: 0,
    local: 0,
    online: 0,
    review: 0,
    missing: 0,
    skipped: 0,
    errors: 0,
  };

  // Record the run and the event even when nothing was imported.
  //
  // Both used to sit behind `keys.size > 0`, so the one outcome a person most
  // needs to see — every matched row refused, because the bytes changed since
  // the scan or the root is read-only — left no run row and no event. The
  // summary reached `onFinished`, which discards it. "Record refusals as well as
  // successes" fails exactly when the outcome was all refusals.
  const startedAt = nowIso(deps);
  let reportError: string | null = null;
  if (keys.size > 0) {
    const refreshBatch =
      CONFIG.library.metadataRefreshLimit.max ?? CONFIG.library.metadataRefreshLimit.default;
    try {
      for (let subjectOffset = 0; ; ) {
        const report = await deps.refresh({
          dryRun: false,
          force: false,
          limit: refreshBatch,
          matchFloor: CONFIG.library.metadataMatchFloor.default,
          online: options.refreshOnline !== false,
          catalogKeys: [...keys],
          offset: subjectOffset,
        });
        refresh.scanned += report.scanned;
        refresh.written += report.written;
        refresh.local += report.local;
        refresh.online += report.online;
        refresh.review += report.review;
        refresh.missing += report.missing;
        refresh.skipped += report.skipped;
        refresh.errors += report.errors;
        if (report.scanned === 0) break;
        subjectOffset += report.scanned;
        if (report.scanned < refreshBatch) break;
      }
    } catch (error) {
      reportError = messageOf(error);
    }
  }
  const screenKeys = [...keys].filter((key) => !isMusicCatalogKey(key));
  if (screenKeys.length > 0 && reportError === null && deps.writeScreenMedia !== undefined) {
    try {
      await deps.writeScreenMedia({
        catalogKeys: screenKeys,
        actor: "core:library",
        at: nowIso(deps),
      });
    } catch (error) {
      loggerFor("library").warn("targeted screen metadata write failed", {
        scanId: scan.id,
        error: messageOf(error),
      });
    }
  }
  deps.recordRefreshRun?.({
    id: `metadata-auto-${randomUUID()}`,
    state:
      reportError === null
        ? METADATA_REFRESH_RUN_STATE.done
        : METADATA_REFRESH_RUN_STATE.failed,
    startedAt,
    finishedAt: nowIso(deps),
    scope: {
      automatic: true,
      scanId: scan.id,
      catalogKeys: keys.size,
      imported,
    },
    counts: refresh,
    report: { automatic: true },
    reason: reportError,
  });
  if (reportError !== null) {
    loggerFor("library").error("automatic metadata refresh failed", {
      scanId: scan.id,
      error: reportError,
    });
  }
  appendEvent({
    type: EVENT_TYPE.libraryAutoImportFinished,
    actor: "core:library",
    subjectKind: "library-scan",
    subjectId: scan.id,
    at: nowIso(deps),
    payload: {
      imported,
      alreadyOwned,
      refused,
      catalogKeys: keys.size,
      ...refresh,
    },
  });

  return {
    scanId: scan.id,
    imported,
    alreadyOwned,
    refused,
    catalogKeys: keys.size,
    refreshed: refresh,
  };
}
