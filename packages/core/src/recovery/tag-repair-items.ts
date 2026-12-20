/** Tag-repair backups under `<root>/.held/tag-repair/`. */

import { promises as fs } from "node:fs";
import path from "node:path";

import { lstatOrNull } from "../fs/lstat.js";
import { isWithinRoot } from "../import/guard.js";
import {
  HOLD_DIRECTORY,
  TAG_REPAIR_HOLD_DIRECTORY,
  relativeWithin,
} from "../import/target.js";
import { selectRecoverableTagWrites } from "../persist/index.js";
import type { Settings } from "../settings.js";
import { configuredRoots, expiryFor, type ResolvedItem } from "./shared.js";
import type { RecoveryChange } from "./types.js";

function parseChanges(json: string): RecoveryChange[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const changes: RecoveryChange[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.field !== "string" || typeof row.after !== "string") continue;
    changes.push({
      field: row.field,
      before: typeof row.before === "string" ? row.before : null,
      after: row.after,
    });
  }
  return changes;
}

function tagRepairId(id: number): string {
  return `tag-repair:${id}`;
}

/** The root a tag-repair backup belongs to, or null when it matches none. */
export function rootForTagWrite(
  row: { readonly path: string; readonly backup_path: string | null },
  roots: readonly string[],
): string | null {
  for (const root of roots) {
    const backupRoot = path.join(root, HOLD_DIRECTORY, TAG_REPAIR_HOLD_DIRECTORY);
    if (
      isWithinRoot(root, row.path) &&
      row.backup_path !== null &&
      relativeWithin(backupRoot, row.backup_path) !== null
    ) {
      return root;
    }
  }
  return null;
}

export async function tagRepairItems(
  settings: Settings,
  nowMs: number,
  retentionDays: number,
): Promise<ResolvedItem[]> {
  const items: ResolvedItem[] = [];
  const roots = configuredRoots(settings);
  for (const row of selectRecoverableTagWrites()) {
    if (row.backup_path === null) continue;
    let backupStat;
    try {
      backupStat = await lstatOrNull(row.backup_path);
    } catch {
      continue;
    }
    if (backupStat === null) continue;
    const root = rootForTagWrite(row, roots);
    let reason: string | null = null;
    if (root === null) reason = "outside-root";
    else if (!backupStat.isFile()) reason = "not-regular";
    else {
      try {
        const realRoot = await fs.realpath(root);
        const realBackup = await fs.realpath(row.backup_path);
        if (!isWithinRoot(path.join(realRoot, HOLD_DIRECTORY, TAG_REPAIR_HOLD_DIRECTORY), realBackup)) {
          reason = "outside-root";
        }
      } catch {
        reason = "unreadable";
      }
    }
    if (reason === null) {
      try {
        const targetStat = await lstatOrNull(row.path);
        if (targetStat !== null && !targetStat.isFile()) reason = "target-not-regular";
      } catch {
        reason = "target-unreadable";
      }
    }
    const createdAt = row.at;
    const expiresAt = expiryFor(createdAt, retentionDays);
    const expiresMs = expiresAt === null ? null : Date.parse(expiresAt);
    items.push({
      root: root ?? "",
      item: {
        id: tagRepairId(row.id),
        kind: "tag-repair",
        targetPath: row.path,
        backupPath: row.backup_path,
        sizeBytes: backupStat.isFile() ? backupStat.size : 0,
        createdAt,
        expiresAt,
        expired: expiresMs !== null && nowMs >= expiresMs,
        restorable: reason === null,
        reason,
        changes: parseChanges(row.changes_json),
      },
    });
  }
  return items;
}
