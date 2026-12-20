/**
 * Dashboard-side mirror of the music enrichment queue status vocabulary.
 *
 * The status labels and badge tones appear on the queue panel, the needs
 * attention list and a music title page; naming them once keeps those views
 * consistent.
 */

import type { MusicEnrichmentStatusView } from "./types";

export const MUSIC_ENRICHMENT_STATUS = {
  pending: "pending",
  running: "running",
  review: "review",
  done: "done",
  failed: "failed",
  skipped: "skipped",
} as const satisfies Record<MusicEnrichmentStatusView, MusicEnrichmentStatusView>;

export const MUSIC_ENRICHMENT_STATUS_ORDER: readonly MusicEnrichmentStatusView[] = [
  MUSIC_ENRICHMENT_STATUS.pending,
  MUSIC_ENRICHMENT_STATUS.running,
  MUSIC_ENRICHMENT_STATUS.review,
  MUSIC_ENRICHMENT_STATUS.done,
  MUSIC_ENRICHMENT_STATUS.failed,
  MUSIC_ENRICHMENT_STATUS.skipped,
];

export const MUSIC_ENRICHMENT_STATUS_LABEL: Readonly<Record<MusicEnrichmentStatusView, string>> = {
  [MUSIC_ENRICHMENT_STATUS.pending]: "queued",
  [MUSIC_ENRICHMENT_STATUS.running]: "running",
  [MUSIC_ENRICHMENT_STATUS.review]: "needs attention",
  [MUSIC_ENRICHMENT_STATUS.done]: "done",
  [MUSIC_ENRICHMENT_STATUS.failed]: "failed",
  [MUSIC_ENRICHMENT_STATUS.skipped]: "skipped",
};

export const MUSIC_ENRICHMENT_STATUS_TONE: Readonly<Record<MusicEnrichmentStatusView, string>> = {
  [MUSIC_ENRICHMENT_STATUS.pending]: "deferred",
  [MUSIC_ENRICHMENT_STATUS.running]: "deferred",
  [MUSIC_ENRICHMENT_STATUS.review]: "deferred",
  [MUSIC_ENRICHMENT_STATUS.done]: "approved",
  [MUSIC_ENRICHMENT_STATUS.failed]: "rejected",
  [MUSIC_ENRICHMENT_STATUS.skipped]: "neutral",
};
