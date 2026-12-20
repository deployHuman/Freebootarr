/** Shared constants, shapes and error type for the encrypted full-state archive. */

import type { Readable } from "node:stream";
import type { StateArchiveHeader } from "../crypto.js";

export const STATE_PAYLOAD_FORMAT = "freebootarr.state.payload";
export const STATE_PAYLOAD_VERSION = 1;
export const STATE_PENDING_FORMAT = "freebootarr.state.pending";

export const INTERNAL_PREFIX = ".freebootarr-";
export const PENDING_DIR = ".freebootarr-restore-pending";
export const APPLYING_DIR = ".freebootarr-restore-applying";
export const PREVIOUS_DIR = ".freebootarr-restore-previous";
export const UPLOAD_PREFIX = ".freebootarr-restore-upload-";
export const RESTORE_SUMMARY_FILE = "summary.json";
export const PREVIOUS_READY_FILE = ".previous-ready";
export const MAX_HEADER_BYTES = 64 * 1024;
export const MAX_ARCHIVE_PATH_LENGTH = 512;
export const COPY_CHUNK_BYTES = 64 * 1024;

export interface StateArchiveFileEntry {
  readonly path: string;
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
}

export interface StateArchiveManifest {
  readonly format: typeof STATE_PAYLOAD_FORMAT;
  readonly version: typeof STATE_PAYLOAD_VERSION;
  readonly createdAt: string;
  readonly schemaVersion: number;
  readonly files: readonly StateArchiveFileEntry[];
  readonly omitted: readonly string[];
  readonly environmentNotes: readonly string[];
  readonly notes: readonly string[];
}

export interface StateArchiveSummary {
  readonly createdAt: string;
  readonly schemaVersion: number;
  readonly files: number;
  readonly bytes: number;
  readonly omitted: readonly string[];
  readonly environmentNotes: readonly string[];
  readonly notes: readonly string[];
}

export type BackupStateErrorCode =
  | "invalid"
  | "too-large"
  | "unsupported-version"
  | "restore-pending"
  | "corrupt-database"
  | "io";

export class BackupStateError extends Error {
  readonly code: BackupStateErrorCode;

  constructor(code: BackupStateErrorCode, message: string) {
    super(message);
    this.name = "BackupStateError";
    this.code = code;
  }
}

export interface StateArchiveExport {
  readonly stream: Readable;
  readonly header: StateArchiveHeader;
  readonly summary: StateArchiveSummary;
}

export interface StateRestoreResult {
  readonly dryRun: boolean;
  readonly summary: StateArchiveSummary;
  readonly staged: boolean;
  readonly restartRequired: boolean;
}

export interface PendingRestoreApply {
  readonly applied: true;
  readonly stateDir: string;
  readonly restoredAt: string;
  readonly summary: StateArchiveSummary | null;
}

export interface StateArchiveOptions {
  readonly stateDir?: string;
  readonly artworkDir?: string;
  readonly now?: Date;
}
