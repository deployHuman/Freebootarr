/**
 * Revert one music-enrichment run for one album.
 *
 * Music enrichment writes two kinds of files under one run id: embedded tags
 * (MP3/FLAC through `library_tag_writes` with a byte-identical backup) and
 * album sidecars (NFO/JSON/cover through `library_metadata_writes` with a
 * sha256). This service previews or applies both reversals for a single
 * catalog key, so reverting one album cannot touch another album from the
 * same scheduler batch.
 */

import { promises as fs } from "node:fs";

import { OPERATION_OUTCOME, UNDO_OUTCOME } from "../domain.js";
import {
  removeMusicEnrichmentRun,
  selectMetadataWritesForCatalog,
  selectMetadataWritesForRun,
  selectMusicEnrichment,
  selectTagWritesForCatalog,
  selectTagWritesForRun,
  type TagWriteRow,
} from "../persist/index.js";
import { RecoveryError, restoreRecovery } from "../recovery/index.js";
import { RECOVERY_RESTORE_OUTCOME } from "../recovery/types.js";
import {
  undoLibraryMetadataWrite,
  type MetadataWriteKind,
} from "./metadata-write.js";
import { readEmbeddedTags } from "./tags.js";
import { messageOf } from "../errors.js";

export const MUSIC_ENRICH_REVERT_OUTCOMES = [
  "planned",
  "reverted",
  "refused",
  "failed",
] as const;
export type MusicEnrichRevertOutcome = (typeof MUSIC_ENRICH_REVERT_OUTCOMES)[number];

export const MUSIC_ENRICH_REVERT_OUTCOME = {
  planned: "planned",
  reverted: "reverted",
  refused: "refused",
  failed: "failed",
} as const satisfies Readonly<Record<MusicEnrichRevertOutcome, MusicEnrichRevertOutcome>>;

export interface MusicEnrichRevertStep {
  readonly kind: "tag" | MetadataWriteKind;
  readonly catalogKey: string;
  readonly path: string;
  readonly backupPath: string | null;
  readonly outcome: MusicEnrichRevertOutcome;
  readonly reason: string | null;
}

export interface MusicEnrichRevertReport {
  readonly catalogKey: string;
  readonly runId: string;
  readonly dryRun: boolean;
  readonly steps: readonly MusicEnrichRevertStep[];
  readonly counts: {
    readonly planned: number;
    readonly reverted: number;
    readonly refused: number;
    readonly failed: number;
  };
}

export interface MusicEnrichRevertRequest {
  readonly catalogKey: string;
  readonly runId?: string;
  readonly dryRun?: boolean;
  readonly actor?: string;
  readonly now?: string;
}

export class MusicEnrichRevertError extends Error {
  readonly code: "run-not-found" | "catalog-required";

  constructor(code: MusicEnrichRevertError["code"], message: string) {
    super(message);
    this.name = "MusicEnrichRevertError";
    this.code = code;
  }
}

interface RecordedChange {
  readonly field: string;
  readonly after: string;
}

function recordedChanges(json: string): RecordedChange[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const changes: RecordedChange[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.field !== "string" || typeof record.after !== "string") continue;
    changes.push({ field: record.field, after: record.after });
  }
  return changes;
}

function sameTagValue(field: string, before: string | undefined, after: string): boolean {
  if (before === undefined) return false;
  const current = before.trim();
  const written = after.trim();
  if (field.startsWith("MUSICBRAINZ_")) return current.toLowerCase() === written.toLowerCase();
  if (current === written) return true;
  // ID3v2.3 has no TDRC; the MP3 writer stores the full date in DATE and the
  // four-digit year in TYER, so the reader sees only that year.
  return field === "DATE" && /^\d{4}$/.test(current) && written.startsWith(current);
}

async function tagRefusalReason(row: TagWriteRow): Promise<string | null> {
  if (row.backup_path === null) return "backup-missing";
  const backup = await fs.stat(row.backup_path).catch(() => null);
  if (backup === null || !backup.isFile()) return "backup-missing";
  const target = await fs.stat(row.path).catch(() => null);
  if (target === null) return "target-missing";
  if (!target.isFile()) return "target-not-regular";
  const changes = recordedChanges(row.changes_json);
  if (changes.length === 0) return null;
  const embedded = await readEmbeddedTags(row.path, target.size);
  if (embedded === null) return "unreadable-tags";
  for (const change of changes) {
    if (!sameTagValue(change.field, embedded.fields[change.field], change.after)) {
      return "changed-since-write";
    }
  }
  return null;
}

