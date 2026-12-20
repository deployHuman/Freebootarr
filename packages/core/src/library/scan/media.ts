import path from "node:path";

import type { MediaType } from "../../domain.js";
import { MEDIA_EXTENSIONS, VIDEO_EXTENSIONS } from "../../import/guard.js";
import type { ScanItemInsert } from "../../persist/library-scan.js";
import type { IdentifiedFile } from "../identify.js";

export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set(
  MEDIA_EXTENSIONS.filter(
    (extension) => !(VIDEO_EXTENSIONS as readonly string[]).includes(extension),
  ),
);
export const VIDEO: ReadonlySet<string> = new Set(VIDEO_EXTENSIONS);

export function itemOf(identified: IdentifiedFile, mediaType: MediaType): ScanItemInsert {
  return {
    path: identified.file.path,
    mediaType,
    sizeBytes: identified.file.stat.size,
    identity: {
      dev: identified.file.stat.dev,
      ino: identified.file.stat.ino,
      mtimeMs: identified.file.stat.mtimeMs,
      sizeBytes: identified.file.stat.size,
    },
    rung: identified.rung,
    confidence: identified.confidence,
    subject: identified.subject,
    action: identified.action,
    reason: identified.reason,
    facts: identified.facts,
  };
}

export function mediaTypeForFile(
  file: string,
  fallback: MediaType,
  types: readonly MediaType[],
): MediaType {
  const extension = path.extname(file).toLowerCase();
  if (AUDIO_EXTENSIONS.has(extension) && types.includes("music")) return "music";
  if (VIDEO.has(extension)) {
    if (types.includes("movie")) return "movie";
    if (types.includes("tv")) return "tv";
  }
  return fallback;
}

export function itemsFor(
  identified: readonly IdentifiedFile[],
  fallback: MediaType,
  types: readonly MediaType[],
): ScanItemInsert[] {
  return identified.map((entry) =>
    itemOf(entry, mediaTypeForFile(entry.file.path, fallback, types)),
  );
}
