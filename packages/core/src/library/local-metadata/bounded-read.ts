/**
 * Bounded text reads shared by the metadata reader and the NFO reader.
 *
 * The cap is a filesystem fact: a damaged or growing sidecar must never turn a
 * refresh into an unbounded allocation or block on a FIFO.
 */

import { constants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { isMissing, messageOf } from "../../errors.js";
import type { BoundedRead, BoundedTextResult, ReadContext } from "./types.js";
import { warning } from "./text.js";

/** `O_NOFOLLOW` does not exist everywhere; zero is the honest fallback. */
const NOFOLLOW =
  typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
/** A FIFO swapped in after the lstat must not block the open. */
const NONBLOCK = typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0;

/**
 * One bounded text read, shared by the metadata reader and the NFO reader.
 *
 * `O_NOFOLLOW` and a descriptor `isFile()` keep a symlink or a FIFO from
 * turning "read the sidecar" into "follow a stranger" or "wait for ever". The
 * byte over-read catches a file that grew after its size was checked, and a
 * refusal carries a reason rather than a sentence only, so a caller can count
 * it without parsing the message.
 */
export async function readBoundedTextFile(
  file: string,
  maxBytes: number,
): Promise<BoundedTextResult> {
  // `lstat` before `open`: opening a FIFO waits for a writer that may never
  // come, so a non-regular file must be refused before the open, not after.
  const linked = await fs.lstat(file).then(
    (stat) => ({ ok: true as const, stat }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!linked.ok) {
    return isMissing(linked.error)
      ? { ok: false, reason: "missing", message: `${file} does not exist` }
      : {
          ok: false,
          reason: "unreadable",
          message: `${file} could not be read: ${messageOf(linked.error)}`,
        };
  }
  if (!linked.stat.isFile()) {
    return {
      ok: false,
      reason: "not-a-regular-file",
      message: `${file} is not a regular file; not read`,
    };
  }
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return {
        ok: false,
        reason: "not-a-regular-file",
        message: `${file} is not a regular file; not read`,
      };
    }
    if (stat.size > maxBytes) {
      return {
        ok: false,
        reason: "over-cap",
        message: `${file} is ${stat.size} bytes, over the ${maxBytes}-byte cap; not read`,
        bytes: stat.size,
        cap: maxBytes,
      };
    }
    // One byte past the size we just checked, not one byte past the cap: a
    // 2 MiB reservation per sidecar is 32 MiB across the scan's 16 readers even
    // when every sidecar is a few hundred bytes. Reading `stat.size + 1` still
    // proves the file did not grow.
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const chunk = await handle.read(buffer, total, buffer.length - total, total);
      if (chunk.bytesRead === 0) break;
      total += chunk.bytesRead;
    }
    if (total > stat.size) {
      return {
        ok: false,
        reason: "grew-past-cap",
        message: `${file} grew while it was read; not parsed as half a document`,
        bytes: total,
        cap: maxBytes,
      };
    }
    return { ok: true, text: buffer.toString("utf8", 0, total) };
  } catch (error) {
    return {
      ok: false,
      reason: "unreadable",
      message: `${file} could not be read: ${messageOf(error)}`,
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readBoundedText(
  file: string,
  maxBytes: number,
  context: ReadContext,
): Promise<BoundedRead> {
  const read = await readBoundedTextFile(file, maxBytes);
  if (!read.ok) {
    context.warnings.push(warning(read.message));
    return { ok: false };
  }
  return read;
}

export { readBoundedText };
