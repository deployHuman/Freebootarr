/**
 * Backup and atomic replace primitives for the library metadata writer.
 *
 * Every mutation goes through a temporary file in the target's own directory
 * and a rename, so a crash leaves either the old file or the new one, never a
 * half-written sidecar. Existing targets are copied under `.held/metadata-write`
 * first with exclusive-create semantics so two runs cannot share a backup.
 */

import type { Stats } from "node:fs";
import path from "node:path";

import {
  copyFileExclusive,
  restoreBackupAtomic as restoreBackupAtomicBase,
  writeFileAtomic as writeFileAtomicBase,
} from "../../fs/atomic.js";
import { reserveHoldBackup } from "../../import/hold-backup.js";
import { METADATA_WRITE_HOLD_DIRECTORY } from "../../import/target.js";

export function writeFileAtomic(target: string, bytes: Uint8Array): Promise<void> {
  return writeFileAtomicBase(target, bytes, "metadata");
}

export function restoreBackupAtomic(backup: string, target: string): Promise<void> {
  return restoreBackupAtomicBase(backup, target, "metadata-restore");
}

export async function backupTarget(root: string, target: string, stat: Stats): Promise<string> {
  const candidate = await reserveHoldBackup({
    root,
    target,
    subdirectory: METADATA_WRITE_HOLD_DIRECTORY,
    label: "metadata",
    fileNameOf: (relative) => `${path.basename(relative)}.${Math.floor(stat.mtimeMs)}-${stat.size}`,
  });
  await copyFileExclusive(target, candidate);
  return candidate;
}