function counted(steps: readonly MusicEnrichRevertStep[]): MusicEnrichRevertReport["counts"] {
  return {
    planned: steps.filter((step) => step.outcome === MUSIC_ENRICH_REVERT_OUTCOME.planned).length,
    reverted: steps.filter((step) => step.outcome === MUSIC_ENRICH_REVERT_OUTCOME.reverted).length,
    refused: steps.filter((step) => step.outcome === MUSIC_ENRICH_REVERT_OUTCOME.refused).length,
    failed: steps.filter((step) => step.outcome === MUSIC_ENRICH_REVERT_OUTCOME.failed).length,
  };
}

export async function revertMusicEnrichment(
  request: MusicEnrichRevertRequest,
): Promise<MusicEnrichRevertReport> {
  const catalogKey = request.catalogKey.trim();
  if (catalogKey.length === 0) {
    throw new MusicEnrichRevertError("catalog-required", "a catalogKey is required");
  }
  const queueRow = selectMusicEnrichment(catalogKey);
  const runId =
    request.runId?.trim() ||
    queueRow?.run_id ||
    selectTagWritesForCatalog(catalogKey).find((row) => row.outcome === OPERATION_OUTCOME.written)?.run_id ||
    selectMetadataWritesForCatalog(catalogKey).find((row) => row.outcome === OPERATION_OUTCOME.written)?.run_id ||
    null;
  if (runId === null) {
    throw new MusicEnrichRevertError(
      "run-not-found",
      `no music enrichment run is recorded for ${catalogKey}`,
    );
  }
  const tagRows = selectTagWritesForRun(runId).filter(
    (row) =>
      row.catalog_key === catalogKey &&
      row.outcome === OPERATION_OUTCOME.written &&
      row.backup_path !== null,
  );
  const metadataRows = selectMetadataWritesForRun(runId).filter(
    (row) => row.catalog_key === catalogKey,
  );
  if (tagRows.length === 0 && metadataRows.length === 0 && queueRow?.run_id !== runId) {
    throw new MusicEnrichRevertError(
      "run-not-found",
      `no enrichment writes are recorded for ${catalogKey} in run ${runId}`,
    );
  }

  const dryRun = request.dryRun !== false;
  const actor = request.actor?.trim() || "library";
  const at = request.now ?? new Date().toISOString();
  const nowMs = Date.parse(at);
  const steps: MusicEnrichRevertStep[] = [];

  const latestTagRows = new Map<string, TagWriteRow>();
  for (const row of tagRows) latestTagRows.set(row.path, row);
  for (const row of latestTagRows.values()) {
    const stepBase = {
      kind: "tag" as const,
      catalogKey,
      path: row.path,
      backupPath: row.backup_path,
    };
    const refusal = await tagRefusalReason(row);
    if (refusal !== null) {
      steps.push({ ...stepBase, outcome: MUSIC_ENRICH_REVERT_OUTCOME.refused, reason: refusal });
      continue;
    }
    try {
      const result = await restoreRecovery({
        id: `tag-repair:${row.id}`,
        dryRun,
        actor,
        ...(Number.isFinite(nowMs) ? { now: nowMs } : {}),
      });
      steps.push({
        ...stepBase,
        outcome:
          result.outcome === RECOVERY_RESTORE_OUTCOME.restored
            ? MUSIC_ENRICH_REVERT_OUTCOME.reverted
            : result.outcome === UNDO_OUTCOME.planned
              ? MUSIC_ENRICH_REVERT_OUTCOME.planned
              : MUSIC_ENRICH_REVERT_OUTCOME.refused,
        reason: result.reason,
      });
    } catch (error) {
      if (error instanceof RecoveryError) {
        steps.push({
          ...stepBase,
          outcome:
            error.code === "not-restorable"
              ? MUSIC_ENRICH_REVERT_OUTCOME.refused
              : MUSIC_ENRICH_REVERT_OUTCOME.failed,
          reason: error.message,
        });
      } else {
        steps.push({
          ...stepBase,
          outcome: MUSIC_ENRICH_REVERT_OUTCOME.failed,
          reason: messageOf(error),
        });
      }
    }
  }

  if (metadataRows.length > 0) {
    const undo = await undoLibraryMetadataWrite(runId, {
      dryRun,
      actor,
      now: at,
      catalogKey,
    });
    for (const step of undo.steps) {
      steps.push({
        kind: step.kind,
        catalogKey: step.catalogKey,
        path: step.targetPath,
        backupPath: step.backupPath,
        outcome: step.outcome === UNDO_OUTCOME.undone ? "reverted" : step.outcome,
        reason: step.reason,
      });
    }
  }

  const counts = counted(steps);
  if (!dryRun && counts.reverted > 0 && counts.refused === 0 && counts.failed === 0) {
    removeMusicEnrichmentRun(catalogKey, runId);
  }
  return {
    catalogKey,
    runId,
    dryRun,
    steps,
    counts,
  };
}
