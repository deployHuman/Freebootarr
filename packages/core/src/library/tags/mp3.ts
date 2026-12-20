import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";

import { id3ToScanFields, parseId3Frames } from "./id3.js";
import {
  AUDIO_HEAD_BYTES,
  audioFacts,
  ID3_HEADER_BYTES,
  MAX_METADATA_BYTES,
  normaliseFields,
  type EmbeddedTags,
  type TagRefusalCallback,
} from "./types.js";

const MPEG1_LAYER3_BITRATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
] as const;
const MPEG2_LAYER3_BITRATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
] as const;
const MPEG1_SAMPLE_RATES = [44_100, 48_000, 32_000] as const;
const MPEG2_SAMPLE_RATES = [22_050, 24_000, 16_000] as const;
const MPEG25_SAMPLE_RATES = [11_025, 12_000, 8_000] as const;
const MPEG1_SAMPLES_PER_FRAME = 1_152;
const MPEG2_SAMPLES_PER_FRAME = 576;

interface Mp3Frame {
  readonly version: 1 | 2 | 25;
  readonly bitrateKbps: number;
  readonly sampleRate: number;
  readonly samplesPerFrame: number;
  readonly headerBytes: number;
  readonly offset: number;
}

function parseMp3Frame(data: Buffer, offset: number): Mp3Frame | null {
  if (offset + 4 > data.length) return null;
  const b1 = data[offset] ?? 0;
  const b2 = data[offset + 1] ?? 0;
  const b3 = data[offset + 2] ?? 0;
  if (b1 !== 0xff || (b2 & 0xe0) !== 0xe0) return null;
  const versionBits = (b2 >> 3) & 0x03;
  const layerBits = (b2 >> 1) & 0x03;
  if (versionBits === 1 || layerBits !== 1) return null;
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 25;
  const bitrateIndex = (b3 >> 4) & 0x0f;
  const sampleRateIndex = (b3 >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;
  const bitrateKbps =
    version === 1
      ? MPEG1_LAYER3_BITRATES[bitrateIndex]
      : MPEG2_LAYER3_BITRATES[bitrateIndex];
  const sampleRate =
    version === 1
      ? MPEG1_SAMPLE_RATES[sampleRateIndex]
      : version === 2
        ? MPEG2_SAMPLE_RATES[sampleRateIndex]
        : MPEG25_SAMPLE_RATES[sampleRateIndex];
  if (bitrateKbps === undefined || bitrateKbps <= 0 || sampleRate === undefined) return null;
  const padding = (b3 >> 1) & 0x01;
  const channels = (data[offset + 3] ?? 0) >> 6 === 3 ? 1 : 2;
  const sideInfo = version === 1 ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17;
  return {
    version,
    bitrateKbps,
    sampleRate,
    samplesPerFrame: version === 1 ? MPEG1_SAMPLES_PER_FRAME : MPEG2_SAMPLES_PER_FRAME,
    headerBytes: 4 + padding + sideInfo,
    offset,
  };
}

function xingFrameCount(data: Buffer, frame: Mp3Frame): number | null {
  const at = frame.offset + frame.headerBytes;
  if (at + 8 > data.length) return null;
  const marker = data.toString("latin1", at, at + 4);
  if (marker !== "Xing" && marker !== "Info") return null;
  const flags = data.readUInt32BE(at + 4);
  if ((flags & 0x01) === 0 || at + 12 > data.length) return null;
  const frames = data.readUInt32BE(at + 8);
  return frames > 0 ? frames : null;
}

/**
 * Fill `buffer` from `position`, or answer false when the file ends first.
 *
 * `FileHandle.read` may return fewer bytes than asked for at any size, so a
 * single call is a guess rather than a read. The tag walk needs the whole
 * region it was promised, or nothing.
 */
export async function readFully(
  handle: FileHandle,
  buffer: Buffer,
  position: number,
): Promise<boolean> {
  let read = 0;
  while (read < buffer.length) {
    const chunk = await handle.read(buffer, read, buffer.length - read, position + read);
    if (chunk.bytesRead === 0) return false;
    read += chunk.bytesRead;
  }
  return true;
}

export async function readMp3(
  file: string,
  sizeBytes: number,
  onRefusal?: TagRefusalCallback,
): Promise<EmbeddedTags | null> {
  const handle = await fs.open(file, "r");
  try {
    // Two reads, not one: the tag length is in the first ten bytes, and a
    // track's ID3 tag is a few kilobytes. Reading `MAX_METADATA_BYTES` per
    // track to find that length made a scan of an album read the album.
    const header = Buffer.alloc(ID3_HEADER_BYTES);
    const read = await handle.read(header, 0, header.length, 0);
    if (read.bytesRead < ID3_HEADER_BYTES) return null;

    let fields: Record<string, string> = {};
    let audioStart = 0;
    if (header.toString("latin1", 0, 3) === "ID3") {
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
      const tag = Buffer.alloc(ID3_HEADER_BYTES + tagSize);
      if (!(await readFully(handle, tag, 0))) return null;
      fields = id3ToScanFields(parseId3Frames(tag));
      audioStart = ID3_HEADER_BYTES + tagSize;
      if (header[5] !== undefined && (header[5] & 0x10) !== 0) audioStart += ID3_HEADER_BYTES;
    }

    const audioHead = Buffer.alloc(
      Math.min(AUDIO_HEAD_BYTES, Math.max(0, sizeBytes - audioStart)),
    );
    const audioRead = await handle.read(audioHead, 0, audioHead.length, audioStart);
    let frame: Mp3Frame | null = null;
    for (let index = 0; index + 4 <= audioRead.bytesRead; index += 1) {
      frame = parseMp3Frame(audioHead, index);
      if (frame !== null) break;
    }
    if (frame === null) return null;

    const frames = xingFrameCount(audioHead, frame);
    const durationMs =
      frames !== null
        ? Math.round(((frames * frame.samplesPerFrame) / frame.sampleRate) * 1000)
        : Math.round(((sizeBytes - audioStart - frame.offset) * 8) / frame.bitrateKbps);
    const normalised = normaliseFields(fields);
    return {
      fields: normalised,
      audio: audioFacts(normalised, {
        lossless: false,
        bitrateKbps: frame.bitrateKbps,
        bitDepth: null,
        sampleRate: frame.sampleRate,
        durationMs: durationMs > 0 ? durationMs : null,
      }),
    };
  } finally {
    await handle.close();
  }
}
