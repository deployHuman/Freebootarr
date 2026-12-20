/** Upgrade holds under `<root>/.held/<relative target>/<mtime>-<size>`. */

import { promises as fs } from "node:fs";
import path from "node:path";

import { lstatOrNull } from "../fs/lstat.js";
import { isWithinRoot } from "../import/guard.js";
import { heldCopies } from "../import/held.js";
import {
  HOLD_DIRECTORY,
  METADATA_WRITE_HOLD_DIRECTORY,
  TAG_REPAIR_HOLD_DIRECTORY,
  holdTimestampPath,
  relativeWithin,
} from "../import/target.js";
import type { Settings } from "../settings.js";
import { configuredRoots, expiryFor, type ResolvedItem } from "./shared.js";

function importHoldId(holdPath: string): string {
  return `import-hold:${Buffer.from(holdPath, "utf8").toString("base64url")}`;
}

export function findImportHoldRoot(holdPath: string, roots: readonly string[]): {
  root: string;
  holdRoot: string;
  targetPath: string;
} | null {
  for (const root of roots) {
    const holdRoot = path.join(root, HOLD_DIRECTORY);
    const relative = relativeWithin(holdRoot, holdPath);
    if (relative === null) continue;
    const parts = relative.split(path.sep);
    if (
      parts.length < 2 ||
      parts[0] === TAG_REPAIR_HOLD_DIRECTORY ||
      parts[0] === METADATA_WRITE_HOLD_DIRECTORY
    ) {
      continue;
    }
    const targetRelative = path.dirname(relative);
    const targetPath = path.join(root, targetRelative);
    if (!isWithinRoot(root, targetPath)) continue;
    return { root, holdRoot, targetPath };
  }
  return null;
}

export async function importHoldItems(
  settings: Settings,
  nowMs: number,
  retentionDays: number,
): Promise<ResolvedItem[]> {
  const items: ResolvedItem[] = [];
  const seen = new Set<string>();
  for (const root of configuredRoots(settings)) {
    let holds;
    try {
      holds = await heldCopies(root);
    } catch {
      continue;
    }
    for (const hold of holds) {
      if (seen.has(hold.path)) continue;
      seen.add(hold.path);
      if (
        path.basename(path.dirname(hold.path)) === TAG_REPAIR_HOLD_DIRECTORY ||
        path.basename(path.dirname(hold.path)) === METADATA_WRITE_HOLD_DIRECTORY
      ) {
        continue;
      }
      let holdStat;
      try {
        holdStat = await lstatOrNull(hold.path);
      } catch {
        continue;
      }
      if (holdStat === null) continue;
      let reason: string | null = null;
      if (!holdStat.isFile()) reason = "not-regular";
      else {
        try {
          const realRoot = await fs.realpath(root);
          const realHoldRoot = path.join(realRoot, HOLD_DIRECTORY);
          const realHold = await fs.realpath(hold.path);
          if (!isWithinRoot(realHoldRoot, realHold)) reason = "outside-root";
        } catch {
          reason = "unreadable";
        }
      }
      if (reason === null) {
        const relative = relativeWithin(path.join(root, HOLD_DIRECTORY), hold.path);
        const parts = relative?.split(path.sep) ?? [];
        if (relative === null || parts.length < 2) reason = "misplaced";
        else {
          try {
            const targetStat = await lstatOrNull(hold.target);
            if (targetStat !== null && !targetStat.isFile()) reason = "target-not-regular";
          } catch {
            reason = "target-unreadable";
          }
        }
      }
      let heldAtMs = holdStat.mtimeMs;
      try {
        const markerPath = holdTimestampPath(hold.path);
        const marker = await lstatOrNull(markerPath);
        if (marker !== null && marker.isFile()) heldAtMs = marker.mtimeMs;
      } catch {
        // The fallback mtime is the documented compatibility path.
      }
      const createdAt = new Date(heldAtMs).toISOString();
      const expiresAt = expiryFor(createdAt, retentionDays);
      const expiresMs = expiresAt === null ? null : Date.parse(expiresAt);
      items.push({
        root,
        item: {
          id: importHoldId(hold.path),
          kind: "import-hold",
          targetPath: hold.target,
          backupPath: hold.path,
          sizeBytes: holdStat.isFile() ? holdStat.size : 0,
          createdAt,
          expiresAt,
          expired: expiresMs !== null && nowMs >= expiresMs,
          restorable: reason === null,
          reason,
          changes: [],
        },
      });
    }
  }
  return items;
}
