/**
 * Rewriting the few tags a repair is allowed to touch.
 *
 * This is the only module that writes metadata bytes. It rewrites the
 * container it understands (FLAC Vorbis comments and MP3 ID3v2.3/v2.4), and
 * refuses everything else rather than guessing. The caller has already made a
 * byte-identical backup and journaled the intended change; this module only
 * assembles a new header and streams the untouched audio behind it through a
 * temporary file, so a failed write cannot leave a half-written original.
 */

import { promises as fs } from "node:fs";

import {
  FLAC_BLOCK_LAST,
  FLAC_BLOCK_TYPE,
  FLAC_HEADER_BYTES,
  FLAC_VORBIS_COMMENT_TYPE,
  ID3_FRAME_HEADER_BYTES,
  ID3_HEADER_BYTES,
  MAX_METADATA_BYTES,
  decodeId3Unsynchronisation,
  readVorbisComment,
} from "./tags.js";

const FLAC_PADDING_TYPE = 1;
const FLAC_MAX_BLOCK_BYTES = 0xffffff;
const COPY_BUFFER_BYTES = 4 * 1024 * 1024;
const MP3_DEFAULT_MAJOR = 3;
const ID3_FOOTER_FLAG = 0x10;
const ID3_TEXT_ENCODING_UTF16 = 1;
const ID3_TEXT_ENCODING_UTF8 = 3;
const MP3_TEXT_FRAMES = {
  TITLE: "TIT2",
  ALBUM: "TALB",
  ALBUMARTIST: "TPE2",
  ARTIST: "TPE1",
  GENRE: "TCON",
  COMPOSER: "TCOM",
  LABEL: "TPUB",
  ISRC: "TSRC",
  MEDIA: "TMED",
  DATE: "TDRC",
} as const;

/** Field name -> ID3 TXXX description for values without a universal frame. */
const MP3_TXXX_FIELDS = {
  MUSICBRAINZ_ALBUMID: "MusicBrainz Album Id",
  MUSICBRAINZ_RELEASEGROUPID: "MusicBrainz Release Group Id",
  MUSICBRAINZ_ARTISTID: "MusicBrainz Artist Id",
  MUSICBRAINZ_ALBUMARTISTID: "MusicBrainz Album Artist Id",
  MUSICBRAINZ_TRACKID: "MusicBrainz Release Track Id",
  MUSICBRAINZ_RECORDINGID: "MusicBrainz Recording Id",
  MUSICBRAINZ_ALBUMSTATUS: "MusicBrainz Album Status",
  MUSICBRAINZ_ALBUMTYPE: "MusicBrainz Album Type",
  CATALOGNUMBER: "CATALOGNUMBER",
  BARCODE: "BARCODE",
  RELEASECOUNTRY: "RELEASECOUNTRY",
  ORIGINALDATE: "ORIGINALDATE",
  RELEASETYPE: "RELEASETYPE",
} as const;

export type TagWriteChanges = Readonly<Record<string, string>>;

export class TagWriteError extends Error {
  readonly code: "unsupported-format" | "unsupported-tag" | "damaged-tag";

  constructor(code: TagWriteError["code"], message: string) {
    super(message);
    this.name = "TagWriteError";
    this.code = code;
  }
}

function syncsafe(buffer: Buffer, offset: number): number {
  return (
    ((buffer[offset] ?? 0) & 0x7f) * 0x200000 +
    ((buffer[offset + 1] ?? 0) & 0x7f) * 0x4000 +
    ((buffer[offset + 2] ?? 0) & 0x7f) * 0x80 +
    ((buffer[offset + 3] ?? 0) & 0x7f)
  );
}

function encodeSyncsafe(value: number): Buffer {
  return Buffer.from([
    (value >>> 21) & 0x7f,
    (value >>> 14) & 0x7f,
    (value >>> 7) & 0x7f,
    value & 0x7f,
  ]);
}

interface FlacBlock {
  readonly type: number;
  readonly body: Buffer;
}

interface FlacLayout {
  readonly blocks: readonly FlacBlock[];
  readonly audioOffset: number;
}

