/**
 * Shared constants, wire shapes and display helpers for the metadata tool.
 *
 * Every label and bound the refresh and write views render lives here so the
 * panels and the action hooks cannot drift apart.
 */

import type { CatalogMetadataState, MetadataRefreshReport } from "../../../lib/types";

export const STATES: readonly CatalogMetadataState[] = [
  "local",
  "online",
  "partial",
  "stale",
  "missing",
  "review",
];

export const METADATA_PATH = "/api/library/metadata";
export const METADATA_REFRESH_PATH = `${METADATA_PATH}/refresh`;
export const METADATA_WRITE_PATH = `${METADATA_PATH}/write`;
export const SETTINGS_METADATA_HREF = "/settings?scope=shared&category=metadata";
export const metadataWriteUndoPath = (runId: string): string =>
  `${METADATA_WRITE_PATH}/${encodeURIComponent(runId)}/undo`;

export const ACTIVE_REFRESH_POLL_MS = 1_000;
export const IDLE_REFRESH_POLL_MS = 5_000;
export const ELAPSED_TICK_MS = 500;

export const TITLE_WORDS = { one: "title", many: "titles" } as const;
export const FILE_WORDS = { one: "file", many: "files" } as const;
export const RECORD_WORDS = { one: "catalog record", many: "catalog records" } as const;
export const REFRESH_STATUS = { lookingUp: "Looking up", checked: "Checked" } as const;
export const PROGRESS_LABELS = {
  request: "Metadata refresh progress",
  active: "Active metadata refresh progress",
} as const;
export const ACTIVE_REFRESH_ORIGIN = {
  job: "Background job",
  request: "Refresh in another tab",
} as const;
export const WRITE_PHASE_LABEL = "Writing NFO and artwork";
export const WRITE_SWITCH_OFF =
  "NFO and artwork files were not written because library.write_metadata is off. The catalog data above is saved and ready when the switch is turned on.";

export interface RefreshSubject {
  catalogKey: string;
  mediaType: string;
  name: string;
}

export interface RefreshCounts {
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
}

export interface RefreshWriteProgress {
  scanned: number;
  written: number;
  skipped: number;
  refused: number;
  failed: number;
  pages: number;
}

export interface WriteCounts {
  written: number;
  skipped: number;
  refused: number;
  failed: number;
}

export interface RefreshProgressView {
  id: string | null;
  phase: "starting" | "start" | "done" | "finished";
  done: number;
  total: number;
  catalogTotal: number;
  truncated: boolean;
  current: RefreshSubject | null;
  source: string | null;
  state: string | null;
  counts: RefreshCounts;
  writing: RefreshWriteProgress | null;
  startedAt: number;
}

export type RefreshOutcomeKey = keyof RefreshCounts;


export const OUTCOME_LABELS: Record<RefreshOutcomeKey, string> = {
  local: "local metadata",
  online: "online match",
  review: "needs review",
  missing: "no match",
  skipped: "already up to date",
  errors: "errors",
};

const OUTCOME_SENTENCE: Record<RefreshOutcomeKey, string> = {
  skipped: "already up to date",
  local: "used local metadata",
  online: "matched online",
  review: "need review",
  missing: "had no match",
  errors: "errored",
};

export const OUTCOME_ORDER: readonly RefreshOutcomeKey[] = [
  "skipped",
  "local",
  "online",
  "review",
  "missing",
  "errors",
];

export const WRITE_CHIP_ORDER: readonly (keyof WriteCounts)[] = [
  "written",
  "skipped",
  "refused",
  "failed",
];

export function emptyRefreshCounts(): RefreshCounts {
  return { local: 0, online: 0, review: 0, missing: 0, skipped: 0, errors: 0 };
}

export function mediaKindLabel(mediaType: string): string {
  if (mediaType === "movie") return "movie";
  if (mediaType === "tv") return "TV series";
  if (mediaType === "music") return "music release";
  return mediaType;
}

export function outcomeText(source: string | null, state: string | null): string | null {
  if (source === "local") return OUTCOME_LABELS.local;
  if (source === "online") return OUTCOME_LABELS.online;
  if (source === "review") return OUTCOME_LABELS.review;
  if (source === "missing") return OUTCOME_LABELS.missing;
  if (source === "skipped") return OUTCOME_LABELS.skipped;
  if (source === "error") return "error";
  return state;
}

export function capitalize(text: string): string {
  return text.length === 0 ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function countText(count: number, words: { one: string; many: string }): string {
  return `${count} ${count === 1 ? words.one : words.many}`;
}

export function titlesWord(count: number): string {
  return count === 1 ? TITLE_WORDS.one : TITLE_WORDS.many;
}

export function countsOfReport(report: MetadataRefreshReport): RefreshCounts {
  return {
    local: report.local,
    online: report.online,
    review: report.review,
    missing: report.missing,
    skipped: report.skipped,
    errors: report.errors,
  };
}

export function outcomeEntries(counts: RefreshCounts): { key: RefreshOutcomeKey; value: number }[] {
  return OUTCOME_ORDER.filter((key) => counts[key] > 0).map((key) => ({
    key,
    value: counts[key],
  }));
}

export function outcomeSentence(report: MetadataRefreshReport): string {
  if (report.scanned === 0) return "No titles were checked.";
  const parts = OUTCOME_ORDER.filter((key) => report[key] > 0).map(
    (key) => `${report[key]} ${OUTCOME_SENTENCE[key]}`,
  );
  return `Checked ${countText(report.scanned, TITLE_WORDS)}: ${parts.join(", ") || "nothing to change"}.`;
}

export function progressNumbers(done: number, total: number) {
  const normalizedTotal = Math.max(0, total);
  const normalizedDone = normalizedTotal > 0 ? Math.min(done, normalizedTotal) : done;
  const percent =
    normalizedTotal > 0 ? Math.round((normalizedDone / normalizedTotal) * 100) : 0;
  return { total: normalizedTotal, done: normalizedDone, percent };
}
