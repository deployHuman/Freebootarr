/** Manifest parsing and archive path validation. */

import { BYTES_PER_MB, CONFIG } from "../../config/index.js";
import { isRecord } from "../../json.js";
import { LATEST_VERSION } from "../../migrations.js";
import {
  BackupStateError,
  INTERNAL_PREFIX,
  MAX_ARCHIVE_PATH_LENGTH,
  STATE_PAYLOAD_FORMAT,
  STATE_PAYLOAD_VERSION,
  type StateArchiveFileEntry,
  type StateArchiveManifest,
} from "./types.js";

export function validateArchivePath(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_ARCHIVE_PATH_LENGTH ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.startsWith("/")
  ) {
    throw new BackupStateError("invalid", `${label} must be a relative path inside the state directory`);
  }
  const segments = value.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new BackupStateError("invalid", `${label} contains an unsafe path segment`);
    }
    if (segment.startsWith(INTERNAL_PREFIX)) {
      throw new BackupStateError("invalid", `${label} uses a reserved internal path`);
    }
  }
  if (
    value === "app.db-wal" ||
    value === "app.db-shm" ||
    value === "app.db-journal" ||
    value.startsWith("app.db.bak-")
  ) {
    throw new BackupStateError("invalid", `${label} is a SQLite sidecar or old backup, not restorable state`);
  }
  return value;
}

export function stringList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new BackupStateError("invalid", `${label} must be an array of strings`);
  }
  return [...(value as string[])];
}

export function parseManifestLine(line: Buffer): StateArchiveManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.toString("utf8")) as unknown;
  } catch {
    throw new BackupStateError("invalid", "the state archive manifest is not valid JSON");
  }
  if (!isRecord(parsed)) throw new BackupStateError("invalid", "the state archive manifest must be an object");
  if (parsed.format !== STATE_PAYLOAD_FORMAT) {
    throw new BackupStateError("invalid", "the state archive manifest has an unexpected format");
  }
  if (typeof parsed.version !== "number" || !Number.isInteger(parsed.version) || parsed.version < 1) {
    throw new BackupStateError("invalid", "the state archive manifest version is invalid");
  }
  if (parsed.version > STATE_PAYLOAD_VERSION) {
    throw new BackupStateError(
      "unsupported-version",
      `the state archive was written by a newer build (${parsed.version}); this build reads ${STATE_PAYLOAD_VERSION}`,
    );
  }
  if (typeof parsed.createdAt !== "string" || parsed.createdAt.length === 0) {
    throw new BackupStateError("invalid", "the state archive manifest has no creation time");
  }
  if (
    typeof parsed.schemaVersion !== "number" ||
    !Number.isInteger(parsed.schemaVersion) ||
    parsed.schemaVersion < 0
  ) {
    throw new BackupStateError("invalid", "the state archive manifest has an invalid schema version");
  }
  if (parsed.schemaVersion > LATEST_VERSION) {
    throw new BackupStateError(
      "unsupported-version",
      `the backup database schema is v${parsed.schemaVersion}, newer than this build's v${LATEST_VERSION}`,
    );
  }
  if (!Array.isArray(parsed.files)) {
    throw new BackupStateError("invalid", "the state archive manifest has no file list");
  }
  const maxFiles = CONFIG.backup.maxRestoreFiles.default;
  if (parsed.files.length > maxFiles) {
    throw new BackupStateError(
      "too-large",
      `the state archive declares ${parsed.files.length} files; the bound is ${maxFiles}`,
    );
  }
  const maxUncompressed = CONFIG.backup.maxRestoreUncompressedMb.default * BYTES_PER_MB;
  const files: StateArchiveFileEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const [index, entry] of parsed.files.entries()) {
    if (!isRecord(entry)) {
      throw new BackupStateError("invalid", `files[${index}] must be an object`);
    }
    const filePath = validateArchivePath(entry.path, `files[${index}].path`);
    if (seen.has(filePath)) {
      throw new BackupStateError("invalid", `files[${index}].path repeats ${filePath}`);
    }
    seen.add(filePath);
    const size = entry.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0) {
      throw new BackupStateError("invalid", `files[${index}].size must be a non-negative integer`);
    }
    total += size;
    if (total > maxUncompressed) {
      throw new BackupStateError(
        "too-large",
        `the state archive declares more than ${maxUncompressed} uncompressed bytes`,
      );
    }
    const mode = entry.mode;
    if (typeof mode !== "number" || !Number.isInteger(mode) || mode < 0 || mode > 0o777) {
      throw new BackupStateError("invalid", `files[${index}].mode must be a permission mask`);
    }
    const mtimeMs = entry.mtimeMs;
    if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs) || mtimeMs < 0) {
      throw new BackupStateError("invalid", `files[${index}].mtimeMs must be a finite timestamp`);
    }
    files.push({ path: filePath, size, mode, mtimeMs });
  }
  if (!seen.has("app.db")) {
    throw new BackupStateError("invalid", "the state archive manifest does not include app.db");
  }
  return {
    format: STATE_PAYLOAD_FORMAT,
    version: STATE_PAYLOAD_VERSION,
    createdAt: parsed.createdAt,
    schemaVersion: parsed.schemaVersion,
    files,
    omitted: stringList(parsed.omitted, "omitted"),
    environmentNotes: stringList(parsed.environmentNotes, "environmentNotes"),
    notes: stringList(parsed.notes, "notes"),
  };
}
