/**
 * The result shape and outcome accounting of one music enrichment pass.
 *
 * The reports, counts and statuses an album attempt produces are shaped here:
 * no provider is called and nothing is written. `music-enrich.ts` owns the
 * orchestration and re-exports the public names.
 */

import { OPERATION_ACTION, OPERATION_OUTCOME } from "../domain.js";
import type { ProviderBlockReason } from "../persist/provider-blocks.js";
import type { MetadataArtifactWriteResult } from "./metadata-write.js";
import type { MusicTagWriteResult } from "./tag-repair.js";

export const MUSIC_ENRICH_STATUS = Object.freeze({
  preview: "preview",
  done: "done",
  review: "review",
  skipped: "skipped",
  failed: "failed",
} as const);
export type MusicEnrichStatus = (typeof MUSIC_ENRICH_STATUS)[keyof typeof MUSIC_ENRICH_STATUS];

export const MUSIC_ENRICH_SKIP_CODE = Object.freeze({
  metadataWritesDisabled: "metadata-writes-disabled",
  artworkMissing: "artwork-missing",
  unsupportedArtwork: "unsupported-artwork",
} as const);

export const METADATA_WRITES_OFF_MESSAGE = "library.write_metadata is off";
export const ARTWORK_MISSING_MESSAGE = "Cover Art Archive has no front image for this release";
const IGNORED_TAG_REFUSALS = new Set(["tags-disabled"]);
const IGNORED_ARTIFACT_REFUSALS = new Set(["metadata-writes-disabled", "artwork-missing"]);

export interface MusicEnrichFileReport {
  readonly path: string;
  readonly matchedTrack: { readonly disc: number; readonly track: number; readonly title: string } | null;
  readonly tag: MusicTagWriteResult | null;
}

export interface MusicEnrichArtifactReport {
  readonly kind: "nfo" | "json" | "cover";
  readonly targetPath: string | null;
  readonly result: MetadataArtifactWriteResult;
}

export interface MusicEnrichReviewCandidate {
  readonly releaseId: string;
  readonly title: string;
  readonly artist: string;
  readonly date: string | null;
  readonly trackCount: number;
  readonly score: number;
}

export interface MusicEnrichCounts {
  readonly files: number;
  readonly matched: number;
  readonly tagsPlanned: number;
  readonly tagsWritten: number;
  readonly tagsSkipped: number;
  readonly tagsRefused: number;
  readonly tagsFailed: number;
  readonly artifactsWritten: number;
  readonly artifactsPlanned: number;
  readonly artifactsSkipped: number;
  readonly artifactsRefused: number;
  readonly artifactsFailed: number;
}

export function emptyMusicEnrichCounts(): MusicEnrichCounts {
  return {
    files: 0,
    matched: 0,
    tagsPlanned: 0,
    tagsWritten: 0,
    tagsSkipped: 0,
    tagsRefused: 0,
    tagsFailed: 0,
    artifactsWritten: 0,
    artifactsPlanned: 0,
    artifactsSkipped: 0,
    artifactsRefused: 0,
    artifactsFailed: 0,
  };
}

export interface MusicEnrichResult {
  readonly status: MusicEnrichStatus;
  readonly reason: string | null;
  /** A provider refusal other than a missing/unsupported answer: retry later. */
  readonly retryable?: boolean;
  /** How the provider refused the transport, or null when it answered. */
  readonly outage?: ProviderBlockReason | null;
  readonly catalogKey: string;
  readonly release: {
    readonly id: string;
    readonly title: string;
    readonly artist: string;
    readonly date: string | null;
    readonly trackCount: number;
  } | null;
  readonly releaseMbid: string | null;
  readonly albumDirectory: string | null;
  readonly files: readonly MusicEnrichFileReport[];
  readonly artifacts: readonly MusicEnrichArtifactReport[];
  readonly counts: MusicEnrichCounts;
  readonly candidates?: readonly MusicEnrichReviewCandidate[];
  readonly note?: string | null;
}

/** The JSON detail stored on a `music_enrichment` row for one album attempt. */
export function musicEnrichDetail(result: MusicEnrichResult): Record<string, unknown> {
  return {
    reason: result.reason,
    release: result.release,
    counts: result.counts,
    note: result.note ?? null,
    candidates: result.candidates ?? null,
    files: result.files.map((file) => ({
      path: file.path,
      matched: file.matchedTrack,
      tag:
        file.tag === null
          ? null
          : {
              outcome: file.tag.outcome,
              code: file.tag.code,
              message: file.tag.message,
              backupPath: file.tag.backupPath,
              changes: file.tag.changes,
            },
    })),
    artifacts: result.artifacts.map((artifact) => ({
      kind: artifact.kind,
      targetPath: artifact.targetPath,
      outcome: artifact.result.outcome,
      code: artifact.result.code,
      message: artifact.result.message,
      backupPath: artifact.result.backupPath,
      bytes: artifact.result.bytes,
    })),
  };
}

