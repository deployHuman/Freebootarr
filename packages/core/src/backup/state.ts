/**
 * Encrypted full-state archive: a consistent SQLite snapshot plus the state
 * directory's files (secrets key, definitions, plugins, jobs, wanted, logs). Library media and cached artwork are not included.
 *
 * The archive is streamed:
 *   header line (JSON, bound as GCM AAD)
 *   gzip(manifest line + concatenated file bytes), AES-256-GCM encrypted
 *   trailing 16-byte GCM tag
 *
 * Restore never swaps a live database. It validates and stages the archive,
 * then the next server start moves the staged state into place before running
 * migrations.
 *
 * This module is the public barrel; the implementation lives under `./state/`.
 */

export {
  BackupStateError,
  STATE_PAYLOAD_FORMAT,
  STATE_PAYLOAD_VERSION,
  type BackupStateErrorCode,
  type PendingRestoreApply,
  type StateArchiveExport,
  type StateArchiveFileEntry,
  type StateArchiveManifest,
  type StateArchiveOptions,
  type StateArchiveSummary,
  type StateRestoreResult,
} from "./state/types.js";
export { exportStateArchive } from "./state/export.js";
export { restoreStateArchive } from "./state/restore.js";
export { applyPendingStateRestoreSync } from "./state/pending.js";
