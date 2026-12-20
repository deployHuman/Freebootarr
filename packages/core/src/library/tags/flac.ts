import { promises as fs } from "node:fs";

import {
  audioFacts,
  FLAC_BLOCK_LAST,
  FLAC_BLOCK_TYPE,
  FLAC_HEADER_BYTES,
  FLAC_STREAMINFO_BYTES,
  FLAC_STREAMINFO_TYPE,
  FLAC_VORBIS_COMMENT_TYPE,
  inside,
  MAX_METADATA_BYTES,
  normaliseFields,
  type EmbeddedTags,
  type TagRefusalCallback,
  type VorbisComment,
} from "./types.js";

/** The 20/3/5/36-bit packed STREAMINFO fields. */
function parseFlacStreamInfo(block: Buffer): {
  bitDepth: number;
  sampleRate: number;
  durationMs: number | null;
} | null {
  if (block.length < FLAC_STREAMINFO_BYTES) return null;
  // Bytes 10..17 hold sample rate (20), channels (3), bit depth (5) and total
  // samples (36); read the 64-bit word once rather than shifting three times.
  const packed = block.readBigUInt64BE(10);
  const sampleRate = Number((packed >> 44n) & 0xfffffn);
  const bitDepth = Number((packed >> 36n) & 0x1fn) + 1;
  const totalSamples = Number(packed & 0xfffffffffn);
  const durationMs =
    sampleRate > 0 && totalSamples > 0
      ? Math.round((totalSamples / sampleRate) * 1000)
      : null;
  return { bitDepth, sampleRate, durationMs };
}

/** The vendor string and ordered entries of one Vorbis comment block. */
export function readVorbisComment(block: Buffer): VorbisComment | null {
  if (block.length < 8) return null;
  const vendorLength = block.readUInt32LE(0);
  if (!inside(block, 4, vendorLength) || !inside(block, 4 + vendorLength, 4)) return null;
  const vendor = block.subarray(4, 4 + vendorLength).toString("utf8");
  const count = block.readUInt32LE(4 + vendorLength);
  let offset = 8 + vendorLength;
  const entries: { key: string; value: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    if (!inside(block, offset, 4)) break;
    const length = block.readUInt32LE(offset);
    offset += 4;
    if (!inside(block, offset, length)) break;
    const text = block.subarray(offset, offset + length).toString("utf8");
    offset += length;
    const equals = text.indexOf("=");
    if (equals <= 0) continue;
    entries.push({
      key: text.slice(0, equals).trim().toUpperCase(),
      value: text.slice(equals + 1).trim(),
    });
  }
  return { vendor, entries };
}

/** The scan's first-value view of the ordered entries. */
function parseVorbisComments(block: Buffer): Record<string, string> {
  const fields: Record<string, string> = {};
  const comment = readVorbisComment(block);
  if (comment === null) return fields;
  for (const entry of comment.entries) {
    if (entry.key.length > 0 && entry.value.length > 0 && fields[entry.key] === undefined) {
      fields[entry.key] = entry.value;
    }
  }
  return fields;
}

export async function readFlac(
  file: string,
  sizeBytes: number,
  onRefusal?: TagRefusalCallback,
): Promise<EmbeddedTags | null> {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(FLAC_HEADER_BYTES);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead < header.length) return null;
    if (header.toString("latin1", 0, 4) !== "fLaC") return null;

    let offset = FLAC_HEADER_BYTES;
    let fields: Record<string, string> = {};
    let streamInfo: ReturnType<typeof parseFlacStreamInfo> = null;
    for (;;) {
      if (offset + FLAC_HEADER_BYTES > sizeBytes) break;
      const blockHeader = Buffer.alloc(FLAC_HEADER_BYTES);
      const read = await handle.read(blockHeader, 0, blockHeader.length, offset);
      if (read.bytesRead < blockHeader.length) break;
      const type = blockHeader[0] ?? 0;
      const last = (type & FLAC_BLOCK_LAST) !== 0;
      const kind = type & FLAC_BLOCK_TYPE;
      const length =
        ((blockHeader[1] ?? 0) << 16) | ((blockHeader[2] ?? 0) << 8) | (blockHeader[3] ?? 0);
      offset += FLAC_HEADER_BYTES;
      if (length < 0 || length > MAX_METADATA_BYTES || offset + length > sizeBytes) {
        // A block over the cap is the one case worth telling the caller about;
        // a block that runs past the file is damage, not a bound.
        if (length > MAX_METADATA_BYTES) {
          onRefusal?.({
            path: file,
            reason: "flac-block-too-large",
            bytes: length,
            cap: MAX_METADATA_BYTES,
          });
        }
        break;
      }
      // Skip every block this reader does not consume — a PICTURE is admitted
      // up to the metadata cap and is several megabytes, and `readFlac` only
      // ever needs STREAMINFO and the comment block. Reading by offset is what
      // `readFlacArtwork` already did; allocating a cover to ignore it was the
      // scan's largest per-track peak.
      if (kind !== FLAC_STREAMINFO_TYPE && kind !== FLAC_VORBIS_COMMENT_TYPE) {
        offset += length;
        if (last) break;
        continue;
      }
      const body = Buffer.alloc(length);
      const bodyRead = await handle.read(body, 0, length, offset);
      if (bodyRead.bytesRead < length) break;
      if (kind === FLAC_STREAMINFO_TYPE) {
        streamInfo = parseFlacStreamInfo(body);
      } else if (kind === FLAC_VORBIS_COMMENT_TYPE) {
        fields = { ...fields, ...parseVorbisComments(body) };
      }
      offset += length;
      if (last) break;
    }
    if (streamInfo === null) return null;

    const normalised = normaliseFields(fields);
    const durationMs = streamInfo.durationMs;
    const bitrateKbps =
      durationMs !== null && durationMs > 0
        ? Math.round((sizeBytes * 8) / (durationMs / 1000) / 1000)
        : null;
    return {
      fields: normalised,
      audio: audioFacts(normalised, {
        lossless: true,
        bitrateKbps,
        bitDepth: streamInfo.bitDepth,
        sampleRate: streamInfo.sampleRate,
        durationMs,
      }),
    };
  } finally {
    await handle.close();
  }
}