async function readFlacLayout(file: string, sizeBytes: number): Promise<FlacLayout | null> {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(FLAC_HEADER_BYTES);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead < header.length) return null;
    if (header.toString("latin1", 0, 4) !== "fLaC") return null;

    const blocks: FlacBlock[] = [];
    let totalMetadata = FLAC_HEADER_BYTES;
    let offset = FLAC_HEADER_BYTES;
    for (;;) {
      if (offset + FLAC_HEADER_BYTES > sizeBytes) return null;
      const blockHeader = Buffer.alloc(FLAC_HEADER_BYTES);
      const read = await handle.read(blockHeader, 0, blockHeader.length, offset);
      if (read.bytesRead < blockHeader.length) return null;
      const flags = blockHeader[0] ?? 0;
      const kind = flags & FLAC_BLOCK_TYPE;
      const length =
        ((blockHeader[1] ?? 0) << 16) | ((blockHeader[2] ?? 0) << 8) | (blockHeader[3] ?? 0);
      offset += FLAC_HEADER_BYTES;
      totalMetadata += FLAC_HEADER_BYTES + length;
      if (totalMetadata > MAX_METADATA_BYTES || length > MAX_METADATA_BYTES || offset + length > sizeBytes) {
        return null;
      }
      const body = Buffer.alloc(length);
      if ((await handle.read(body, 0, length, offset)).bytesRead < length) return null;
      blocks.push({ type: kind, body });
      offset += length;
      if ((flags & FLAC_BLOCK_LAST) !== 0) return { blocks, audioOffset: offset };
    }
  } finally {
    await handle.close();
  }
}

function encodeVorbisComment(changes: TagWriteChanges, existing: FlacBlock | undefined): Buffer {
  const comment = existing === undefined ? null : readVorbisComment(existing.body);
  if (existing !== undefined && comment === null) {
    throw new TagWriteError("damaged-tag", "the existing Vorbis comment block could not be read");
  }
  const vendor = comment?.vendor ?? "Freebootarr";
  const vendorBytes = Buffer.from(vendor, "utf8");
  const entries = comment === null ? [] : [...comment.entries];
  for (const [rawKey, value] of Object.entries(changes)) {
    const key = rawKey.toUpperCase();
    const index = entries.findIndex((entry) => entry.key === key);
    if (index === -1) entries.push({ key, value });
    else entries[index] = { key, value };
  }
  const entryBuffers = entries.map((entry) => Buffer.from(`${entry.key}=${entry.value}`, "utf8"));
  const vendorLength = Buffer.alloc(4);
  vendorLength.writeUInt32LE(vendorBytes.length, 0);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entryBuffers.length, 0);
  const parts: Buffer[] = [vendorLength, vendorBytes, count];
  for (const entry of entryBuffers) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(entry.length, 0);
    parts.push(length, entry);
  }
  return Buffer.concat(parts);
}

function encodeFlacBlock(type: number, body: Buffer, last: boolean): Buffer {
  if (body.length > FLAC_MAX_BLOCK_BYTES) {
    throw new TagWriteError("damaged-tag", "a FLAC metadata block would exceed the format's limit");
  }
  const header = Buffer.alloc(FLAC_HEADER_BYTES);
  header[0] = (last ? FLAC_BLOCK_LAST : 0) | (type & FLAC_BLOCK_TYPE);
  header[1] = (body.length >>> 16) & 0xff;
  header[2] = (body.length >>> 8) & 0xff;
  header[3] = body.length & 0xff;
  return Buffer.concat([header, body]);
}

function assembleFlacMetadata(
  blocks: readonly FlacBlock[],
  changes: TagWriteChanges,
  originalLength: number,
): Buffer {
  const existingComment = blocks.find((block) => block.type === FLAC_VORBIS_COMMENT_TYPE);
  const kept = blocks.filter(
    (block) => block.type !== FLAC_VORBIS_COMMENT_TYPE && block.type !== FLAC_PADDING_TYPE,
  );
  kept.push({ type: FLAC_VORBIS_COMMENT_TYPE, body: encodeVorbisComment(changes, existingComment) });

  const bodyLength = kept.reduce((total, block) => total + FLAC_HEADER_BYTES + block.body.length, 0);
  const room = originalLength - bodyLength;
  if (room >= FLAC_HEADER_BYTES) {
    kept.push({ type: FLAC_PADDING_TYPE, body: Buffer.alloc(room - FLAC_HEADER_BYTES) });
  }
  return Buffer.concat([
    Buffer.from("fLaC", "latin1"),
    ...kept.map((block, index) => encodeFlacBlock(block.type, block.body, index === kept.length - 1)),
  ]);
}

