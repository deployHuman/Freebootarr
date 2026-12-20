/**
 * Target inspection, root containment and plan op construction.
 *
 * The target state is the contract between preview and apply: the hash is
 * taken once while planning and compared again right before a write or undo,
 * so a file changed in between is refused rather than overwritten. Hashing
 * streams through a single descriptor instead of `readFile`, because a large
 * pre-existing sidecar or artwork file must not become an unbounded allocation.
 */

import { createHash } from "node:crypto";
import { constants as fsConstants, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { SAFE_READ_FLAGS, lstatOrNullQuiet } from "../../fs/lstat.js";
import { isMediaPath, isWithinRoot } from "../../import/guard.js";
import { realPathOfNearest } from "../../import/plan.js";
import { relativeWithin } from "../../import/target.js";
import type { CatalogGroup } from "../catalog.js";
import {
  METADATA_WRITE_ACTION,
  type MetadataWriteRefusalCode,
  type PlannedOp,
  type PlannedOpBase,
  type ResolvedRoot,
  type TargetState,
} from "./types.js";

const HASH_CHUNK_BYTES = 64 * 1024;

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function inspectTarget(file: string): Promise<TargetState | "unreadable"> {
  const stat = await lstatOrNullQuiet(file);
  if (stat === null) {
    return { exists: false, regular: true, bytes: null, sha256: null, stat: null };
  }
  if (!stat.isFile()) {
    return { exists: true, regular: false, bytes: null, sha256: null, stat };
  }
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file, SAFE_READ_FLAGS);
    const opened = await handle.stat();
    if (!opened.isFile()) {
      return { exists: true, regular: false, bytes: null, sha256: null, stat };
    }
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) {
      // The entry was replaced between the lstat and the open; the descriptor
      // is not the file this inspection was meant to describe.
      return "unreadable";
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(HASH_CHUNK_BYTES, Math.max(stat.size, 1)));
    let total = 0;
    while (total < stat.size) {
      const chunk = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - total), total);
      if (chunk.bytesRead === 0) {
        // The file shrank while it was hashed; a hash of bytes that are not
        // the file on disk would let apply/undo act on the wrong content.
        return "unreadable";
      }
      hash.update(buffer.subarray(0, chunk.bytesRead));
      total += chunk.bytesRead;
    }
    const probe = await handle.read(buffer, 0, 1, total);
    if (probe.bytesRead > 0) {
      // The file grew while it was hashed. Stop at the lstat size instead of
      // reading a growing file forever.
      return "unreadable";
    }
    return {
      exists: true,
      regular: true,
      bytes: stat.size,
      sha256: hash.digest("hex"),
      stat,
    };
  } catch {
    return "unreadable";
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function resolveRoot(input: string): Promise<ResolvedRoot | null> {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  try {
    const real = await fs.realpath(trimmed);
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) return null;
    const writable = await fs.access(real, fsConstants.W_OK).then(
      () => true,
      () => false,
    );
    return { real, writable };
  } catch {
    return null;
  }
}

export async function parentInsideRoot(root: string, target: string): Promise<boolean> {
  const parent = path.dirname(target);
  const resolved = await realPathOfNearest(parent);
  return resolved !== null && isWithinRoot(root, resolved);
}

export async function existingSidecar(
  directory: string,
  names: readonly string[],
): Promise<string | null> {
  let entries: string[];
  try {
    entries = await fs.readdir(directory);
  } catch {
    return null;
  }
  const byLower = new Map(entries.map((name) => [name.toLowerCase(), name] as const));
  for (const name of names) {
    const actual = byLower.get(name.toLowerCase());
    if (actual !== undefined) return path.join(directory, actual);
  }
  return null;
}

/**
 * The file a subject's sidecars are named after and placed beside.
 *
 * A subject's entries are the media file *and* every side file that travelled
 * with it — screenshots, the release NFO, subtitles — and they arrive newest
 * first, so the first path is routinely a `Screens/mpv-shot0007.jpg` left by a
 * release folder. The representative must be a media file, and when a folder
 * holds more than one (a sample beside the feature), the largest: sidecars
 * follow the feature, never whatever was imported last. With no media file at
 * all, the first in-root file still answers so a sidecar-only subject does not
 * lose its directory.
 */
