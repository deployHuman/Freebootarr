/**
 * Reverse one journaled metadata write run. Defaults to a preview; an apply
 * only touches files whose bytes still match the hash the run wrote.
 */

import { promises as fs } from "node:fs";

import { appendEvent } from "../../events/stream.js";
import { EVENT_TYPE } from "../../events/types.js";
import { lstatOrNullQuiet } from "../../fs/lstat.js";
import type { MediaType } from "../../domain.js";
import {
  markMetadataWriteUndone,
  selectMetadataWritesForRun,
} from "../../persist/library-metadata-writes.js";
import { restoreBackupAtomic } from "./fs.js";
import { inspectTarget } from "./target.js";
import {
  METADATA_WRITE_ERROR_CODE,
  METADATA_WRITE_OUTCOME,
  METADATA_WRITE_UNDO_OUTCOME,
  MetadataWriteError,
  type MetadataWriteKind,
  type MetadataWriteUndoReport,
  type MetadataWriteUndoStep,
} from "./types.js";
import { messageOf } from "../../errors.js";

export async function undoLibraryMetadataWrite(
  runId: string,
  options: {
    readonly dryRun?: boolean;
    readonly actor?: string;
    readonly now?: string;
    /** Limit the undo to one catalog title when a scheduler run covers several. */
    readonly catalogKey?: string;
  } = {},
): Promise<MetadataWriteUndoReport> {
  if (typeof runId !== "string" || runId.trim().length === 0) {
    throw new MetadataWriteError(
      METADATA_WRITE_ERROR_CODE.runNotFound,
      "a metadata write run id is required",
    );
  }
  const allRows = selectMetadataWritesForRun(runId);
  if (allRows.length === 0) {
    throw new MetadataWriteError(METADATA_WRITE_ERROR_CODE.runNotFound, `no metadata write run ${runId}`);
  }
  const rows =
    options.catalogKey === undefined
      ? allRows
      : allRows.filter((row) => row.catalog_key === options.catalogKey);
  if (rows.length === 0) {
    return {
      runId,
      dryRun: options.dryRun !== false,
      steps: [],
      counts: { undone: 0, refused: 0, failed: 0 },
    };
  }
  const dryRun = options.dryRun !== false;
  const actor = options.actor?.trim() || "library";
  const at = options.now ?? new Date().toISOString();
  const steps: MetadataWriteUndoStep[] = [];

  for (const row of rows) {
    if (row.outcome !== METADATA_WRITE_OUTCOME.written) continue;
    const stepBase = {
      writeId: row.id,
      catalogKey: row.catalog_key,
      kind: row.kind as MetadataWriteKind,
      targetPath: row.target_path,
      backupPath: row.backup_path,
    };
    const state = await inspectTarget(row.target_path);
    if (state === "unreadable") {
      steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.refused, reason: "target-unreadable" });
      continue;
    }
    if (!state.exists) {
      steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.refused, reason: "target-missing" });
      continue;
    }
    if (!state.regular) {
      steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.refused, reason: "target-not-regular" });
      continue;
    }
    if (state.sha256 !== row.sha256) {
      steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.refused, reason: "changed-since-write" });
      continue;
    }
    if (row.backup_path !== null) {
      const backupStat = await lstatOrNullQuiet(row.backup_path);
      if (backupStat === null || !backupStat.isFile()) {
        steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.refused, reason: "backup-missing" });
        continue;
      }
    }
    if (dryRun) {
      steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.planned, reason: null });
      continue;
    }
    try {
      if (row.backup_path !== null) {
        await restoreBackupAtomic(row.backup_path, row.target_path);
        await fs.rm(row.backup_path, { force: true }).catch(() => undefined);
      } else {
        await fs.unlink(row.target_path);
      }
      markMetadataWriteUndone({ id: row.id, at });
      appendEvent({
        type: EVENT_TYPE.libraryMetadataUndone,
        actor,
        at,
        mediaType: row.media_type as MediaType,
        subjectKind: null,
        subjectId: null,
        runId,
        payload: {
          writeId: row.id,
          catalogKey: row.catalog_key,
          kind: row.kind,
          targetPath: row.target_path,
          backupPath: row.backup_path,
        },
      });
      steps.push({ ...stepBase, outcome: METADATA_WRITE_UNDO_OUTCOME.undone, reason: null });
    } catch (error) {
      steps.push({
        ...stepBase,
        outcome: METADATA_WRITE_UNDO_OUTCOME.failed,
        reason: messageOf(error),
      });
    }
  }

  return {
    runId,
    dryRun,
    steps,
    counts: {
      undone: steps.filter((step) => step.outcome === METADATA_WRITE_UNDO_OUTCOME.undone).length,
      refused: steps.filter((step) => step.outcome === METADATA_WRITE_UNDO_OUTCOME.refused).length,
      failed: steps.filter((step) => step.outcome === METADATA_WRITE_UNDO_OUTCOME.failed).length,
    },
  };
}
