/**
 * Undo a journaled subtitle run: re-check the written sidecar, then restore its
 * backup or remove it.
 */

import { promises as fs } from "node:fs";

import { CONFIG } from "../../config/index.js";
import { OPERATION_OUTCOME, UNDO_OUTCOME } from "../../domain.js";
import { messageOf } from "../../errors.js";
import {
  markSubtitleWriteUndone,
  selectSubtitleWritesForRun,
} from "../../persist/subtitles.js";
import { readSidecarForUndo, restoreBackupAtomic } from "./fs.js";
import { sha256Hex } from "./payload.js";
import type { SubtitleUndoItem, SubtitleUndoReport } from "./types.js";

export async function undoSubtitleRun(
  runId: string,
  options: { readonly dryRun?: boolean; readonly actor: string; readonly now?: () => string },
): Promise<SubtitleUndoReport> {
  const dryRun = options.dryRun !== false;
  const rows = selectSubtitleWritesForRun(runId).filter(
    (row) => row.outcome === OPERATION_OUTCOME.written,
  );
  const items: SubtitleUndoItem[] = [];
  let undone = 0;
  let refused = 0;
  let failed = 0;
  for (const row of rows) {
    const base = {
      id: row.id,
      mediaPath: row.media_path,
      language: row.language,
      targetPath: row.target_path,
      backupPath: row.backup_path,
    };
    if (dryRun) {
      items.push({ ...base, outcome: UNDO_OUTCOME.planned, reason: null });
      continue;
    }
    try {
      const read = await readSidecarForUndo(
        row.target_path,
        row.bytes,
        CONFIG.subtitles.maxBytes.default,
      );
      if (!read.ok) {
        refused += 1;
        const reason =
          read.reason === "missing"
            ? "the sidecar is already gone"
            : read.reason === "not-regular"
              ? "the sidecar is no longer a regular file"
              : read.reason === "changed"
                ? "the sidecar changed since this run wrote it"
                : "the sidecar could not be read";
        items.push({ ...base, outcome: UNDO_OUTCOME.refused, reason });
        continue;
      }
      const current = read.bytes;
      const hash = await sha256Hex(current);
      if (row.sha256 !== null && hash !== row.sha256) {
        refused += 1;
        items.push({
          ...base,
          outcome: UNDO_OUTCOME.refused,
          reason: "the sidecar changed since this run wrote it",
        });
        continue;
      }
      if (row.backup_path !== null) {
        await restoreBackupAtomic(row.backup_path, row.target_path);
      } else {
        await fs.rm(row.target_path, { force: true });
      }
      markSubtitleWriteUndone({ id: row.id, at: (options.now ?? (() => new Date().toISOString()))() });
      undone += 1;
      items.push({ ...base, outcome: UNDO_OUTCOME.undone, reason: null });
    } catch (error) {
      failed += 1;
      items.push({ ...base, outcome: UNDO_OUTCOME.failed, reason: messageOf(error) });
    }
  }
  return { runId, dryRun, items, undone, refused, failed };
}
