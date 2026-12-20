import { ID3_FRAME_HEADER_BYTES, ID3_HEADER_BYTES } from "./types.js";

function decodeId3Text(data: Buffer, encoding: number): string {
  if (data.length === 0) return "";
  switch (encoding) {
    case 1: {
      const text = data.toString("utf16le");
      return text.replace(/^\uFEFF/, "");
    }
    case 2: {
      const swapped = Buffer.from(data);
      if (swapped.length % 2 !== 0) return "";
      swapped.swap16();
      return swapped.toString("utf16le");
    }
    case 3:
      return data.toString("utf8");
    default:
      return data.toString("latin1");
  }
}

/**
 * Reverse ID3 unsynchronisation: every 0xFF 0x00 pair in the frame data (or a
 * whole v2.3 tag) stands for the single byte 0xFF.
 */
export function decodeId3Unsynchronisation(data: Buffer): Buffer {
  let first = -1;
  for (let index = 0; index + 1 < data.length; index += 1) {
    if (data[index] === 0xff && data[index + 1] === 0x00) {
      first = index;
      break;
    }
  }
  if (first === -1) return data;
  const out = Buffer.allocUnsafe(data.length);
  let write = 0;
  for (let read = 0; read < data.length; read += 1) {
    out[write] = data[read] ?? 0;
    write += 1;
    if (data[read] === 0xff && data[read + 1] === 0x00) read += 1;
  }
  return out.subarray(0, write);
}

/** A null terminator is one byte in the single-byte encodings, two in UTF-16. */
export function splitTerminated(
  data: Buffer,
  start: number,
  encoding: number,
): { text: string; next: number } {
  const width = encoding === 1 || encoding === 2 ? 2 : 1;
  for (let index = start; index + width <= data.length; index += width) {
    if (width === 1 && data[index] === 0) {
      return { text: decodeId3Text(data.subarray(start, index), encoding), next: index + 1 };
    }
    if (width === 2 && data[index] === 0 && data[index + 1] === 0) {
      return { text: decodeId3Text(data.subarray(start, index), encoding), next: index + 2 };
    }
  }
  return { text: decodeId3Text(data.subarray(start), encoding), next: data.length };
}