interface Id3Frame {
  readonly id: string;
  readonly flags: number;
  readonly body: Buffer;
}

interface Id3Layout {
  readonly major: 3 | 4;
  readonly frames: readonly Id3Frame[];
  readonly audioOffset: number;
}

async function readId3Layout(file: string, sizeBytes: number): Promise<Id3Layout> {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(ID3_HEADER_BYTES);
    const read = await handle.read(header, 0, header.length, 0);
    if (read.bytesRead < header.length || header.toString("latin1", 0, 3) !== "ID3") {
      return { major: MP3_DEFAULT_MAJOR, frames: [], audioOffset: 0 };
    }
    const major = header[3] ?? 0;
    if (major !== 3 && major !== 4) {
      throw new TagWriteError("unsupported-tag", "only ID3v2.3 and ID3v2.4 tags can be rewritten");
    }
    const flags = header[5] ?? 0;
    const unsyncTag = (flags & 0x80) !== 0;
    if (major === 3 && unsyncTag) {
      throw new TagWriteError("unsupported-tag", "an unsynchronised ID3v2.3 tag cannot be rewritten safely");
    }
    if ((flags & 0x40) !== 0) {
      throw new TagWriteError("unsupported-tag", "an ID3 extended header cannot be rewritten safely");
    }
    const size = syncsafe(header, 6);
    if (size > MAX_METADATA_BYTES || ID3_HEADER_BYTES + size > sizeBytes) {
      throw new TagWriteError("damaged-tag", "the ID3 tag length is outside the file");
    }
    const tag = Buffer.alloc(size);
    if ((await handle.read(tag, 0, size, ID3_HEADER_BYTES)).bytesRead < size) {
      throw new TagWriteError("damaged-tag", "the ID3 tag ended before its declared length");
    }
    const frames: Id3Frame[] = [];
    let offset = 0;
    while (offset + ID3_FRAME_HEADER_BYTES <= tag.length) {
      const id = tag.toString("latin1", offset, offset + 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const length =
        major === 4
          ? syncsafe(tag, offset + 4)
          : tag.readUInt32BE(offset + 4);
      if (length === 0 || offset + ID3_FRAME_HEADER_BYTES + length > tag.length) break;
      const rawFlags = tag.readUInt16BE(offset + 8);
      let body: Buffer = tag.subarray(
        offset + ID3_FRAME_HEADER_BYTES,
        offset + ID3_FRAME_HEADER_BYTES + length,
      );
      if (major === 4) {
        if ((rawFlags & (0x0008 | 0x0004)) !== 0) {
          throw new TagWriteError(
            "unsupported-tag",
            "a compressed or encrypted ID3v2.4 frame cannot be rewritten safely",
          );
        }
        if (unsyncTag || (rawFlags & 0x0002) !== 0) {
          body = decodeId3Unsynchronisation(body);
        }
        if ((rawFlags & 0x0001) !== 0) body = body.subarray(4);
        if ((rawFlags & 0x0040) !== 0) body = body.subarray(1);
      } else if ((rawFlags & (0x0080 | 0x0040 | 0x0020)) !== 0) {
        throw new TagWriteError(
          "unsupported-tag",
          "a compressed, encrypted or grouped ID3v2.3 frame cannot be rewritten safely",
        );
      }
      frames.push({ id, flags: 0, body });
      offset += ID3_FRAME_HEADER_BYTES + length;
    }
    const footer = (flags & ID3_FOOTER_FLAG) !== 0 ? ID3_HEADER_BYTES : 0;
    return { major, frames, audioOffset: ID3_HEADER_BYTES + size + footer };
  } finally {
    await handle.close();
  }
}

function encodeId3Text(value: string, major: 3 | 4): Buffer {
  if (major === 4) return Buffer.concat([Buffer.from([ID3_TEXT_ENCODING_UTF8]), Buffer.from(value, "utf8")]);
  const text = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, "utf16le")]);
  return Buffer.concat([Buffer.from([ID3_TEXT_ENCODING_UTF16]), text]);
}

function encodeId3Txxx(description: string, value: string, major: 3 | 4): Buffer {
  if (major === 4) {
    return Buffer.concat([
      Buffer.from([ID3_TEXT_ENCODING_UTF8]),
      Buffer.from(description, "utf8"),
      Buffer.from([0]),
      Buffer.from(value, "utf8"),
    ]);
  }
  return Buffer.concat([
    Buffer.from([ID3_TEXT_ENCODING_UTF16]),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(description, "utf16le"),
    Buffer.from([0, 0]),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(value, "utf16le"),
  ]);
}

