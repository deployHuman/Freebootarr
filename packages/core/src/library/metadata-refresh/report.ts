/**
 * Report and event assembly for a metadata refresh run: the per-title items,
 * the progress updates, the counters they add up to and the completion event.
 */

import type { CatalogMetadataState } from "../catalog.js";
import { EVENT_TYPE } from "../../events/types.js";
import type { MetadataRefreshSubject } from "../metadata-refresh-facts.js";
import type {
  MetadataRefreshItem,
  MetadataRefreshProgress,
  MetadataRefreshReport,
  MetadataRefreshSource,
} from "./types.js";

/** The event appended when a metadata refresh run completes. */
export const LIBRARY_METADATA_REFRESHED_EVENT = EVENT_TYPE.libraryMetadataRefreshed;

export interface RefreshCounts {
  written: number;
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
}

export function createRefreshCounts(): RefreshCounts {
  return {
    written: 0,
    local: 0,
    online: 0,
    review: 0,
    missing: 0,
    skipped: 0,
    errors: 0,
  };
}

export function refreshSourceOf(
  review: boolean,
  state: CatalogMetadataState,
): MetadataRefreshSource {
  return review
    ? "review"
    : state === "local" || state === "partial"
      ? "local"
      : state === "online"
        ? "online"
        : "missing";
}

export function countRefreshOutcome(
  counts: RefreshCounts,
  source: MetadataRefreshSource,
): void {
  if (source === "local") counts.local += 1;
  else if (source === "online") counts.online += 1;
  else if (source === "review") counts.review += 1;
  else counts.missing += 1;
}

export function refreshItemOf(input: {
  readonly subject: MetadataRefreshSubject;
  readonly name: string;
  readonly source: MetadataRefreshSource;
  readonly state: CatalogMetadataState;
  readonly warnings: readonly string[];
}): MetadataRefreshItem {
  return {
    catalogKey: input.subject.catalogKey,
    mediaType: input.subject.mediaType,
    name: input.name,
    source: input.source,
    state: input.state,
    warnings: input.warnings,
  };
}

function progressSubjectOf(
  subject: MetadataRefreshSubject,
  name: string,
): MetadataRefreshProgress["subject"] {
  return {
    catalogKey: subject.catalogKey,
    mediaType: subject.mediaType,
    name,
  };
}

export function startProgress(input: {
  readonly processed: number;
  readonly total: number;
  readonly subject: MetadataRefreshSubject;
  readonly name: string;
}): MetadataRefreshProgress {
  return {
    phase: "start",
    processed: input.processed,
    total: input.total,
    subject: progressSubjectOf(input.subject, input.name),
  };
}

export function doneProgress(input: {
  readonly processed: number;
  readonly total: number;
  readonly subject: MetadataRefreshSubject;
  readonly name: string;
  readonly source: MetadataRefreshSource;
  readonly state: CatalogMetadataState;
  readonly warnings: readonly string[];
}): MetadataRefreshProgress {
  return {
    phase: "done",
    processed: input.processed,
    total: input.total,
    subject: progressSubjectOf(input.subject, input.name),
    source: input.source,
    state: input.state,
    warnings: input.warnings,
  };
}

export function refreshReportOf(input: {
  readonly dryRun: boolean;
  readonly items: readonly MetadataRefreshItem[];
  readonly counts: RefreshCounts;
}): MetadataRefreshReport {
  return {
    dryRun: input.dryRun,
    // What was visited, which is `items.length` even when an abort cut the walk
    // short. `subjects.length` would report the whole batch as read, and the
    // caller pages by this number.
    scanned: input.items.length,
    written: input.counts.written,
    local: input.counts.local,
    online: input.counts.online,
    review: input.counts.review,
    missing: input.counts.missing,
    skipped: input.counts.skipped,
    errors: input.counts.errors,
    items: input.items,
  };
}
