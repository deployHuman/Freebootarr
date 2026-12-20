/** Previewed prune of expired recovery copies whose library target still exists. */

import { promises as fs } from "node:fs";
import path from "node:path";

import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { isMissing, messageOf } from "../errors.js";
import { isWithinRoot } from "../import/guard.js";
import { HOLD_DIRECTORY, holdTimestampPath } from "../import/target.js";
import { insertRecoveryAction } from "../persist/index.js";
import { effectiveSettings } from "../settings.js";
import { collectItems } from "./collect.js";
import { recoveryRetentionDays } from "./shared.js";
import { RECOVERY_ACTION_OUTCOME } from "./types.js";
import type {
  RecoveryItem,
  RecoveryPruneEntry,
  RecoveryPruneReason,
  RecoveryPruneRequest,
  RecoveryPruneResponse,
} from "./types.js";

async function pruneEmptyDirectories(holdRoot: string, start: string): Promise<void> {
  const root = path.resolve(holdRoot);
  let current = path.resolve(start);
  while (current !== root && isWithinRoot(root, current)) {
    try {
      const names = await fs.readdir(current);
      if (names.length > 0) return;
      await fs.rmdir(current);
    } catch (error) {
      if (!isMissing(error)) return;
    }
    current = path.dirname(current);
  }
}

function pruneEntry(
  item: RecoveryItem,
  reason: RecoveryPruneReason,
  detail: string | null = null,
): RecoveryPruneEntry {
  return {
    id: item.id,
    kind: item.kind,
    targetPath: item.targetPath,
    backupPath: item.backupPath,
    sizeBytes: item.sizeBytes,
    createdAt: item.createdAt,
    expiresAt: item.expiresAt,
    reason,
    detail,
  };
}

async function targetExistsRegular(targetPath: string): Promise<boolean | null> {
  try {
    const stat = await fs.lstat(targetPath);
    return stat.isFile();
  } catch (error) {
    if (isMissing(error)) return false;
    return null;
  }
}

export async function pruneRecovery(
  request: RecoveryPruneRequest = {},
): Promise<RecoveryPruneResponse> {
  const settings = effectiveSettings();
  const dryRun = request.dryRun !== false;
  const actor = request.actor?.trim() || "api";
  const nowMs = request.now ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const retentionDays = recoveryRetentionDays(settings);
  const all = await collectItems(settings, nowMs, retentionDays);
  const removed: RecoveryPruneEntry[] = [];
  const kept: RecoveryPruneEntry[] = [];
  const refused: RecoveryPruneEntry[] = [];
  let bytesFreed = 0;

  for (const { item, root } of all) {
    if (!item.restorable) {
      refused.push(pruneEntry(item, "refused", item.reason ?? "unreadable"));
      continue;
    }
    if (retentionDays === 0) {
      kept.push(pruneEntry(item, "disabled"));
      continue;
    }
    if (!item.expired) {
      kept.push(pruneEntry(item, "retained"));
      continue;
    }
    const targetExists = await targetExistsRegular(item.targetPath);
    if (targetExists === null) {
      refused.push(pruneEntry(item, "refused", "target-unreadable"));
      continue;
    }
    if (!targetExists) {
      kept.push(pruneEntry(item, "only-copy"));
      continue;
    }
    if (!dryRun) {
      try {
        await fs.unlink(item.backupPath);
        if (item.kind === "import-hold") {
          await fs.rm(holdTimestampPath(item.backupPath), { force: true }).catch(() => undefined);
        }
        const holdRoot = path.join(root, HOLD_DIRECTORY);
        await pruneEmptyDirectories(holdRoot, path.dirname(item.backupPath));
      } catch (error) {
        const detail = messageOf(error);
        refused.push(pruneEntry(item, "refused", "unlink-failed"));
        insertRecoveryAction({
          at: nowIso,
          actor,
          action: "prune",
          kind: item.kind,
          itemId: item.id,
          fromPath: item.backupPath,
          toPath: item.targetPath,
          outcome: RECOVERY_ACTION_OUTCOME.refused,
          detail: `unlink-failed: ${detail}`,
        });
        continue;
      }
      insertRecoveryAction({
        at: nowIso,
        actor,
        action: "prune",
        kind: item.kind,
        itemId: item.id,
        fromPath: item.backupPath,
        toPath: item.targetPath,
        outcome: RECOVERY_ACTION_OUTCOME.pruned,
        detail: "expired",
      });
    }
    removed.push(pruneEntry(item, "expired"));
    bytesFreed += item.sizeBytes;
  }

  if (!dryRun && (removed.length > 0 || refused.length > 0)) {
    appendEvent({
      type: EVENT_TYPE.recoveryPruned,
      actor,
      at: nowIso,
      payload: {
        removed: removed.length,
        kept: kept.length,
        refused: refused.length,
        bytesFreed,
        retentionDays,
      },
    });
  }

  return {
    dryRun,
    retentionDays,
    now: nowIso,
    removed,
    kept,
    refused,
    bytesFreed,
  };
}
