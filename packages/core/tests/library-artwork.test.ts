import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { readEmbeddedArtwork } from "../src/library/tags.js";

function flacWithPicture(): Buffer {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("poster", "latin1"),
  ]);
  const mime = Buffer.from("image/png", "latin1");
  const body = Buffer.alloc(4 + 4 + mime.length + 4 + 16 + 4 + png.length);
  let offset = 0;
  body.writeUInt32BE(3, offset); // front cover
  offset += 4;
  body.writeUInt32BE(mime.length, offset);
  offset += 4;
  mime.copy(body, offset);
  offset += mime.length;
  body.writeUInt32BE(0, offset); // empty description
  offset += 4;
  offset += 16; // width, height, depth, colours
  body.writeUInt32BE(png.length, offset);
  offset += 4;
  png.copy(body, offset);
  const header = Buffer.from([0x86, 0, 0, 0]);
  header[1] = (body.length >> 16) & 0xff;
  header[2] = (body.length >> 8) & 0xff;
  header[3] = body.length & 0xff;
  return Buffer.concat([Buffer.from("fLaC", "latin1"), header, body]);
}

test("a FLAC PICTURE block is read as embedded poster bytes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-artwork-"));
  const file = path.join(dir, "album.flac");
  fs.writeFileSync(file, flacWithPicture());
  const artwork = await readEmbeddedArtwork(file);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(artwork !== null);
  assert.equal(artwork.mime, "image/png");
  assert.equal(artwork.data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});

test("a file without a recognised container has no embedded poster", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-artwork-"));
  const file = path.join(dir, "notes.txt");
  fs.writeFileSync(file, "not a media file");
  assert.equal(await readEmbeddedArtwork(file), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
