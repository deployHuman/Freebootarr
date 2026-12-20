/**
 * Fixture bytes for the library tests.
 *
 * A FLAC header and an MPEG frame with a Xing count are enough for the tag
 * reader and the duration rung; decoding audio is not the behaviour under test.
 * Keeping them here means the scan and adoption specs read the same album.
 */

import fs from "node:fs";
import path from "node:path";

export function flac(
  tags: Readonly<Record<string, string>>,
  options: {
    readonly sampleRate?: number;
    readonly bits?: number;
    readonly totalSamples?: number;
  } = {},
): Buffer {
  const sampleRate = options.sampleRate ?? 44_100;
  const bits = options.bits ?? 16;
  const totalSamples = options.totalSamples ?? sampleRate * 3;
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  const packed =
    (BigInt(sampleRate) << 44n) |
    (1n << 41n) |
    (BigInt(bits - 1) << 36n) |
    BigInt(totalSamples);
  streamInfo.writeBigUInt64BE(packed, 10);
  const streamHeader = Buffer.from([0x00, 0x00, 0x00, 34]);

  const vendor = Buffer.from("freebootarr-test", "utf8");
  const fields = Object.entries(tags).map(([key, value]) => Buffer.from(`${key}=${value}`, "utf8"));
  const comment = Buffer.alloc(
    4 + vendor.length + 4 + fields.reduce((sum, field) => sum + 4 + field.length, 0),
  );
  let offset = 0;
  comment.writeUInt32LE(vendor.length, offset);
  offset += 4;
  vendor.copy(comment, offset);
  offset += vendor.length;
  comment.writeUInt32LE(fields.length, offset);
  offset += 4;
  for (const field of fields) {
    comment.writeUInt32LE(field.length, offset);
    offset += 4;
    field.copy(comment, offset);
    offset += field.length;
  }
  const commentHeader = Buffer.from([
    0x84,
    (comment.length >> 16) & 0xff,
    (comment.length >> 8) & 0xff,
    comment.length & 0xff,
  ]);
  return Buffer.concat([Buffer.from("fLaC"), streamHeader, streamInfo, commentHeader, comment]);
}

/** A 128 kbps MPEG-1 Layer III frame with a Xing count, enough for duration. */
export function mp3(frames: number): Buffer {
  const header = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
  const body = Buffer.alloc(32 + 4 + 4 + 4 + 100);
  body.write("Xing", 32, "latin1");
  body.writeUInt32BE(0x01, 36);
  body.writeUInt32BE(frames, 40);
  return Buffer.concat([header, body]);
}

export function write(file: string, contents: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

/** Every path, size and byte under `root`, for the scan's read-only proof. */
export function signature(root: string): string {
  const parts: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        parts.push(`link ${path.relative(root, full)} -> ${fs.readlinkSync(full)}`);
      } else if (entry.isDirectory()) {
        parts.push(`dir ${path.relative(root, full)}`);
        visit(full);
      } else if (entry.isFile()) {
        parts.push(
          `file ${path.relative(root, full)} ${fs.statSync(full).size} ${fs.readFileSync(full).toString("base64")}`,
        );
      }
    }
  };
  visit(root);
  return parts.join("\n");
}