export function countsOf(
  files: readonly MusicEnrichFileReport[],
  artifacts: readonly MusicEnrichArtifactReport[],
): MusicEnrichResult["counts"] {
  let tagsPlanned = 0;
  let tagsWritten = 0;
  let tagsSkipped = 0;
  let tagsRefused = 0;
  let tagsFailed = 0;
  let artifactsWritten = 0;
  let artifactsPlanned = 0;
  let artifactsSkipped = 0;
  let artifactsRefused = 0;
  let artifactsFailed = 0;
  for (const file of files) {
    const outcome = file.tag?.outcome;
    if (outcome === OPERATION_OUTCOME.planned) tagsPlanned += 1;
    else if (outcome === OPERATION_OUTCOME.written) tagsWritten += 1;
    else if (outcome === OPERATION_OUTCOME.skipped) tagsSkipped += 1;
    else if (outcome === OPERATION_OUTCOME.refused) tagsRefused += 1;
    else if (outcome === OPERATION_OUTCOME.failed) tagsFailed += 1;
  }
  for (const artifact of artifacts) {
    if (artifact.result.outcome === OPERATION_OUTCOME.written) artifactsWritten += 1;
    else if (artifact.result.outcome === OPERATION_OUTCOME.planned) artifactsPlanned += 1;
    else if (artifact.result.outcome === OPERATION_OUTCOME.skipped) artifactsSkipped += 1;
    else if (artifact.result.outcome === OPERATION_OUTCOME.refused) artifactsRefused += 1;
    else if (artifact.result.outcome === OPERATION_OUTCOME.failed) artifactsFailed += 1;
  }
  return {
    files: files.length,
    matched: files.filter((file) => file.matchedTrack !== null).length,
    tagsPlanned,
    tagsWritten,
    tagsSkipped,
    tagsRefused,
    tagsFailed,
    artifactsWritten,
    artifactsPlanned,
    artifactsSkipped,
    artifactsRefused,
    artifactsFailed,
  };
}

export function refusalReason(
  label: string,
  items: readonly { readonly code: string | null; readonly outcome: string }[],
  ignored: ReadonlySet<string>,
): string | null {
  const refused = items.filter(
    (item) =>
      (item.outcome === OPERATION_OUTCOME.refused || item.outcome === OPERATION_OUTCOME.failed) &&
      (item.code === null || !ignored.has(item.code)),
  );
  if (refused.length === 0) return null;
  const codes = [...new Set(refused.map((item) => item.code ?? "unknown"))].join(", ");
  return `${refused.length} ${label} refused (${codes})`;
}

export function musicEnrichAttentionReason(
  files: readonly MusicEnrichFileReport[],
  artifacts: readonly MusicEnrichArtifactReport[],
): string | null {
  const parts = [
    refusalReason(
      "tag file(s)",
      files.flatMap((file) => (file.tag === null ? [] : [{ code: file.tag.code, outcome: file.tag.outcome }])),
      IGNORED_TAG_REFUSALS,
    ),
    refusalReason(
      "sidecar(s)",
      artifacts.map((artifact) => ({ code: artifact.result.code, outcome: artifact.result.outcome })),
      IGNORED_ARTIFACT_REFUSALS,
    ),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join("; ");
}

export function finishResult(
  input: { readonly catalogKey: string },
  base: Pick<MusicEnrichResult, "status" | "reason" | "release" | "releaseMbid" | "albumDirectory">,
  files: readonly MusicEnrichFileReport[],
  artifacts: readonly MusicEnrichArtifactReport[],
  extra: Partial<MusicEnrichResult> = {},
): MusicEnrichResult {
  return {
    ...base,
    catalogKey: input.catalogKey,
    files,
    artifacts,
    counts: countsOf(files, artifacts),
    ...extra,
  };
}

export function sidecarSkip(
  code: string,
  message: string,
): MetadataArtifactWriteResult {
  return {
    action: OPERATION_ACTION.refuse,
    outcome: OPERATION_OUTCOME.refused,
    code,
    message,
    bytes: null,
    sha256: null,
    backupPath: null,
    replacesExisting: false,
  };
}
