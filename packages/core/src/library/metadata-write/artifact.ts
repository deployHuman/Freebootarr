/**
 * Single-artifact write path shared with music enrichment.
 *
 * It uses the same backup, journal and event path as the library metadata
 * writer: identical existing bytes are skipped so a repeated enrichment run
 * does not rewrite (or journal) the same file.
 */

import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";

import { appendEvent } from "../../events.js";
import { relativeWithin } from "../../import/target.js";
import {
  finishMetadataWrite,
  insertMetadataWrite,
} from "../../persist/library-metadata-writes.js";
import { backupTarget, writeFileAtomic } from "./fs.js";
import { inspectTarget, parentInsideRoot, sha256Of } from "./target.js";
import {
  METADATA_WRITE_ACTION,
  METADATA_WRITE_OUTCOME,
  METADATA_WRITTEN_EVENT,
  type MetadataArtifactWriteInput,
  type MetadataArtifactWriteResult,
  type MetadataWriteAction,
  type MetadataWriteOutcome,
} from "./types.js";

function artifactResult(
  action: MetadataWriteAction,
  outcome: MetadataWriteOutcome,
  code: string | null,
  message: string | null,
  extra: Partial<MetadataArtifactWriteResult> = {},
): MetadataArtifactWriteResult {
  return {
    action,
    outcome,
    code,
    message,
    bytes: null,
    sha256: null,
    backupPath: null,
    replacesExisting: false,
    ...extra,
  };
}

export async function writeMetadataArtifact(
  input: MetadataArtifactWriteInput,
): Promise<MetadataArtifactWriteResult> {
  let realRoot: string;
  try {
    realRoot = await fs.realpath(input.root);
    const rootStat = await fs.stat(realRoot);
    if (!rootStat.isDirectory()) {
      return artifactResult(
      METADATA_WRITE_ACTION.refuse,
      METADATA_WRITE_OUTCOME.refused,
      "no-root",
      `"${input.root}" is not a directory`,
    );
    }
  } catch {
    return artifactResult(
      METADATA_WRITE_ACTION.refuse,
      METADATA_WRITE_OUTCOME.refused,
      "no-root",
      `the library root "${input.root}" does not exist`,
    );
  }
  if (relativeWithin(realRoot, input.targetPath) === null) {
    return artifactResult(
      METADATA_WRITE_ACTION.refuse,
      METADATA_WRITE_OUTCOME.refused,
      "outside-root",
      `"${input.targetPath}" is not inside "${realRoot}"`,
    );
  }
  if (!(await parentInsideRoot(realRoot, input.targetPath))) {
    return artifactResult(
      METADATA_WRITE_ACTION.refuse,
      METADATA_WRITE_OUTCOME.refused,
      "outside-root",
      `the directory for "${input.targetPath}" resolves outside "${realRoot}"`,
    );
  }
  if (!input.dryRun) {
    const writable = await fs.access(path.dirname(input.targetPath), fsConstants.W_OK).then(
      () => true,
      () => false,
    );
    if (!writable) {
      return artifactResult(
        METADATA_WRITE_ACTION.refuse,
        METADATA_WRITE_OUTCOME.refused,
        "read-only-root",
        `"${path.dirname(input.targetPath)}" is not writable`,
      );
    }
  }
  const current = await inspectTarget(input.targetPath);
  if (current === "unreadable") {
    return artifactResult(
      METADATA_WRITE_ACTION.refuse,
      METADATA_WRITE_OUTCOME.refused,
      "unreadable",
      `"${input.targetPath}" could not be read`,
    );
  }
  if (current.exists && !current.regular) {
    return artifactResult(
      METADATA_WRITE_ACTION.refuse,
      METADATA_WRITE_OUTCOME.refused,
      "not-regular",
      `"${input.targetPath}" is not a regular file`,
    );
  }
  const sha256 = sha256Of(input.bytes);
  if (current.exists && current.sha256 === sha256) {
    return artifactResult(
      METADATA_WRITE_ACTION.skip,
      METADATA_WRITE_OUTCOME.skipped,
      "up-to-date",
      null,
      {
        bytes: input.bytes.byteLength,
        sha256,
        replacesExisting: true,
      },
    );
  }
  if (input.dryRun) {
    return artifactResult(
      METADATA_WRITE_ACTION.write,
      METADATA_WRITE_OUTCOME.planned,
      null,
      null,
      {
        bytes: input.bytes.byteLength,
        sha256,
        replacesExisting: current.exists,
      },
    );
  }

  let backupPath: string | null = null;
  if (current.exists && current.stat !== null) {
    try {
      backupPath = await backupTarget(realRoot, input.targetPath, current.stat);
    } catch (error) {
      return artifactResult(
        METADATA_WRITE_ACTION.refuse,
        METADATA_WRITE_OUTCOME.refused,
        "backup-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  const row = insertMetadataWrite({
    runId: input.runId,
    catalogKey: input.catalogKey,
    mediaType: input.mediaType,
    kind: input.kind,
    targetPath: input.targetPath,
    backupPath,
    sha256,
    bytes: input.bytes.byteLength,
    at: input.at,
  });
  try {
    await writeFileAtomic(input.targetPath, input.bytes);
    finishMetadataWrite({ id: row.id, outcome: METADATA_WRITE_OUTCOME.written, reason: null });
    appendEvent({
      type: METADATA_WRITTEN_EVENT,
      actor: input.actor,
      at: input.at,
      mediaType: input.mediaType,
      subjectKind: input.subjectKind ?? null,
      subjectId: input.subjectId ?? null,
      runId: input.runId,
      payload: {
        source: "music-enrich",
        writeId: row.id,
        catalogKey: input.catalogKey,
        kind: input.kind,
        targetPath: input.targetPath,
        backupPath,
        sha256,
        bytes: input.bytes.byteLength,
      },
    });
    return artifactResult(
      METADATA_WRITE_ACTION.write,
      METADATA_WRITE_OUTCOME.written,
      null,
      null,
      {
        bytes: input.bytes.byteLength,
        sha256,
        backupPath,
        replacesExisting: current.exists,
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finishMetadataWrite({ id: row.id, outcome: METADATA_WRITE_OUTCOME.failed, reason: message });
    return artifactResult(
      METADATA_WRITE_ACTION.write,
      METADATA_WRITE_OUTCOME.failed,
      "write-failed",
      message,
      {
        bytes: input.bytes.byteLength,
        sha256,
        backupPath,
        replacesExisting: current.exists,
      },
    );
  }
}