function encodeId3Frame(id: string, body: Buffer, major: 3 | 4): Buffer {
  const header = Buffer.alloc(ID3_FRAME_HEADER_BYTES);
  header.write(id, 0, 4, "latin1");
  if (major === 4) encodeSyncsafe(body.length).copy(header, 4);
  else header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function txxxDescription(frame: Id3Frame): string | null {
  if (frame.id !== "TXXX" || frame.body.length === 0) return null;
  const encoding = frame.body[0] ?? 0;
  const width = encoding === ID3_TEXT_ENCODING_UTF16 || encoding === 2 ? 2 : 1;
  const start = 1;
  for (let index = start; index + width <= frame.body.length; index += width) {
    if (width === 2 && frame.body[index] === 0 && frame.body[index + 1] === 0) {
      const bytes = Buffer.from(frame.body.subarray(start, index));
      if (bytes.length % 2 !== 0) return null;
      if (encoding === 2) bytes.swap16();
      return bytes.toString("utf16le").replace(/^\uFEFF/, "");
    }
    if (width === 1 && frame.body[index] === 0) {
      return frame.body.subarray(start, index).toString(encoding === 3 ? "utf8" : "latin1");
    }
  }
  return null;
}

function decodeId3Text(body: Buffer): string {
  const encoding = body[0] ?? 0;
  const data = body.subarray(1);
  if (encoding === 3) return data.toString("utf8").replace(/\0+$/, "");
  if (encoding === 1 || encoding === 2) {
    let bytes = Buffer.from(data);
    if (encoding === 1 && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      bytes = bytes.subarray(2);
    } else if (encoding === 1 && bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      bytes = Buffer.from(bytes.subarray(2));
      bytes.swap16();
    } else if (encoding === 2) {
      bytes.swap16();
    }
    if (bytes.length % 2 !== 0) bytes = bytes.subarray(0, bytes.length - 1);
    return bytes.toString("utf16le").replace(/\0+$/, "");
  }
  return data.toString("latin1").replace(/\0+$/, "");
}

function numberedPair(
  value: string | undefined,
  existing: string | null,
): string | undefined {
  const [existingNumber, existingTotal] = (existing ?? "").split("/");
  const number = value ?? existingNumber;
  if (number === undefined || number.trim().length === 0) return undefined;
  return existingTotal !== undefined && existingTotal.length > 0
    ? `${number.trim()}/${existingTotal.trim()}`
    : number.trim();
}

function encodeId3Tag(
  frames: readonly Id3Frame[],
  changes: TagWriteChanges,
  major: 3 | 4,
): Buffer {
  const updated = new Set<string>();
  for (const field of Object.keys(MP3_TEXT_FRAMES) as (keyof typeof MP3_TEXT_FRAMES)[]) {
    if (changes[field] !== undefined) updated.add(MP3_TEXT_FRAMES[field]);
  }
  const trackChanged = changes.TRACKNUMBER !== undefined || changes.TRACKTOTAL !== undefined;
  const discChanged = changes.DISCNUMBER !== undefined || changes.DISCTOTAL !== undefined;
  if (trackChanged) updated.add("TRCK");
  if (discChanged) updated.add("TPOS");
  if (changes.DATE !== undefined) {
    updated.add("TDRC");
    updated.add("TYER");
    updated.add("TDAT");
    updated.add("TIME");
  }
  const updatedDescriptions = new Set<string>();
  for (const [field, description] of Object.entries(MP3_TXXX_FIELDS)) {
    if (changes[field] !== undefined) updatedDescriptions.add(description.toLowerCase());
  }
  const kept = frames.filter((frame) => {
    if (updated.has(frame.id)) return false;
    if (frame.id === "TXXX") {
      const description = txxxDescription(frame);
      if (description !== null && updatedDescriptions.has(description.toLowerCase())) return false;
    }
    return true;
  });
  const next: Id3Frame[] = [...kept];
  for (const field of Object.keys(MP3_TEXT_FRAMES) as (keyof typeof MP3_TEXT_FRAMES)[]) {
    const value = changes[field];
    if (value === undefined) continue;
    if (field === "DATE" && major === 3) {
      const year = value.slice(0, 4);
      if (/^\d{4}$/.test(year)) {
        next.push({ id: "TYER", flags: 0, body: encodeId3Text(year, major) });
        const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        if (full !== null) {
          const month = Number(full[2]);
          const day = Number(full[3]);
          if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            next.push({ id: "TDAT", flags: 0, body: encodeId3Text(`${full[3]}${full[2]}`, major) });
          }
        }
      }
    } else {
      next.push({ id: MP3_TEXT_FRAMES[field], flags: 0, body: encodeId3Text(value, major) });
    }
  }
  if (trackChanged) {
    const existingFrame = frames.find((frame) => frame.id === "TRCK");
    const existing = existingFrame === undefined ? null : decodeId3Text(existingFrame.body);
    const base = numberedPair(changes.TRACKNUMBER, existing);
    const number = base?.split("/")[0] ?? undefined;
    const total = changes.TRACKTOTAL ?? existing?.split("/")[1];
    const combined = number === undefined ? undefined : total !== undefined && total.length > 0 ? `${number}/${total}` : number;
    if (combined !== undefined) {
      next.push({ id: "TRCK", flags: 0, body: encodeId3Text(combined, major) });
    }
  }
  if (discChanged) {
    const existingFrame = frames.find((frame) => frame.id === "TPOS");
    const existing = existingFrame === undefined ? null : decodeId3Text(existingFrame.body);
    const base = numberedPair(changes.DISCNUMBER, existing);
    const number = base?.split("/")[0] ?? undefined;
    const total = changes.DISCTOTAL ?? existing?.split("/")[1];
    const combined = number === undefined ? undefined : total !== undefined && total.length > 0 ? `${number}/${total}` : number;
    if (combined !== undefined) {
      next.push({ id: "TPOS", flags: 0, body: encodeId3Text(combined, major) });
    }
  }
  for (const [field, description] of Object.entries(MP3_TXXX_FIELDS)) {
    const value = changes[field];
    if (value === undefined) continue;
    next.push({ id: "TXXX", flags: 0, body: encodeId3Txxx(description, value, major) });
  }
  const body = Buffer.concat(next.map((frame) => encodeId3Frame(frame.id, frame.body, major)));
  const header = Buffer.alloc(ID3_HEADER_BYTES);
  header.write("ID3", 0, 3, "latin1");
  header[3] = major;
  header[4] = 0;
  header[5] = 0;
  encodeSyncsafe(body.length).copy(header, 6);
  return Buffer.concat([header, body]);
}

