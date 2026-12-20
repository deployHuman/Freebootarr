/**
 * The OpenSubtitles movie hash: file size plus the sum of little-endian 64-bit
 * words from the first and last 64 KiB, modulo 2^64, as 16 lowercase hex
 * digits. Reading the file is the only media access a lookup makes, and it is
 * read-only.
 */

import { promises as fs } from "node:fs";

const CHUNK = 65_536;
const MASK = 0xffff_ffff_ffff_ffffn;

async function checksumAt(handle: fs.FileHandle, offset: number, length: number): Promise<bigint> {
  if (length <= 0) return 0n;
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  if (bytesRead <= 0) return 0n;
  const actual = buffer.subarray(0, bytesRead);
  const padding = (8 - (actual.length % 8)) % 8;
  const padded = padding === 0 ? actual : Buffer.concat([actual, Buffer.alloc(padding)]);
  let sum = 0n;
  for (let offset = 0; offset + 8 <= padded.length; offset += 8) {
    sum = (sum + padded.readBigUInt64LE(offset)) & MASK;
  }
  return sum;
}

export async function openSubtitlesHash(filePath: string): Promise<string | null> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, "r");
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0) return null;
    const size = BigInt(stat.size);
    const chunk = Math.min(CHUNK, stat.size);
    const head = await checksumAt(handle, 0, chunk);
    const tail = await checksumAt(handle, Math.max(stat.size - chunk, 0), chunk);
    return ((size + head + tail) & MASK).toString(16).padStart(16, "0");
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
