/**
 * The maintenance job handlers: event retention and recovery-copy cleanup.
 */

import {
  EVENT_PRUNE_SCOPE,
  maintainDatabase,
  pruneEvents,
  pruneRecovery,
  type JobContext,
  type JobHandler,
} from "@freebootarr/core";

export interface EventRetentionSummary {
  readonly wired: true;
  readonly retentionDays: number;
  readonly matched: number;
  readonly deleted: number;
  readonly remaining: number;
  readonly historyDeleted: Record<string, number>;
}

/**
 * The Event retention job. It applies `events.retention_days` to the event
 * stream only; operational history has an independent window.
 */
export function createEventRetentionHandler(): JobHandler {
  return async (context: JobContext): Promise<EventRetentionSummary> => {
    if (context.signal.aborted) throw new Error("event retention aborted before prune");
    const result = pruneEvents({
      scope: EVENT_PRUNE_SCOPE.retention,
      dryRun: false,
      actor: "job:events-retention",
      now: context.now,
    });
    const historyDeleted = maintainDatabase(context.now);
    if (result.deleted > 0 || Object.values(historyDeleted).some(count => count > 0)) {
      context.log.info("events and operational history pruned", {
        deleted: result.deleted,
        remaining: result.remaining,
        historyDeleted,
        retentionDays: result.retentionDays,
      });
    }
    return {
      wired: true,
      retentionDays: result.retentionDays,
      matched: result.matched,
      deleted: result.deleted,
      remaining: result.remaining,
      historyDeleted,
    };
  };
}

export interface RecoveryCleanupSummary {
  readonly wired: true;
  readonly removed: number;
  readonly kept: number;
  readonly refused: number;
  readonly bytesFreed: number;
}

/**
 * The Cleanup job's recovery pass. It applies the configured retention to
 * tag-repair backups and upgrade holds, never removing a copy whose library
 * target is missing; `0` days keeps every copy. The service writes the audit
 * rows and the `recovery.pruned` event itself.
 */
export function createRecoveryCleanupHandler(): JobHandler {
  return async (context: JobContext): Promise<RecoveryCleanupSummary> => {
    if (context.signal.aborted) throw new Error("recovery cleanup aborted before prune");
    const result = await pruneRecovery({ dryRun: false, actor: "job:cleanup", now: context.now });
    if (result.removed.length > 0 || result.refused.length > 0) {
      context.log.info("recovery copies pruned", {
        removed: result.removed.length,
        kept: result.kept.length,
        refused: result.refused.length,
        bytesFreed: result.bytesFreed,
      });
    }
    return {
      wired: true,
      removed: result.removed.length,
      kept: result.kept.length,
      refused: result.refused.length,
      bytesFreed: result.bytesFreed,
    };
  };
}

