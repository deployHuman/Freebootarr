/**
 * Recovery: the copies Freebootarr keeps before it changes a library file, and
 * the one place that can put them back or prune expired ones.
 *
 * Two artifacts are covered:
 *
 * - tag-repair backups under `<root>/.held/tag-repair/` named by
 *   `library_tag_writes.backup_path`;
 * - upgrade holds under `<root>/.held/<relative target>/<mtime>-<size>`, the
 *   layout `plan.ts` writes.
 *
 * Listing is read-only and tolerates a missing `.held` tree. Restore and prune
 * default to a dry run; `dryRun: false` is the only thing that writes. Restore
 * never destroys the copy currently at the target: it moves it into `.held`
 * first (when the target exists), then moves the backup into place. Prune only
 * removes an expired copy whose library target still exists, so the crash window
 * where a hold is the only complete copy survives.
 */

export {
  RECOVERY_ACTION,
  RECOVERY_ACTION_OUTCOME,
  RECOVERY_KINDS,
  RECOVERY_RESTORE_OUTCOME,
  RecoveryError,
} from "./types.js";
export type {
  RecoveryAction,
  RecoveryChange,
  RecoveryActionOutcome,
  RecoveryActionType,
  RecoveryItem,
  RecoveryKind,
  RecoveryListOptions,
  RecoveryListResponse,
  RecoveryPruneEntry,
  RecoveryPruneReason,
  RecoveryPruneRequest,
  RecoveryPruneResponse,
  RecoveryRestoreRequest,
  RecoveryRestoreOutcome,
  RecoveryRestoreResponse,
} from "./types.js";
export { recoveryRetentionDays } from "./shared.js";
export { listRecovery } from "./list.js";
export { restoreRecovery } from "./restore.js";
export { pruneRecovery } from "./prune.js";
