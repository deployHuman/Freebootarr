/**
 * Filesystem primitives for sidecars: bounded undo reads, backups and atomic
 * writes/restores through the shared helpers.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import { errnoOf } from "../../errors.js";
import {
  copyFileExclusive,
  restoreBackupAtomic as restoreBackupAtomicBase,
  writeFileAtomic as writeFileAtomicBase,
} from "../../fs/atomic.js";
import { SAFE_READ_FLAGS } from "../../fs/lstat.js";
import { reserveHoldBackup } from "../../import/hold-backup.js";
import { SUBTITLE_SIDECAR_HOLD_DIRECTORY } from "./types.js";

export function writeFileAtomic(target: string, bytes: Uint8Array): Promise<void> {
  return writeFileAtomicBase(target, bytes, "subtitle");
}

export function restoreBackupAtomic(backup: string, target: string): Promise<void> {
  return restoreBackupAtomicBase(backup, target, "subtitle-restore");
}

type SidecarRead =
  | { readonly ok: true; readonly bytes: Buffer }
  | { readonly ok: false; readonly reason: "missing" | "not-regular" | "changed" | "unreadable" };

/**
 * Read a sidecar for undo without following a link and without trusting its
 * current size. The journaled byte count and the format's cap both bound the
 * allocation; a file that grew while it was read is `changed`, not a short read.
 */
export async function readSidecarForUndo(
  file: string,
  expectedBytes: number | null,
  maxBytes: number,
): Promise<SidecarRead> {
  let handle;
  try {
    handle = await fs.open(file, SAFE_READ_FLAGS);
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT") return { ok: false, reason: "missing" };
    if (code === "ELOOP") return { ok: false, reason: "not-regular" };
    return { ok: false, reason: "unreadable" };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, reason: "not-regular" };
    if (stat.size > maxBytes || (expectedBytes !== null && stat.size !== expectedBytes)) {
      return { ok: false, reason: "changed" };
    }
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return { ok: false, reason: "changed" };
      offset += bytesRead;
    }
    const extra = Buffer.alloc(1);
    if ((await handle.read(extra, 0, 1, offset)).bytesRead > 0) {
      return { ok: false, reason: "changed" };
    }
    return { ok: true, bytes };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function backupTarget(root: string, target: string, mtimeMs: number, size: number): Promise<string> {
  const candidate = await reserveHoldBackup({
    root,
    target,
    subdirectory: SUBTITLE_SIDECAR_HOLD_DIRECTORY,
    label: "subtitle",
    fileNameOf: (relative) => `${path.basename(relative)}.${Math.floor(mtimeMs)}-${size}`,
  });
  await copyFileExclusive(target, candidate);
  return candidate;
}
