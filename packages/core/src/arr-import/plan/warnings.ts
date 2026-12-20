/**
 * What the preview shows but never writes: path mappings that belong to the
 * source's own view, and the warnings and skipped rows collected across the
 * plan.
 */

import { normalisePath } from "../paths.js";
import { ARR_NOT_IMPORTED, type ArrKindDescriptor } from "../sources.js";
import type {
  ArrClientPlanItem,
  ArrFsCandidate,
  ArrPathMappingPlanItem,
  ArrSkipped,
  ArrSnapshot,
  ArrWarning,
} from "../types.js";
import { baseUrlOf } from "./primitives.js";

/**
 * Path mappings are shown, never written: the source's local path is its own
 * view, and this server's view is the one that matters.
 */
export function planPathMappings(
  snapshot: ArrSnapshot,
  clients: readonly ArrClientPlanItem[],
  fsCandidates: readonly ArrFsCandidate[],
  pathMappings: ArrPathMappingPlanItem[],
  warnings: ArrWarning[],
): void {
  for (const mapping of snapshot.remotePathMappings) {
    const client = clients.find((entry) => {
      try {
        return new URL(baseUrlOf(entry.settings)).hostname.toLowerCase() === mapping.host.toLowerCase();
      } catch {
        return false;
      }
    });
    if (client === undefined) continue;
    pathMappings.push({
      clientKey: client.key,
      host: mapping.host,
      remotePath: mapping.remotePath,
      localPath: mapping.localPath,
      localExists: fsCandidates.some(
        (candidate) =>
          candidate.writable && normalisePath(candidate.path) === normalisePath(mapping.localPath),
      ),
    });
  }
  if (pathMappings.length > 0) {
    warnings.push({
      code: "path-mappings",
      message:
        "the old app's folder maps are shown only; confirm them in the Folders step or with setup client-paths",
    });
  }
}

export function collectWarningsAndSkipped(
  snapshot: ArrSnapshot,
  descriptor: ArrKindDescriptor,
  skipped: ArrSkipped[],
  warnings: ArrWarning[],
): void {
  if (snapshot.truncated.length > 0) {
    warnings.push({
      code: "truncated",
      message: `some lists were capped; the preview names only the first rows the old app holds`,
    });
  }

  for (const what of ARR_NOT_IMPORTED[snapshot.kind]) {
    skipped.push({
      what,
      from: descriptor.label,
      why: "Freebootarr has no target for this in the settings import",
    });
  }
  for (const note of snapshot.notes) {
    warnings.push({ code: "read-note", message: note });
  }
}
