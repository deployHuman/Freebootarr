/**
 * Plan and, unless `dryRun`, write the NFO files and cached artwork for one
 * bounded page of catalog titles.
 *
 * The preview is the same plan the apply runs: every write op re-checks the
 * root and target state before backing up, journaling and renaming, so a file
 * that changed since the preview is refused instead of overwritten.
 */

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import { CONFIG } from "../../config/index.js";
import { appendEvent } from "../../events.js";
import {
  finishMetadataWrite,
  insertMetadataWrite,
} from "../../persist/library-metadata-writes.js";
import { effectiveSettings } from "../../settings.js";
import { fetchArtworkBytes, readCachedArtwork } from "../artwork-cache.js";
import { catalogKeyOf, type ArtworkRef } from "../catalog.js";
import { planSubject } from "./plan.js";
import { backupTarget, writeFileAtomic } from "./fs.js";
import { inspectTarget, resolveRoot, sameBefore } from "./target.js";
import {
  METADATA_WRITE_ACTION,
  METADATA_WRITE_ERROR_CODE,
  METADATA_WRITE_OUTCOME,
  METADATA_WRITTEN_EVENT,
  MetadataWriteError,
  type MetadataWriteAction,
  type MetadataWriteCachedArtwork,
  type MetadataWriteDeps,
  type MetadataWriteItem,
  type MetadataWriteOptions,
  type MetadataWriteOutcome,
  type MetadataWriteReport,
  type PlannedOp,
} from "./types.js";

function atOf(deps: MetadataWriteDeps): string {
  return deps.now?.() ?? new Date().toISOString();
}

function itemFor(
  op: PlannedOp,
  action: MetadataWriteAction,
  outcome: MetadataWriteOutcome,
  fields: Partial<
    Pick<
      MetadataWriteItem,
      "code" | "message" | "bytes" | "backupPath" | "replacesExisting"
    >
  > = {},
): MetadataWriteItem {
  return {
    catalogKey: op.catalogKey,
    mediaType: op.mediaType,
    name: op.name,
    kind: op.kind,
    targetPath: op.targetPath,
    action,
    outcome,
    code: fields.code ?? null,
    message: fields.message ?? null,
    bytes: fields.bytes ?? null,
    backupPath: fields.backupPath ?? null,
    replacesExisting: fields.replacesExisting ?? false,
  };
}

