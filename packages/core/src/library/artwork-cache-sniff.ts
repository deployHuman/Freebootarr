/**
 * Image sniffing: what a body claims to be, decided from its own bytes.
 */

import fs from "node:fs/promises";

export interface ImageFacts {
  readonly mime: string;
  readonly ext: string;
  readonly width: number | null;
  readonly height: number | null;
}

function pngFacts(bytes: Uint8Array): ImageFacts | null {
  if (bytes.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (signature.some((value, index) => bytes[index] !== value)) return null;
  // The first chunk must be IHDR or the file is not a PNG a browser will draw.
  const isIhdr =
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
  if (!isIhdr) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { mime: "image/png", ext: "png", width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegFacts(bytes: Uint8Array): ImageFacts | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  let offset = 2;
  // Walk the segment markers, bounded by the buffer. A JPEG's dimensions live in
  // a start-of-frame segment, which may sit behind any number of other segments.
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return { mime: "image/jpeg", ext: "jpg", width: null, height: null };
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2) return { mime: "image/jpeg", ext: "jpg", width: null, height: null };
    const isStartOfFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
      return { mime: "image/jpeg", ext: "jpg", width, height };
    }
    offset += 2 + length;
  }
  return { mime: "image/jpeg", ext: "jpg", width: null, height: null };
}

function webpFacts(bytes: Uint8Array): ImageFacts | null {
  if (bytes.length < 30) return null;
  const ascii = (start: number, length: number): string =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  if (ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return null;
  const chunk = ascii(12, 4);
  if (chunk === "VP8X") {
    const width = 1 + (bytes[24] ?? 0) + ((bytes[25] ?? 0) << 8) + ((bytes[26] ?? 0) << 16);
    const height = 1 + (bytes[27] ?? 0) + ((bytes[28] ?? 0) << 8) + ((bytes[29] ?? 0) << 16);
    return { mime: "image/webp", ext: "webp", width, height };
  }
  if (chunk === "VP8 ") {
    const width = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
    const height = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
    return { mime: "image/webp", ext: "webp", width, height };
  }
  return { mime: "image/webp", ext: "webp", width: null, height: null };
}

/**
 * What a body claims to be, decided from its own bytes rather than a header a
 * provider controls. An HTML error page, a redirect body or a truncated file
 * therefore never lands in the cache with an image's name.
 */
export function sniffImage(bytes: Uint8Array): ImageFacts | null {
  return pngFacts(bytes) ?? jpegFacts(bytes) ?? webpFacts(bytes);
}

/**
 * The first twelve bytes are enough to tell the three stored formats apart.
 * `sniffImage` wants a whole header for dimensions; a serving check only needs
 * the signature, and reading twelve bytes per poster is cheap.
 */
function headMatchesMime(head: Uint8Array, mime: string): boolean {
  const at = (index: number): number => head[index] ?? -1;
  if (mime === "image/png") {
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => at(index) === value);
  }
  if (mime === "image/jpeg") return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
  if (mime === "image/webp") {
    return (
      at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
      at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
    );
  }
  return false;
}

export async function looksLikeStoredImage(file: string, mime: string): Promise<boolean> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(file, "r");
    const head = new Uint8Array(12);
    const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
    return headMatchesMime(head.subarray(0, bytesRead), mime);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