export async function resolveRepresentativeFile(
  _group: CatalogGroup,
  files: readonly string[],
  root: string,
): Promise<string | null> {
  let largest: { readonly real: string; readonly size: number } | null = null;
  let fallback: string | null = null;
  for (const file of files) {
    let real: string;
    let stat: Stats;
    try {
      real = await fs.realpath(file);
      if (!isWithinRoot(root, real)) continue;
      stat = await fs.stat(real);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (fallback === null) fallback = real;
    if (!isMediaPath(real)) continue;
    if (largest === null || stat.size > largest.size) largest = { real, size: stat.size };
  }
  return largest?.real ?? fallback;
}

export function seriesDirectoryOf(file: string, localNfoPath: string | null): string {
  if (localNfoPath !== null && path.basename(localNfoPath).toLowerCase() === "tvshow.nfo") {
    return path.dirname(localNfoPath);
  }
  const parent = path.dirname(file);
  return /^(?:season\s*\d+|specials|s\d{1,3})$/i.test(path.basename(parent))
    ? path.dirname(parent)
    : parent;
}

export function refusal(
  base: PlannedOpBase,
  code: MetadataWriteRefusalCode,
  message: string,
): PlannedOp {
  return {
    ...base,
    action: METADATA_WRITE_ACTION.refuse,
    code,
    message,
    bytes: null,
    sha256: null,
    before: null,
    replacesExisting: false,
  };
}

export function skip(
  base: PlannedOpBase,
  code: MetadataWriteRefusalCode | "no-changes" | "artwork-not-cached",
  message: string | null,
): PlannedOp {
  return {
    ...base,
    action: METADATA_WRITE_ACTION.skip,
    code,
    message,
    bytes: null,
    sha256: null,
    before: null,
    replacesExisting: false,
  };
}

/**
 * True when the nearest existing directory above a target can be written to.
 * A target directory that does not exist yet (the library root's `.actors`
 * folder on its first write) is created on apply, so the check climbs to the
 * ancestor that exists instead of refusing a missing parent as read-only.
 */
export async function canCreateUnder(targetPath: string): Promise<boolean> {
  let directory = path.dirname(targetPath);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    try {
      const stat = await fs.stat(directory);
      if (!stat.isDirectory()) return false;
      return await fs.access(directory, fsConstants.W_OK).then(
        () => true,
        () => false,
      );
    } catch {
      const parent = path.dirname(directory);
      if (parent === directory) return false;
      directory = parent;
    }
  }
  return false;
}

export async function planWrite(
  base: PlannedOpBase,
  root: ResolvedRoot,
  bytes: Uint8Array,
  targetPath: string,
  mode: "overwrite" | "fill-missing" = "overwrite",
): Promise<PlannedOp> {
  const relative = relativeWithin(root.real, targetPath);
  if (relative === null) {
    return refusal(base, "outside-root", `"${targetPath}" is outside the configured library root`);
  }
  if (!(await parentInsideRoot(root.real, targetPath))) {
    return refusal(base, "outside-root", `"${path.dirname(targetPath)}" resolves outside the library root`);
  }
  if (!root.writable) {
    return refusal(base, "read-only-root", `the library root "${root.real}" is not writable`);
  }
  if (!(await canCreateUnder(targetPath))) {
    return refusal(base, "read-only-root", `"${path.dirname(targetPath)}" is not writable`);
  }
  const state = await inspectTarget(targetPath);
  if (state === "unreadable") {
    return refusal(base, "unreadable", `"${targetPath}" could not be read`);
  }
  if (state.exists && !state.regular) {
    return refusal(base, "not-regular", `"${targetPath}" is not a regular file`);
  }
  const sha256 = sha256Of(bytes);
  if (state.exists && state.sha256 === sha256) {
    return skip(base, "no-changes", null);
  }
  if (state.exists && mode === "fill-missing") {
    return skip(base, "no-changes", "existing file kept because metadata.mode is fill-missing");
  }
  return {
    ...base,
    targetPath,
    action: METADATA_WRITE_ACTION.write,
    code: null,
    message: null,
    bytes,
    sha256,
    before: state,
    replacesExisting: state.exists,
  };
}

export function sameBefore(current: TargetState, planned: TargetState): boolean {
  if (current.exists !== planned.exists) return false;
  if (!planned.exists) return true;
  return current.regular && planned.regular && current.sha256 === planned.sha256;
}