export function parseId3Frames(tag: Buffer): Record<string, string> {
  const fields: Record<string, string> = {};
  const major = tag[3] ?? 0;
  const flags = tag[5] ?? 0;
  const syncsafe =
    ((tag[6] ?? 0) << 21) | ((tag[7] ?? 0) << 14) | ((tag[8] ?? 0) << 7) | (tag[9] ?? 0);
  if (major !== 3 && major !== 4) return fields;
  const unsyncTag = (flags & 0x80) !== 0;
  if (major === 3 && unsyncTag) return fields; // v2.3 tag-level unsync is refused by the writer.
  const end = Math.min(tag.length, ID3_HEADER_BYTES + syncsafe);
  let offset = ID3_HEADER_BYTES;
  while (offset + ID3_FRAME_HEADER_BYTES <= end) {
    const id = tag.toString("latin1", offset, offset + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size =
      major === 4
        ? ((tag[offset + 4] ?? 0) << 21) |
          ((tag[offset + 5] ?? 0) << 14) |
          ((tag[offset + 6] ?? 0) << 7) |
          (tag[offset + 7] ?? 0)
        : tag.readUInt32BE(offset + 4);
    const frameFlags = ((tag[offset + 8] ?? 0) << 8) | (tag[offset + 9] ?? 0);
    offset += ID3_FRAME_HEADER_BYTES;
    if (size <= 0 || offset + size > end) break;
    // Compression and encryption change the payload into something this reader
    // cannot interpret; an unknown frame is skipped, never guessed at.
    const unsupportedFlags =
      major === 4
        ? frameFlags & (0x0008 | 0x0004)
        : frameFlags & (0x0080 | 0x0040 | 0x0020);
    if (unsupportedFlags !== 0) {
      offset += size;
      continue;
    }
    let body: Buffer = tag.subarray(offset, offset + size);
    offset += size;
    if (major === 4) {
      if (unsyncTag || (frameFlags & 0x0002) !== 0) {
        body = decodeId3Unsynchronisation(body);
      }
      if ((frameFlags & 0x0001) !== 0) body = body.subarray(4);
      if ((frameFlags & 0x0040) !== 0) body = body.subarray(1);
    }
    if (body.length < 1) continue;
    const encoding = body[0] ?? 0;

    if (id === "TXXX") {
      const description = splitTerminated(body, 1, encoding);
      const value = decodeId3Text(body.subarray(description.next), encoding).trim();
      if (description.text.length > 0 && value.length > 0) {
        fields[`TXXX:${description.text}`] = value;
      }
      continue;
    }
    if (id === "UFID") {
      const owner = splitTerminated(body, 1, 0);
      const value = body
        .subarray(owner.next, owner.next + 64)
        .toString("latin1")
        .replace(/\0+$/, "");
      if (owner.text === "http://musicbrainz.org" && value.length > 0) {
        fields.UFID_MUSICBRAINZ = value;
      }
      continue;
    }
    if (id === "WXXX") {
      const description = splitTerminated(body, 1, encoding);
      const value = body
        .subarray(description.next)
        .toString("latin1")
        .replace(/\0+$/, "")
        .trim();
      if (description.text.length > 0 && value.length > 0) {
        fields[`WXXX:${description.text}`] = value;
      }
      continue;
    }
    if (id.startsWith("T")) {
      const value = decodeId3Text(body.subarray(1), encoding).trim();
      if (value.length > 0 && fields[id] === undefined) fields[id] = value;
    }
  }
  return fields;
}

/**
 * The text frames as the same names the FLAC reader produces, so the ladder
 * has one vocabulary. MusicBrainz ids live in TXXX descriptions on ID3.
 */
export function id3ToScanFields(frames: Readonly<Record<string, string>>): Record<string, string> {
  const fields: Record<string, string> = {};
  const copy = (from: string, to: string): void => {
    const value = frames[from];
    if (value !== undefined && fields[to] === undefined) fields[to] = value;
  };
  const copyNumbered = (from: string, numberField: string, totalField: string): void => {
    const value = frames[from];
    if (value === undefined) return;
    const [number, total] = value.split("/");
    if (number !== undefined && number.length > 0) fields[numberField] = number;
    if (total !== undefined && total.length > 0) fields[totalField] = total;
  };
  copy("TALB", "ALBUM");
  copy("TPE2", "ALBUMARTIST");
  copy("TPE1", "ARTIST");
  copy("TIT2", "TITLE");
  copyNumbered("TRCK", "TRACKNUMBER", "TRACKTOTAL");
  copyNumbered("TPOS", "DISCNUMBER", "DISCTOTAL");
  const tdrc = frames.TDRC;
  if (tdrc !== undefined) {
    fields.DATE = tdrc;
  } else if (frames.TYER !== undefined) {
    // ID3v2.3 splits a date across TYER (YYYY) and TDAT (DDMM). A reader that
    // only kept TYER made every full-date write look stale on the next pass.
    const year = frames.TYER;
    const tdat = frames.TDAT;
    let date = year;
    if (/^\d{4}$/.test(year) && tdat !== undefined && /^\d{4}$/.test(tdat)) {
      const day = Number(tdat.slice(0, 2));
      const month = Number(tdat.slice(2, 4));
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
    }
    fields.DATE = date;
  }
  copy("TCON", "GENRE");
  copy("TCOM", "COMPOSER");
  copy("TPUB", "LABEL");
  copy("TSRC", "ISRC");
  copy("TMED", "MEDIA");
  copy("TXXX:MusicBrainz Album Id", "MUSICBRAINZ_ALBUMID");
  copy("TXXX:MusicBrainz Album Artist Id", "MUSICBRAINZ_ALBUMARTISTID");
  copy("TXXX:MusicBrainz Artist Id", "MUSICBRAINZ_ARTISTID");
  copy("TXXX:MusicBrainz Release Group Id", "MUSICBRAINZ_RELEASEGROUPID");
  copy("TXXX:MusicBrainz Release Track Id", "MUSICBRAINZ_TRACKID");
  copy("TXXX:MusicBrainz Recording Id", "MUSICBRAINZ_RECORDINGID");
  copy("TXXX:MusicBrainz Album Status", "MUSICBRAINZ_ALBUMSTATUS");
  copy("TXXX:MusicBrainz Album Type", "MUSICBRAINZ_ALBUMTYPE");
  copy("TXXX:CATALOGNUMBER", "CATALOGNUMBER");
  copy("TXXX:BARCODE", "BARCODE");
  copy("TXXX:RELEASECOUNTRY", "RELEASECOUNTRY");
  copy("TXXX:ORIGINALDATE", "ORIGINALDATE");
  copy("TXXX:RELEASETYPE", "RELEASETYPE");
  copy("UFID_MUSICBRAINZ", "MUSICBRAINZ_RECORDINGID");
  return fields;
}
