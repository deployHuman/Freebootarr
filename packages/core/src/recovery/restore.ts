/** Previewed restore of one recovery item into its library path. */

import { promises as fs } from "node:fs";
import path from "node:path";

import { OPERATION_OUTCOME } from "../domain.js";
import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { messageOf } from "../errors.js";
import { lstatOrNull } from "../fs/lstat.js";
import { isWithinRoot } from "../import/guard.js";
import { realPathOfNearest } from "../import/plan.js";
import {
  HOLD_DIRECTORY,
  METADATA_WRITE_HOLD_DIRECTORY,
  TAG_REPAIR_HOLD_DIRECTORY,
  holdTimestampPath,
  relativeWithin,
} from "../import/target.js";
import {
  insertRecoveryAction,
  selectTagWrite,
} from "../persist/index.js";
import { effectiveSettings } from "../settings.js";
import type { Settings } from "../settings.js";
import { findImportHoldRoot } from "./import-hold-items.js";
import {
  freeHoldPath,
  moveHeldBack,
  moveSourceIntoPlace,
  moveTargetToHold,
} from "./move.js";
import { configuredRoots } from "./shared.js";
import { rootForTagWrite } from "./tag-repair-items.js";
import {
  RECOVERY_ACTION_OUTCOME,
  RECOVERY_RESTORE_OUTCOME,
  RecoveryError,
  type RecoveryActionOutcome,
  type RecoveryKind,
  type RecoveryRestoreRequest,
  type RecoveryRestoreResponse,
} from "./types.js";

interface RestoreTarget {
  readonly id: string;
  readonly kind: RecoveryKind;
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly root: string;
  readonly holdRoot: string;
  readonly markerPath: string | null;
}

async function resolveRestoreTarget(
  id: string,
  settings: Settings,
): Promise<RestoreTarget> {
  const roots = configuredRoots(settings);
  if (id.startsWith("tag-repair:")) {
    const raw = id.slice("tag-repair:".length);
    if (!/^\d+$/.test(raw)) throw new RecoveryError("unknown-item", `no recovery item "${id}"`);
    const row = selectTagWrite(Number(raw));
    if (row === null || row.outcome !== OPERATION_OUTCOME.written || row.backup_path === null) {
      throw new RecoveryError("unknown-item", `no recovery item "${id}"`);
    }
    const root = rootForTagWrite(row, roots);
    if (root === null) {
      throw new RecoveryError("not-restorable", "the backup or target is outside every library root");
    }
    return {
      id,
      kind: "tag-repair",
      sourcePath: row.backup_path,
      targetPath: row.path,
      root,
      holdRoot: path.join(root, HOLD_DIRECTORY, TAG_REPAIR_HOLD_DIRECTORY),
      markerPath: null,
    };
  }
  if (id.startsWith("import-hold:")) {
    const encoded = id.slice("import-hold:".length);
    let holdPath: string;
    try {
      holdPath = Buffer.from(encoded, "base64url").toString("utf8");
    } catch {
      throw new RecoveryError("unknown-item", `no recovery item "${id}"`);
    }
    if (holdPath.length === 0) throw new RecoveryError("unknown-item", `no recovery item "${id}"`);
    const found = findImportHoldRoot(holdPath, roots);
    if (found === null) throw new RecoveryError("unknown-item", `no recovery item "${id}"`);
    return {
      id,
      kind: "import-hold",
      sourcePath: holdPath,
      targetPath: found.targetPath,
      root: found.root,
      holdRoot: found.holdRoot,
      markerPath: holdTimestampPath(holdPath),
    };
  }
  throw new RecoveryError("unknown-item", `no recovery item "${id}"`);
}

async function pathHoldRoot(target: RestoreTarget): Promise<string> {
  if (target.kind === "tag-repair") {
    const realRoot = await fs.realpath(target.root);
    return path.join(realRoot, HOLD_DIRECTORY, TAG_REPAIR_HOLD_DIRECTORY);
  }
  const realRoot = await fs.realpath(target.root);
  return path.join(realRoot, HOLD_DIRECTORY);
}

async function blockedReason(target: RestoreTarget): Promise<string | null> {
  let sourceStat;
  try {
    sourceStat = await lstatOrNull(target.sourcePath);
  } catch {
    return "unreadable";
  }
  if (sourceStat === null) return "backup-missing";
  if (!sourceStat.isFile()) return "not-regular";
  try {
    const realRoot = await fs.realpath(target.root);
    const realHold = await pathHoldRoot(target);
    const realSource = await fs.realpath(target.sourcePath);
    if (!isWithinRoot(realHold, realSource)) return "outside-root";
    if (target.kind === "import-hold") {
      const relative = relativeWithin(path.join(realRoot, HOLD_DIRECTORY), realSource);
      if (
        relative === null ||
        relative === path.sep ||
        relative.startsWith(`${TAG_REPAIR_HOLD_DIRECTORY}${path.sep}`) ||
        relative.startsWith(`${METADATA_WRITE_HOLD_DIRECTORY}${path.sep}`)
      ) {
        return "outside-root";
      }
    }
  } catch {
    return "unreadable";
  }
  const targetRelative = relativeWithin(target.root, target.targetPath);
  if (targetRelative === null) return "outside-root";
  try {
    const realRoot = await fs.realpath(target.root);
    const resolvedParent = await realPathOfNearest(path.dirname(target.targetPath));
    if (!isWithinRoot(realRoot, resolvedParent)) return "outside-root";
    const existing = await lstatOrNull(target.targetPath);
    if (existing !== null && !existing.isFile()) return "target-not-regular";
  } catch {
    return "target-unreadable";
  }
  return null;
}