export async function writeLibraryMetadata(
  deps: MetadataWriteDeps,
  options: MetadataWriteOptions = {},
): Promise<MetadataWriteReport> {
  const settings = effectiveSettings();
  const writeMetadata = settings.library.write_metadata === true;
  const dryRun = options.dryRun !== false;
  if (!dryRun) {
    if (!writeMetadata) {
      throw new MetadataWriteError(
        METADATA_WRITE_ERROR_CODE.metadataWritesDisabled,
        "library.write_metadata is off; preview the write or turn the switch on first",
      );
    }
    if (options.confirm !== true) {
      throw new MetadataWriteError(
        METADATA_WRITE_ERROR_CODE.confirmRequired,
        "a metadata write needs confirm: true",
      );
    }
  }

  const maxLimit =
    CONFIG.library.metadataWriteLimit.max ?? CONFIG.library.metadataWriteLimit.default;
  const limit = options.limit ?? CONFIG.library.metadataWriteLimit.default;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw new RangeError(`limit must be an integer between 1 and ${maxLimit}`);
  }
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const includeArtwork = options.includeArtwork !== false;
  const keys = options.catalogKeys === undefined ? null : new Set(options.catalogKeys);
  const seenCatalogKeys = new Set<string>();
  const matching = deps
    .groups(options.mediaType)
    .filter((group) => group.fileCount > 0)
    .map((group) => ({
      group,
      catalogKey: catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId),
    }))
    .filter((entry) => keys === null || keys.has(entry.catalogKey))
    .sort((left, right) => left.catalogKey.localeCompare(right.catalogKey))
    .filter((entry) => {
      if (seenCatalogKeys.has(entry.catalogKey)) return false;
      seenCatalogKeys.add(entry.catalogKey);
      return true;
    });
  const page = matching.slice(offset, offset + limit);
  const readArtwork =
    deps.artwork ??
    (async (ref: ArtworkRef): Promise<MetadataWriteCachedArtwork | null> => {
      const cached = await readCachedArtwork(ref);
      if (cached !== null) {
        try {
          return { bytes: await fs.readFile(cached.file), mime: cached.mime };
        } catch {
          // Fall through to a fresh fetch when the cached blob disappeared.
        }
      }
      // A preview reads the cache only; the explicit apply is what fetches a
      // missing image so a preview of a large library remains cheap.
      if (dryRun) return null;
      return fetchArtworkBytes(ref);
    });
  const at = atOf(deps);
  const runId = randomUUID();
  const actor = options.actor?.trim() || "library";
  let journaled = 0;
  const items: MetadataWriteItem[] = [];

  for (const entry of page) {
    const ops = await planSubject({
      group: entry.group,
      catalogKey: entry.catalogKey,
      metadata: deps.metadata(entry.catalogKey),
      aliases: deps.aliases(entry.catalogKey),
      files: deps.files(entry.group),
      configuredRoot: deps.root(entry.group.mediaType),
      includeArtwork,
      dryRun,
      readArtwork,
    });
    for (const op of ops) {
      if (op.action !== METADATA_WRITE_ACTION.write) {
        items.push(
          itemFor(
            op,
            op.action,
            op.action === METADATA_WRITE_ACTION.skip
              ? METADATA_WRITE_OUTCOME.skipped
              : METADATA_WRITE_OUTCOME.refused,
            {
            code: op.code,
            message: op.message,
            replacesExisting: false,
          }),
        );
        continue;
      }
      if (dryRun) {
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.planned, {
            bytes: op.bytes?.byteLength ?? null,
            replacesExisting: op.replacesExisting,
          }),
        );
        continue;
      }

      const bytes = op.bytes as Uint8Array;
      const sha256 = op.sha256 as string;
      const before = op.before as NonNullable<PlannedOp["before"]>;
      const currentRoot = await resolveRoot(deps.root(op.mediaType));
      if (currentRoot === null || currentRoot.real !== op.root) {
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.refused, {
            code: "outside-root",
            message: "the library root changed after the preview",
            replacesExisting: op.replacesExisting,
          }),
        );
        continue;
      }
      if (!currentRoot.writable) {
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.refused, {
            code: "read-only-root",
            message: `the library root "${currentRoot.real}" is not writable`,
            replacesExisting: op.replacesExisting,
          }),
        );
        continue;
      }
      const current = await inspectTarget(op.targetPath);
      if (current === "unreadable" || !sameBefore(current, before)) {
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.refused, {
            code: "changed-since-preview",
            message: `"${op.targetPath}" changed before the write`,
            replacesExisting: op.replacesExisting,
          }),
        );
        continue;
      }

      try {
        await fs.mkdir(path.dirname(op.targetPath), { recursive: true });
      } catch (error) {
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.failed, {
            code: "write-failed",
            message: error instanceof Error ? error.message : String(error),
            replacesExisting: op.replacesExisting,
          }),
        );
        continue;
      }

      let backupPath: string | null = null;
      if (current.exists && current.stat !== null) {
        try {
          backupPath = await backupTarget(currentRoot.real, op.targetPath, current.stat);
        } catch (error) {
          items.push(
            itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.refused, {
              code: "backup-failed",
              message: error instanceof Error ? error.message : String(error),
              replacesExisting: op.replacesExisting,
            }),
          );
          continue;
        }
      }
      const row = insertMetadataWrite({
        runId,
        catalogKey: op.catalogKey,
        mediaType: op.mediaType,
        kind: op.kind,
        targetPath: op.targetPath,
        backupPath,
        sha256,
        bytes: bytes.byteLength,
        at,
      });
      journaled += 1;
      try {
        await writeFileAtomic(op.targetPath, bytes);
        finishMetadataWrite({ id: row.id, outcome: METADATA_WRITE_OUTCOME.written, reason: null });
        appendEvent({
          type: METADATA_WRITTEN_EVENT,
          actor,
          at,
          mediaType: op.mediaType,
          subjectKind: entry.group.subjectKind,
          subjectId: entry.group.subjectId,
          runId,
          payload: {
            writeId: row.id,
            catalogKey: op.catalogKey,
            kind: op.kind,
            targetPath: op.targetPath,
            backupPath,
            sha256,
            bytes: bytes.byteLength,
          },
        });
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.written, {
            bytes: bytes.byteLength,
            backupPath,
            replacesExisting: op.replacesExisting,
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        finishMetadataWrite({ id: row.id, outcome: METADATA_WRITE_OUTCOME.failed, reason: message });
        items.push(
          itemFor(op, METADATA_WRITE_ACTION.write, METADATA_WRITE_OUTCOME.failed, {
            code: "write-failed",
            message,
            bytes: bytes.byteLength,
            backupPath,
            replacesExisting: op.replacesExisting,
          }),
        );
      }
    }
  }

  const nextOffset = offset + page.length < matching.length ? offset + page.length : null;
  return {
    runId: dryRun || journaled === 0 ? null : runId,
    dryRun,
    writeMetadata,
    includeArtwork,
    scanned: page.length,
    matched: matching.length,
    planned: items.filter(
      (item) =>
        item.action === METADATA_WRITE_ACTION.write &&
        item.outcome === METADATA_WRITE_OUTCOME.planned,
    ).length,
    written: items.filter((item) => item.outcome === METADATA_WRITE_OUTCOME.written).length,
    skipped: items.filter((item) => item.outcome === METADATA_WRITE_OUTCOME.skipped).length,
    refused: items.filter((item) => item.outcome === METADATA_WRITE_OUTCOME.refused).length,
    failed: items.filter((item) => item.outcome === METADATA_WRITE_OUTCOME.failed).length,
    complete: nextOffset === null,
    nextOffset,
    items,
  };
}
