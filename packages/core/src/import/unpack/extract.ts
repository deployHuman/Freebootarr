/**
 * Extraction of a planned archive into a caller-owned directory: each entry is
 * proven to stay inside the resolved root, created exclusively, streamed
 * through the ZIP extractor and removed again if its own stream is refused.
 */

import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { messageOf } from "../../errors.js";
import { isUnder } from "../../fs/containment.js";
import { displaySafe } from "../../text/names.js";
import { entryRefusal, type UnpackLimits } from "../archive-policy.js";
import { entryNameProblem, normalizeEntryName } from "../entry-name.js";
import type { ImportRefusalReport } from "../types.js";
import { damagedEntry, writeRefusalFor } from "./refusal.js";
import type { PlannedEntry, UnpackPlan } from "./plan.js";
import { inspectEntry, streamEntry } from "./zip-stream.js";
import { openArchive, readArchive, type CentralEntry } from "./zip-directory.js";

export interface UnpackedFile {
  readonly relativeName: string;
  readonly sizeBytes: number;
}

export type UnpackExtraction =
  | { readonly extracted: readonly UnpackedFile[]; readonly refusals: readonly ImportRefusalReport[] };

function indexRecords(records: readonly CentralEntry[]): Map<string, CentralEntry[]> {
  const index = new Map<string, CentralEntry[]>();
  for (const record of records) {
    const key = normalizeEntryName(record.name);
    const bucket = index.get(key);
    if (bucket === undefined) index.set(key, [record]);
    else bucket.push(record);
  }
  return index;
}

function takeRecord(
  index: Map<string, CentralEntry[]>,
  entry: PlannedEntry,
): CentralEntry | null {
  const bucket = index.get(entry.relativeName);
  if (bucket === undefined) return null;
  const at = bucket.findIndex(
    (record) =>
      record.method === entry.method &&
      record.compressedSize === entry.compressedSize &&
      record.uncompressedSize === entry.uncompressedSize &&
      record.crc32 === entry.crc32,
  );
  if (at < 0) return null;
  return bucket.splice(at, 1)[0] ?? null;
}

type EntryOutcome =
  | { readonly ok: true; readonly file: UnpackedFile }
  | { readonly ok: false; readonly refusal: ImportRefusalReport };

async function extractEntry(
  handle: FileHandle,
  fileSize: number,
  archivePath: string,
  index: Map<string, CentralEntry[]>,
  entry: PlannedEntry,
  realRoot: string,
  limits: UnpackLimits,
): Promise<EntryOutcome> {
  const name = displaySafe(entry.relativeName);
  const problem = entryNameProblem(entry.relativeName);
  if (problem !== null) {
    return { ok: false, refusal: entryRefusal(archivePath, entry.relativeName, problem) };
  }
  const target = path.resolve(realRoot, entry.relativeName);
  if (!isUnder(realRoot, target) || target === realRoot) {
    return {
      ok: false,
      refusal: entryRefusal(archivePath, entry.relativeName, "resolves outside the extraction root"),
    };
  }
  const record = takeRecord(index, entry);
  if (record === null) {
    return {
      ok: false,
      refusal: damagedEntry(archivePath, name, "no longer matches its central record").refusal,
    };
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  const parentReal = await fs.realpath(path.dirname(target));
  if (!isUnder(realRoot, parentReal)) {
    return {
      ok: false,
      refusal: entryRefusal(archivePath, entry.relativeName, "resolves outside the extraction root"),
    };
  }

  const inspected = await inspectEntry(handle, fileSize, archivePath, entry, record, limits);
  if (!inspected.ok) return { ok: false, refusal: inspected.refusal };

  let out: FileHandle | null = null;
  let openError: unknown = null;
  try {
    out = await fs.open(target, "wx");
  } catch (error) {
    openError = error;
  }
  if (out === null) {
    const exists = (openError as { code?: unknown } | null)?.code === "EEXIST";
    return {
      ok: false,
      refusal: {
        path: archivePath,
        code: "archive-entry-unsafe",
        message: exists
          ? `archive entry "${name}" would write "${target}", but that name is already taken; nothing is overwritten`
          : `archive entry "${name}" could not be created: ${messageOf(openError)}`,
      },
    };
  }
  try {
    const streamed = await streamEntry(
      handle,
      out,
      archivePath,
      name,
      entry,
      inspected.dataOffset,
      limits,
    );
    await out.close();
    if (!streamed.ok) {
      // A refused entry removes its own partial file, so a failed extraction
      // leaves the destination exactly as it was.
      await fs.rm(target, { force: true }).catch(() => undefined);
      return { ok: false, refusal: streamed.refusal };
    }
    return { ok: true, file: { relativeName: entry.relativeName, sizeBytes: streamed.sizeBytes } };
  } catch (error) {
    await out.close().catch(() => undefined);
    await fs.rm(target, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Extract a planned archive under `destination`, which the caller owns and
 * wipes per attempt. Every entry that fails becomes a refusal and the remaining
 * entries still run; nothing is ever overwritten.
 */
export async function extractUnpacked(
  plan: Extract<UnpackPlan, { kind: "zip" }>,
  destination: string,
  limits: UnpackLimits,
): Promise<UnpackExtraction> {
  const refusals: ImportRefusalReport[] = [];
  const extracted: UnpackedFile[] = [];

  const archivePath = plan.archivePath;
  if (archivePath === undefined) {
    return {
      extracted,
      refusals: [
        {
          path: "",
          code: "archive-damaged",
          message: "the plan names no archive, so there is nothing to extract",
        },
      ],
    };
  }

  await fs.mkdir(destination, { recursive: true });
  const realRoot = await fs.realpath(destination);

  const handle = await openArchive(archivePath);
  if (handle === null) {
    return {
      extracted,
      refusals: [
        {
          path: archivePath,
          code: "archive-damaged",
          message: `"${archivePath}" cannot be opened for reading`,
        },
      ],
    };
  }

  try {
    const stats = await handle.stat();
    const read = await readArchive(handle, stats.size, archivePath, limits);
    if (!read.ok) {
      return {
        extracted,
        refusals: [{ path: archivePath, code: read.code, message: read.message }],
      };
    }
    const index = indexRecords(read.records);

    for (const entry of plan.entries) {
      let outcome: EntryOutcome;
      try {
        outcome = await extractEntry(
          handle,
          stats.size,
          archivePath,
          index,
          entry,
          realRoot,
          limits,
        );
      } catch (error) {
        outcome = {
          ok: false,
          refusal: {
            path: archivePath,
            code: writeRefusalFor(error),
            message: `archive entry "${displaySafe(entry.relativeName)}" could not be extracted: ${messageOf(error)}`,
          },
        };
      }
      if (outcome.ok) extracted.push(outcome.file);
      else refusals.push(outcome.refusal);
    }
    return { extracted, refusals };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