function recordRestore(
  target: RestoreTarget,
  actor: string,
  at: string,
  outcome: RecoveryActionOutcome,
  detail: string | null,
): void {
  insertRecoveryAction({
    at,
    actor,
    action: "restore",
    kind: target.kind,
    itemId: target.id,
    fromPath: target.sourcePath,
    toPath: target.targetPath,
    outcome,
    detail,
  });
}

export async function restoreRecovery(
  request: RecoveryRestoreRequest,
): Promise<RecoveryRestoreResponse> {
  const settings = effectiveSettings();
  const dryRun = request.dryRun !== false;
  const actor = request.actor?.trim() || "api";
  const nowMs = request.now ?? Date.now();
  const at = new Date(nowMs).toISOString();
  if (typeof request.id !== "string" || request.id.trim().length === 0) {
    throw new RecoveryError("unknown-item", "a recovery item id is required");
  }
  const target = await resolveRestoreTarget(request.id, settings);
  let sourceStat;
  try {
    sourceStat = await lstatOrNull(target.sourcePath);
  } catch (error) {
    throw new RecoveryError("not-restorable", `the backup could not be read: ${messageOf(error)}`);
  }
  if (sourceStat === null) {
    if (!dryRun) {
      recordRestore(target, actor, at, RECOVERY_ACTION_OUTCOME.refused, "backup-missing");
    }
    if (dryRun) {
      return {
        id: target.id,
        kind: target.kind,
        dryRun: true,
        fromPath: target.sourcePath,
        toPath: target.targetPath,
        sizeBytes: 0,
        replacesExisting: false,
        displacedTo: null,
        outcome: RECOVERY_RESTORE_OUTCOME.refused,
        reason: "backup-missing",
      };
    }
    throw new RecoveryError("not-restorable", "the backup no longer exists");
  }
  const targetStat = await lstatOrNull(target.targetPath).catch(() => null);
  const replacesExisting = targetStat !== null && targetStat.isFile();
  let displacedTo: string | null = null;
  if (replacesExisting && targetStat !== null) {
    displacedTo = await freeHoldPath(target.root, target.targetPath, {
      mtimeMs: targetStat.mtimeMs,
      size: targetStat.size,
    }).catch(() => null);
  }
  const reason = await blockedReason(target);
  const base: RecoveryRestoreResponse = {
    id: target.id,
    kind: target.kind,
    dryRun,
    fromPath: target.sourcePath,
    toPath: target.targetPath,
    sizeBytes: sourceStat.size,
    replacesExisting,
    displacedTo,
    outcome:
      reason === null
        ? dryRun
          ? RECOVERY_RESTORE_OUTCOME.planned
          : RECOVERY_RESTORE_OUTCOME.restored
        : RECOVERY_RESTORE_OUTCOME.refused,
    reason,
  };
  if (reason !== null) {
    if (!dryRun) {
      recordRestore(target, actor, at, RECOVERY_ACTION_OUTCOME.refused, reason);
      throw new RecoveryError("not-restorable", `the item cannot be restored: ${reason}`);
    }
    return base;
  }
  if (dryRun) return base;

  let movedToHold: string | null = null;
  try {
    if (replacesExisting && displacedTo !== null) {
      const realRoot = await fs.realpath(target.root);
      const resolvedHoldDir = await realPathOfNearest(path.dirname(displacedTo));
      const realHoldRoot = path.join(realRoot, HOLD_DIRECTORY);
      if (!isWithinRoot(realHoldRoot, resolvedHoldDir)) {
        throw new Error("the hold directory resolves outside .held");
      }
      await moveTargetToHold(target.targetPath, displacedTo);
      movedToHold = displacedTo;
    }
    const realHoldRoot = await pathHoldRoot(target);
    const resolvedSourceDir = await realPathOfNearest(path.dirname(target.sourcePath));
    if (!isWithinRoot(realHoldRoot, resolvedSourceDir)) {
      throw new Error("the backup directory resolves outside .held");
    }
    await moveSourceIntoPlace(target.sourcePath, target.targetPath);
    if (target.markerPath !== null) {
      await fs.rm(target.markerPath, { force: true }).catch(() => undefined);
    }
  } catch (error) {
    let detail = messageOf(error);
    if (movedToHold !== null) {
      try {
        await moveHeldBack(movedToHold, target.targetPath);
      } catch (rollbackError) {
        detail += `; the previous copy remains at ${movedToHold}: ${messageOf(rollbackError)}`;
      }
    }
    recordRestore(target, actor, at, RECOVERY_ACTION_OUTCOME.failed, detail);
    throw new RecoveryError("restore-failed", `the restore failed: ${detail}`);
  }

  recordRestore(
    target,
    actor,
    at,
    RECOVERY_ACTION_OUTCOME.restored,
    displacedTo === null ? null : `previous target held at ${displacedTo}`,
  );
  appendEvent({
    type: EVENT_TYPE.recoveryRestored,
    actor,
    at,
    payload: {
      itemId: target.id,
      kind: target.kind,
      fromPath: target.sourcePath,
      toPath: target.targetPath,
      displacedTo,
    },
  });
  return base;
}
