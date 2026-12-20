/**
 * The placement mechanisms — move, hardlink and copy — as one attempt each.
 * A copy never writes at the final name: bytes go to a dot-prefixed temporary
 * in the destination directory, are flushed and closed, and only then does the
 * final name appear through an operation that cannot replace.
 */

import { randomUUID } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { errnoOf } from "../../errors.js";
import { lstatOrNull } from "../../fs/lstat.js";
import { fileIdentity, isExpectedFile } from "../identity.js";
import type { FileIdentity } from "../types.js";
import { renameUnderLock, resolveConflict } from "./conflict.js";
import { describe, isLinkFallback, refusalFor } from "./errors.js";
import type { Attempt, PlaceOperations } from "./types.js";

const COPY_CHUNK = 1 << 20;

export async function linkFile(from: string, to: string): Promise<void> {
  // `fs.link` does not follow symlinks; the plan resolves a followed source to
  // its real path precisely so this stays a link between regular files.
  await fs.link(from, to);
}

export async function attemptLink(
  source: string,
  target: string,
  sourceStat: Stats,
  link: (from: string, to: string) => Promise<void>,
): Promise<Attempt> {
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      await link(source, target);
      return { type: "placed", how: "link", bytes: sourceStat.size, identity: fileIdentity(sourceStat), owned: true };
    } catch (error) {
      if (errnoOf(error) !== "EEXIST") {
        if (isLinkFallback(error)) return { type: "fallback" };
        return {
          type: "refused",
          code: refusalFor(error),
          message: `linking "${source}" to "${target}" failed: ${describe(error)}`,
        };
      }
      const resolution = await resolveConflict(source, target, sourceStat);
      if (resolution.kind === "retry") continue;
      if (resolution.kind === "adopted") {
        return {
          type: "placed",
          how: resolution.how,
          bytes: sourceStat.size,
          identity: resolution.identity,
          owned: false,
        };
      }
      return {
        type: "refused",
        code: "target-exists",
        message: `"${target}" appeared with different content after planning; import never overwrites`,
      };
    }
  }
  return {
    type: "refused",
    code: "target-exists",
    message: `"${target}" kept reappearing while it was compared; it was not adopted`,
  };
}

/**
 * A move is a rename that cannot replace. `rename(2)` replaces silently, so the
 * no-replace primitive is a link followed by removing the source name.
 */
export async function attemptMove(
  source: string,
  target: string,
  sourceStat: Stats,
  link: (from: string, to: string) => Promise<void>,
): Promise<Attempt> {
  const linked = await attemptLink(source, target, sourceStat, link);
  if (linked.type !== "placed") return linked;
  if (!linked.owned) return linked;
  try {
    const [current, published] = await Promise.all([lstatOrNull(source), lstatOrNull(target)]);
    if (published === null || !isExpectedFile(published, linked.identity) ||
      (current !== null && !isExpectedFile(current, linked.identity))) {
      return {
        type: "refused",
        code: "protected",
        message: `"${source}" or its new link changed during the move; the source was not removed`,
      };
    }
    if (current === null) return { ...linked, how: "move" };
    await fs.unlink(source);
  } catch (error) {
    // A source another worker already removed makes this a completed move; any
    // other failure leaves the downloader's name in place, so `how` must say
    // "link" rather than claim a move that did not happen.
    return errnoOf(error) === "ENOENT"
      ? { ...linked, how: "move" }
      : linked;
  }
  return { ...linked, how: "move" };
}

async function copyInto(
  source: string,
  destination: FileHandle,
  expected: FileIdentity,
  afterWrite?: (bytesWritten: number) => void,
): Promise<number> {
  const reader = await fs.open(source, "r");
  try {
    if (!isExpectedFile(await reader.stat(), expected)) {
      throw new Error("the source changed before it could be copied");
    }
    const buffer = Buffer.allocUnsafe(COPY_CHUNK);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await reader.read(buffer, 0, COPY_CHUNK, offset);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) {
        const { bytesWritten } = await destination.write(
          buffer,
          written,
          bytesRead - written,
          offset + written,
        );
        written += bytesWritten;
      }
      offset += bytesRead;
      afterWrite?.(offset);
    }
    if (!isExpectedFile(await reader.stat(), expected)) {
      throw new Error("the source changed while it was copied");
    }
    return offset;
  } finally {
    await reader.close();
  }
}

export async function attemptCopy(
  source: string,
  target: string,
  sourceStat: Stats,
  operations: PlaceOperations,
  freeBytes: (directory: string) => Promise<number | null>,
  link: (from: string, to: string) => Promise<void>,
): Promise<Attempt> {
  const directory = path.dirname(target);
  const available = await freeBytes(directory);
  if (available !== null && available < sourceStat.size) {
    return {
      type: "refused",
      code: "no-space",
      message: `"${directory}" has ${available} bytes free; the copy needs ${sourceStat.size}`,
    };
  }

  // Dot-prefixed and not media: media servers ignore it and so must our scan.
  const temporary = path.join(directory, `.freebootarr-${randomUUID()}.tmp`);
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(temporary, "wx", 0o666);
    const copied = await copyInto(source, handle, fileIdentity(sourceStat), operations.afterWrite);
    await handle.sync();
    await handle.close();
    handle = null;

    if (copied !== sourceStat.size) {
      return {
        type: "refused",
        code: "not-a-regular-file",
        message: `"${source}" changed while it was copied (${copied} of ${sourceStat.size} bytes)`,
      };
    }

    const identity = fileIdentity(await fs.lstat(temporary));
    for (let tries = 0; tries < 2; tries += 1) {
      try {
        await link(temporary, target);
        return { type: "placed", how: "copy", bytes: copied, identity, owned: true };
      } catch (error) {
        if (errnoOf(error) === "EEXIST") {
          const resolution = await resolveConflict(source, target, sourceStat);
          if (resolution.kind === "retry") continue;
          if (resolution.kind === "adopted") {
            return { type: "placed", how: resolution.how, bytes: copied, identity: resolution.identity, owned: false };
          }
          return {
            type: "refused",
            code: "target-exists",
            message: `"${target}" appeared with different content after planning; import never overwrites`,
          };
        }
        if (isLinkFallback(error)) {
          const resolution = await renameUnderLock(temporary, target, source, sourceStat);
          if (resolution.kind === "placed") {
            return { type: "placed", how: "copy", bytes: copied, identity, owned: true };
          }
          if (resolution.kind === "adopted") {
            return { type: "placed", how: resolution.how, bytes: copied, identity: resolution.identity, owned: false };
          }
          return {
            type: "refused",
            code: "target-exists",
            message: `"${target}" appeared with different content after planning; import never overwrites`,
          };
        }
        throw error;
      }
    }
    return {
      type: "refused",
      code: "target-exists",
      message: `"${target}" kept reappearing while it was compared; it was not adopted`,
    };
  } catch (error) {
    return {
      type: "refused",
      code: refusalFor(error),
      message: `copying "${source}" to "${target}" failed: ${describe(error)}`,
    };
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined);
    // No-op after the temporary became the target; the cleanup for every
    // failure, so a half-written file never keeps a visible name.
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}
