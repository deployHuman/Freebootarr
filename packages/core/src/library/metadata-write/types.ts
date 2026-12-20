/**
 * Public and shared types for the library metadata writer.
 *
 * The refusal and error vocabularies live here so every writer unit — the
 * target probes, the planner, the artifact path, the run loop and the undo —
 * agrees on one surface without importing each other.
 */

import type { Stats } from "node:fs";

import { EVENT_TYPE } from "../../events/types.js";
import {
  OPERATION_ACTION,
  OPERATION_OUTCOME,
  UNDO_OUTCOME,
  type MediaType,
  type OperationAction,
  type OperationOutcome,
  type UndoOutcome,
} from "../../domain.js";
import type {
  ArtworkRef,
  CatalogGroup,
  SubjectMetadataRecord,
} from "../catalog.js";
import type { MetadataWriteAlias } from "../metadata-nfo.js";

export const METADATA_WRITTEN_EVENT = EVENT_TYPE.libraryMetadataWritten;

export const METADATA_WRITE_REFUSALS = [
  "no-root",
  "outside-root",
  "read-only-root",
  "no-file",
  "missing-metadata",
  "unreadable",
  "not-regular",
  "changed-since-preview",
  "backup-failed",
  "write-failed",
  "missing-details",
  "missing-episode-metadata",
  "unsupported-artwork",
  "local-art-kept",
  "undo-missing",
  "undo-changed",
  "undo-backup-missing",
] as const;
export type MetadataWriteRefusalCode = (typeof METADATA_WRITE_REFUSALS)[number];

export const METADATA_WRITE_ERROR_CODE = Object.freeze({
  metadataWritesDisabled: "metadata-writes-disabled",
  confirmRequired: "confirm-required",
  runNotFound: "run-not-found",
} as const);
export type MetadataWriteErrorCode =
  (typeof METADATA_WRITE_ERROR_CODE)[keyof typeof METADATA_WRITE_ERROR_CODE];

export class MetadataWriteError extends Error {
  readonly code: MetadataWriteErrorCode;

  constructor(code: MetadataWriteErrorCode, message: string) {
    super(message);
    this.name = "MetadataWriteError";
    this.code = code;
  }
}

export interface MetadataWriteCachedArtwork {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export interface MetadataWriteDeps {
  groups(mediaType?: MediaType): readonly CatalogGroup[];
  metadata(catalogKey: string): SubjectMetadataRecord | null;
  aliases(catalogKey: string): readonly MetadataWriteAlias[];
  files(group: CatalogGroup): readonly string[];
  root(mediaType: MediaType): string;
  artwork?(this: void, ref: ArtworkRef): Promise<MetadataWriteCachedArtwork | null>;
  now?(): string;
}

export interface MetadataWriteOptions {
  readonly dryRun?: boolean | undefined;
  readonly confirm?: boolean | undefined;
  readonly mediaType?: MediaType | undefined;
  readonly catalogKeys?: readonly string[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly includeArtwork?: boolean | undefined;
  readonly actor?: string | undefined;
}

export const METADATA_WRITE_KINDS = [
  "nfo",
  "json",
  "poster",
  "backdrop",
  "cover",
  "logo",
  "banner",
  "landscape",
  "clearart",
  "discart",
  "season-poster",
  "actor",
] as const;
export type MetadataWriteKind = (typeof METADATA_WRITE_KINDS)[number];

/** What a plan may do to one target. Shared by items, planned ops and artifacts. */
export const METADATA_WRITE_ACTION = OPERATION_ACTION;
export type MetadataWriteAction = OperationAction;

/** Terminal status of one planned target in a run or artifact report. */
export const METADATA_WRITE_OUTCOME = OPERATION_OUTCOME;
export type MetadataWriteOutcome = OperationOutcome;

/** Terminal status of one journal row during an undo. */
export const METADATA_WRITE_UNDO_OUTCOME = UNDO_OUTCOME;
export type MetadataWriteUndoOutcome = UndoOutcome;

export interface MetadataWriteItem {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly name: string;
  readonly kind: MetadataWriteKind;
  readonly targetPath: string;
  readonly action: MetadataWriteAction;
  readonly outcome: MetadataWriteOutcome;
  readonly code: string | null;
  readonly message: string | null;
  readonly bytes: number | null;
  readonly backupPath: string | null;
  readonly replacesExisting: boolean;
}

export interface MetadataWriteReport {
  readonly runId: string | null;
  readonly dryRun: boolean;
  readonly writeMetadata: boolean;
  readonly includeArtwork: boolean;
  readonly scanned: number;
  readonly matched: number;
  readonly planned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
  readonly complete: boolean;
  readonly nextOffset: number | null;
  readonly items: readonly MetadataWriteItem[];
}

export interface MetadataWriteUndoStep {
  readonly writeId: number;
  readonly catalogKey: string;
  readonly kind: MetadataWriteKind;
  readonly targetPath: string;
  readonly backupPath: string | null;
  readonly outcome: MetadataWriteUndoOutcome;
  readonly reason: string | null;
}

export interface MetadataWriteUndoReport {
  readonly runId: string;
  readonly dryRun: boolean;
  readonly steps: readonly MetadataWriteUndoStep[];
  readonly counts: {
    readonly undone: number;
    readonly refused: number;
    readonly failed: number;
  };
}

export interface MetadataArtifactWriteInput {
  readonly runId: string;
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly kind: MetadataWriteKind;
  readonly root: string;
  readonly targetPath: string;
  readonly bytes: Uint8Array;
  readonly subjectKind?: string | null;
  readonly subjectId?: string | null;
  readonly actor: string;
  readonly at: string;
  readonly dryRun: boolean;
}

export interface MetadataArtifactWriteResult {
  readonly action: MetadataWriteAction;
  readonly outcome: MetadataWriteOutcome;
  readonly code: string | null;
  readonly message: string | null;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly backupPath: string | null;
  readonly replacesExisting: boolean;
}

export interface TargetState {
  readonly exists: boolean;
  readonly regular: boolean;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly stat: Stats | null;
}

export interface ResolvedRoot {
  readonly real: string;
  readonly writable: boolean;
}

export interface PlannedOp {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly name: string;
  readonly kind: MetadataWriteKind;
  readonly targetPath: string;
  readonly root: string;
  readonly action: MetadataWriteAction;
  readonly code: MetadataWriteRefusalCode | "no-changes" | "artwork-not-cached" | null;
  readonly message: string | null;
  readonly bytes: Uint8Array | null;
  readonly sha256: string | null;
  readonly before: TargetState | null;
  readonly replacesExisting: boolean;
}

export type PlannedOpBase = Omit<
  PlannedOp,
  "action" | "code" | "message" | "bytes" | "sha256" | "before" | "replacesExisting"
>;

export interface ArtworkSlot {
  readonly kind: MetadataWriteKind;
  readonly bases: readonly string[];
  readonly ref: ArtworkRef | null;
  readonly season?: number;
  readonly directory?: string;
}

export interface SubjectPlanInput {
  readonly group: CatalogGroup;
  readonly catalogKey: string;
  readonly metadata: SubjectMetadataRecord | null;
  readonly aliases: readonly MetadataWriteAlias[];
  readonly files: readonly string[];
  readonly configuredRoot: string;
  readonly includeArtwork: boolean;
  readonly dryRun: boolean;
  readonly readArtwork: (ref: ArtworkRef) => Promise<MetadataWriteCachedArtwork | null>;
}
