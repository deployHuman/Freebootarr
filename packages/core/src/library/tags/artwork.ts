import { promises as fs } from "node:fs";
import path from "node:path";

import { splitTerminated } from "./id3.js";
import {
  FLAC_BLOCK_LAST,
  FLAC_BLOCK_TYPE,
  FLAC_HEADER_BYTES,
  ID3_FRAME_HEADER_BYTES,
  ID3_HEADER_BYTES,
  inside,
  MAX_ARTWORK_BYTES,
  MAX_METADATA_BYTES,
  type ArtworkCapReporter,
  type EmbeddedArtwork,
  type TagRefusalCallback,
} from "./types.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function imageMimeOf(declared: string, data: Buffer): string | null {
  const normal = declared.trim().toLowerCase().replace(/^image\/jpg$/, "image/jpeg");
  if (normal === "image/jpeg" || normal === "image/png" || normal === "image/webp") {
    return normal;
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (data.length >= PNG_MAGIC.length && data.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return "image/png";
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString("latin1") === "RIFF" &&
    data.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/** The APIC body, with its own MIME or a signature sniff. */
function apicFromBody(body: Buffer, onOverCap?: ArtworkCapReporter): EmbeddedArtwork | null {
  if (body.length < 4) return null;
  const encoding = body[0] ?? 0;
  const mimeEnd = body.indexOf(0, 1);
  if (mimeEnd < 0) return null;
  const declaredMime = body.subarray(1, mimeEnd).toString("latin1");
  const afterMime = mimeEnd + 1;
  if (afterMime >= body.length) return null;
  // One picture-type byte, then a description terminated by the encoding's
  // own width, then the image bytes themselves.
  const description = splitTerminated(body, afterMime + 1, encoding);
  const data = body.subarray(description.next);
  if (data.length === 0 || data.length > MAX_ARTWORK_BYTES) {
    if (data.length > MAX_ARTWORK_BYTES) onOverCap?.(data.length, MAX_ARTWORK_BYTES);
    return null;
  }
  const mime = imageMimeOf(declaredMime, data);
  if (mime === null) return null;
  return { mime, data: Buffer.from(data) };
}

/** A FLAC PICTURE metadata block (type 6), read in the format's own order. */
function flacPicture(body: Buffer, onOverCap?: ArtworkCapReporter): EmbeddedArtwork | null {
  if (body.length < 32) return null;
  let offset = 0;
  offset += 4; // picture type
  if (!inside(body, offset, 4)) return null;
  const mimeLength = body.readUInt32BE(offset);
  offset += 4;
  if (mimeLength === 0 || !inside(body, offset, mimeLength)) return null;
  const declaredMime = body.subarray(offset, offset + mimeLength).toString("latin1");
  offset += mimeLength;
  if (!inside(body, offset, 4)) return null;
  const descriptionLength = body.readUInt32BE(offset);
  offset += 4;
  if (!inside(body, offset, descriptionLength)) return null;
  offset += descriptionLength;
  // width, height, depth, colours are four 32-bit words.
  if (!inside(body, offset, 16)) return null;
  offset += 16;
  if (!inside(body, offset, 4)) return null;
  const dataLength = body.readUInt32BE(offset);
  offset += 4;
  if (dataLength === 0 || dataLength > MAX_ARTWORK_BYTES) {
    if (dataLength > MAX_ARTWORK_BYTES) onOverCap?.(dataLength, MAX_ARTWORK_BYTES);
    return null;
  }
  if (!inside(body, offset, dataLength)) return null;
  const data = body.subarray(offset, offset + dataLength);
  const mime = imageMimeOf(declaredMime, data);
  return mime === null ? null : { mime, data: Buffer.from(data) };
}

async function readId3Artwork(
  file: string,
  sizeBytes: number,
  onRefusal?: TagRefusalCallback,
): Promise<EmbeddedArtwork | null> {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(ID3_HEADER_BYTES);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead < header.length) return null;
    if (header.toString("latin1", 0, 3) !== "ID3") return null;
    const major = header[3] ?? 0;
    if (major !== 3 && major !== 4) return null;
    const tagSize =
      ((header[6] ?? 0) << 21) |
      ((header[7] ?? 0) << 14) |
      ((header[8] ?? 0) << 7) |
      (header[9] ?? 0);
    if (tagSize < 0 || tagSize > MAX_METADATA_BYTES || ID3_HEADER_BYTES + tagSize > sizeBytes) {
      if (tagSize > MAX_METADATA_BYTES) {
        onRefusal?.({
          path: file,
          reason: "id3-tag-too-large",
          bytes: tagSize,
          cap: MAX_METADATA_BYTES,
        });
      }
      return null;
    }
    // Walk the frame table with 10-byte header reads and read only the APIC
    // body. The old path buffered the whole tag (up to 16 MiB) and then copied
    // the image out of it, so one dashboard tile could cost 24 MiB.
    const reportOverCap = (bytes: number, cap: number): void => {
      onRefusal?.({ path: file, reason: "artwork-too-large", bytes, cap });
    };
    const syncsafe = (buffer: Buffer, at: number): number =>
      ((buffer[at] ?? 0) << 21) |
      ((buffer[at + 1] ?? 0) << 14) |
      ((buffer[at + 2] ?? 0) << 7) |
      (buffer[at + 3] ?? 0);
    const end = ID3_HEADER_BYTES + tagSize;
    let offset = ID3_HEADER_BYTES;
    const flags = header[5] ?? 0;
    if ((flags & 0x80) !== 0) return null;
    const bodyLimit = MAX_ARTWORK_BYTES + 256 * 1024;
    while (offset + ID3_FRAME_HEADER_BYTES <= end) {
      const frameHeader = Buffer.alloc(ID3_FRAME_HEADER_BYTES);
      const read = await handle.read(frameHeader, 0, frameHeader.length, offset);
      if (read.bytesRead < frameHeader.length) return null;
      const id = frameHeader.toString("latin1", 0, 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) return null;
      const size = major === 4 ? syncsafe(frameHeader, 4) : frameHeader.readUInt32BE(4);
      const frameFlags = frameHeader.readUInt16BE(8);
      offset += ID3_FRAME_HEADER_BYTES;
      if (size <= 0 || offset + size > end) return null;
      if (id !== "APIC" || (frameFlags & 0x0040) !== 0 || (frameFlags & 0x0002) !== 0) {
        offset += size;
        continue;
      }
      if (size > bodyLimit) {
        reportOverCap(size, MAX_ARTWORK_BYTES);
        return null;
      }
      const body = Buffer.alloc(size);
      const bodyRead = await handle.read(body, 0, size, offset);
      if (bodyRead.bytesRead < size) return null;
      return apicFromBody(body, reportOverCap);
    }
    return null;
  } finally {
    await handle.close();
  }
}