async function rewriteWithTemp(file: string, head: Buffer, audioOffset: number): Promise<void> {
  const stat = await fs.stat(file);
  const temp = `${file}.freebootarr-${process.pid}-${Date.now()}.tmp`;
  const source = await fs.open(file, "r");
  try {
    const target = await fs.open(temp, "wx", stat.mode & 0o777);
    try {
      await target.writeFile(head);
      const buffer = Buffer.alloc(COPY_BUFFER_BYTES);
      let position = audioOffset;
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        await target.write(buffer, 0, bytesRead);
        position += bytesRead;
      }
      await target.sync();
    } finally {
      await target.close();
    }
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  } finally {
    await source.close();
  }
  try {
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

async function writeFlac(file: string, sizeBytes: number, changes: TagWriteChanges): Promise<void> {
  const layout = await readFlacLayout(file, sizeBytes);
  if (layout === null) {
    throw new TagWriteError("damaged-tag", "the file does not have a readable FLAC metadata header");
  }
  const metadata = assembleFlacMetadata(layout.blocks, changes, layout.audioOffset);
  await rewriteWithTemp(file, metadata, layout.audioOffset);
}

async function writeMp3(file: string, sizeBytes: number, changes: TagWriteChanges): Promise<void> {
  const layout = await readId3Layout(file, sizeBytes);
  const tag = encodeId3Tag(layout.frames, changes, layout.major);
  await rewriteWithTemp(file, tag, layout.audioOffset);
}

/** Rewrite only the named fields; the caller has already backed the file up. */
export async function writeTags(file: string, changes: TagWriteChanges): Promise<void> {
  const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
  const stat = await fs.stat(file);
  if (extension === ".flac") return writeFlac(file, stat.size, changes);
  if (extension === ".mp3") return writeMp3(file, stat.size, changes);
  throw new TagWriteError("unsupported-format", `tags cannot be rewritten in a ${extension || "tagless"} file`);
}