async function readFlacArtwork(
  file: string,
  sizeBytes: number,
  onRefusal?: TagRefusalCallback,
): Promise<EmbeddedArtwork | null> {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(FLAC_HEADER_BYTES);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead < header.length) return null;
    if (header.toString("latin1", 0, 4) !== "fLaC") return null;
    let offset = FLAC_HEADER_BYTES;
    for (;;) {
      if (offset + FLAC_HEADER_BYTES > sizeBytes) return null;
      const blockHeader = Buffer.alloc(FLAC_HEADER_BYTES);
      const read = await handle.read(blockHeader, 0, blockHeader.length, offset);
      if (read.bytesRead < blockHeader.length) return null;
      const type = blockHeader[0] ?? 0;
      const last = (type & FLAC_BLOCK_LAST) !== 0;
      const kind = type & FLAC_BLOCK_TYPE;
      const length =
        ((blockHeader[1] ?? 0) << 16) | ((blockHeader[2] ?? 0) << 8) | (blockHeader[3] ?? 0);
      offset += FLAC_HEADER_BYTES;
      if (length < 0 || length > MAX_METADATA_BYTES || offset + length > sizeBytes) {
        if (length > MAX_METADATA_BYTES) {
          onRefusal?.({
            path: file,
            reason: "flac-block-too-large",
            bytes: length,
            cap: MAX_METADATA_BYTES,
          });
        }
        return null;
      }
      if (kind === 6) {
        const body = Buffer.alloc(length);
        const bodyRead = await handle.read(body, 0, length, offset);
        if (bodyRead.bytesRead === length) {
          const artwork = flacPicture(body, (bytes, cap) => {
            onRefusal?.({
              path: file,
              reason: "artwork-too-large",
              bytes,
              cap,
            });
          });
          if (artwork !== null) return artwork;
        }
      }
      offset += length;
      if (last) return null;
    }
  } finally {
    await handle.close();
  }
}

/**
 * The cover a media file carries inside itself. This is the local-first answer
 * for libraries copied without sidecar images; it reads only the container's
 * metadata and never decodes audio.
 */
export async function readEmbeddedArtwork(
  file: string,
  sizeBytes = Number.MAX_SAFE_INTEGER,
  onRefusal?: TagRefusalCallback,
): Promise<EmbeddedArtwork | null> {
  const extension = path.extname(file).toLowerCase();
  try {
    if (extension === ".flac") return await readFlacArtwork(file, sizeBytes, onRefusal);
    if (extension === ".mp3") return await readId3Artwork(file, sizeBytes, onRefusal);
    return null;
  } catch {
    return null;
  }
}
