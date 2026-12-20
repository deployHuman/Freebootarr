/**
 * The external unpacker: the listing parser, the rules a listing must pass, and
 * the adapter against a stub binary.
 *
 * The parser is tested on a captured `l -slt` shape rather than on a live
 * 7-Zip, so the fields it reads are stated exactly. The adapter is tested
 * against a shell script that answers the three calls 7-Zip makes (`i`, `l`,
 * `x`): that proves the spawn path, the arguments and the verification of what
 * landed, without requiring the real binary on the machine running the suite.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  parseSevenZipListing,
  reviewToolListing,
  SevenZipTool,
  type ToolEntry,
} from "../src/import/tool.js";
import type { UnpackLimits } from "../src/import/archive-policy.js";

const scratch: string[] = [];

async function tmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "freebootarr-tool-"));
  scratch.push(dir);
  return dir;
}

after(async () => {
  for (const dir of scratch) await fs.rm(dir, { recursive: true, force: true });
});

function limits(overrides: Partial<UnpackLimits> = {}): UnpackLimits {
  return {
    maxEntries: 100,
    maxTotalBytes: 1_000_000,
    maxEntryBytes: 500_000,
    maxRatio: 100,
    ...overrides,
  };
}

const CAPTURED = `7-Zip (z) 26.00 (x64) : Copyright (c) 1999-2025 Igor Pavlov : 2025-02-11
Scanning the drive for archives:
1 file, 436 bytes (1 KiB)

Listing archive: /downloads/Movie.2020.rar

--
Path = /downloads/Movie.2020.rar
Type = Rar5
Physical Size = 436
Solid = -
Blocks = 1

----------
Path = Movie.2020.1080p.mkv
Size = 1234
Packed Size = 600
Modified = 2026-01-01 00:00:00
Attributes = A
CRC = 12345678
Encrypted = -
Method = m3: Normal

Path = Subs/
Folder = +
Size = 0

`;

test("the technical listing yields one entry per file and skips the archive itself", () => {
  const entries = parseSevenZipListing(CAPTURED, "/downloads/Movie.2020.rar");

  assert.equal(entries.length, 2, "one file and one directory");
  assert.deepEqual(
    entries.map((entry) => [entry.relativeName, entry.sizeBytes, entry.directory]),
    [
      ["Movie.2020.1080p.mkv", 1234, false],
      ["Subs", 0, true],
    ],
  );
  assert.equal(entries[0]?.encrypted, false);
  assert.equal(entries[0]?.link, false);
});

test("a listing with an encrypted entry refuses the whole set", () => {
  const entries = parseSevenZipListing(
    `${CAPTURED}Path = secret.bin\nSize = 10\nPacked Size = 10\nEncrypted = +\n\n`,
    "/downloads/Movie.2020.rar",
  );

  const reviewed = reviewToolListing("/downloads/Movie.2020.rar", entries, limits());
  assert.equal(reviewed.refusals.length, 1);
  assert.equal(reviewed.refusals[0]?.code, "archive-unsupported");
  assert.equal(reviewed.plan.length, 0, "a fatal refusal plans nothing");
  // The wording is the ZIP reader's: one policy module writes both messages.
  assert.match(String(reviewed.refusals[0]?.message), /decrypts nothing/);
});

test("unsafe names and links are their own refusals while the other files still plan", () => {
  const entries: ToolEntry[] = [
    { relativeName: "good.mkv", sizeBytes: 10, packedBytes: 10, encrypted: false, link: false, directory: false },
    { relativeName: "../escape.mkv", sizeBytes: 10, packedBytes: 10, encrypted: false, link: false, directory: false },
    { relativeName: "/etc/passwd", sizeBytes: 10, packedBytes: 10, encrypted: false, link: false, directory: false },
    { relativeName: "link.mkv", sizeBytes: 10, packedBytes: 10, encrypted: false, link: true, directory: false },
  ];

  const reviewed = reviewToolListing("/d/x.7z", entries, limits());
  assert.deepEqual(
    reviewed.refusals.map((refusal) => refusal.code),
    ["archive-entry-unsafe", "archive-entry-unsafe", "archive-entry-unsafe"],
  );
  assert.deepEqual(
    reviewed.plan.map((entry) => entry.relativeName),
    ["good.mkv"],
    "the safe file still plans",
  );
  assert.match(reviewed.refusals.map((refusal) => refusal.message).join("\n"), /escape\.mkv/);
  assert.match(reviewed.refusals.map((refusal) => refusal.message).join("\n"), /link\.mkv/);
});

test("the caps refuse the set before anything is extracted", () => {
  const many: ToolEntry[] = Array.from({ length: 5 }, (_, index) => ({
    relativeName: `f${index}.mkv`,
    sizeBytes: 10,
    packedBytes: 10,
    encrypted: false,
    link: false,
    directory: false,
  }));

  assert.equal(reviewToolListing("/d/x.7z", many, limits({ maxEntries: 4 })).refusals[0]?.code, "archive-cap");
  assert.equal(reviewToolListing("/d/x.7z", many, limits({ maxTotalBytes: 49 })).refusals[0]?.code, "archive-cap");
  assert.equal(reviewToolListing("/d/x.7z", many, limits({ maxEntryBytes: 9 })).refusals[0]?.code, "archive-cap");
  const bomb: ToolEntry[] = [
    { relativeName: "bomb.mkv", sizeBytes: 10_000, packedBytes: 10, encrypted: false, link: false, directory: false },
  ];
  assert.equal(reviewToolListing("/d/x.7z", bomb, limits({ maxRatio: 10 })).refusals[0]?.code, "archive-cap");
});

test("a listing that names no file is damage, not a success", () => {
  const refusals = reviewToolListing("/d/x.7z", [], limits()).refusals;
  assert.equal(refusals[0]?.code, "archive-damaged");
});

/** A stand-in for 7-Zip: answers `i`, `l` and `x` the way the adapter expects. */
async function stubTool(script: string): Promise<string> {
  const dir = await tmpDir();
  const binary = path.join(dir, "7zz");
  await fs.writeFile(binary, script, { mode: 0o755 });
  return binary;
}

const STUB = `#!/bin/sh
case "$1" in
  i) echo "7-Zip (z) 26.00 (x64) : stub"; exit 0 ;;
  l) cat "$STUB_LISTING"; exit 0 ;;
  x)
    out=""
    for arg in "$@"; do case "$arg" in -o*) out="\${arg#-o}" ;; esac; done
    mkdir -p "$out"
    printf '%s' "$STUB_CONTENT" > "$out/$STUB_NAME"
    exit 0 ;;
esac
exit 2
`;

test("the adapter lists, extracts and verifies a stub tool's output", async () => {
  const binary = await stubTool(STUB);
  const work = await tmpDir();
  const archive = path.join(work, "release.7z");
  await fs.writeFile(archive, "archive bytes");
  const listing = path.join(work, "listing.txt");
  await fs.writeFile(
    listing,
    `Path = release.7z\nType = 7z\nPhysical Size = 13\n\n----------\nPath = Movie.mkv\nSize = 11\nPacked Size = 11\n\n`,
  );

  process.env.STUB_LISTING = listing;
  process.env.STUB_CONTENT = "hello world";
  process.env.STUB_NAME = "Movie.mkv";

  const tool = new SevenZipTool({ binary, timeoutMs: 5_000 });
  assert.match((await tool.version()) ?? "", /^7-Zip/);

  const listed = await tool.list(archive, limits());
  assert.equal(listed.ok, true);
  if (!listed.ok) return;
  assert.deepEqual(listed.listing.refusals, []);

  const extracted = await tool.extract(listed.listing, path.join(work, "out"));
  assert.equal(extracted.ok, true, JSON.stringify(extracted));
  if (!extracted.ok) return;
  assert.deepEqual(
    extracted.files.map((file) => [file.relativeName, file.sizeBytes]),
    [["Movie.mkv", 11]],
  );
  assert.equal(await fs.readFile(path.join(work, "out", "Movie.mkv"), "utf8"), "hello world");
});

test("a short write or an extra file is damage, because the listing is the contract", async () => {
  const binary = await stubTool(STUB);
  const work = await tmpDir();
  const archive = path.join(work, "release.7z");
  await fs.writeFile(archive, "archive bytes");
  const listing = path.join(work, "listing.txt");
  await fs.writeFile(
    listing,
    `Path = release.7z\nType = 7z\nPhysical Size = 13\n\n----------\nPath = Movie.mkv\nSize = 99\nPacked Size = 99\n\n`,
  );
  process.env.STUB_LISTING = listing;
  process.env.STUB_CONTENT = "short";
  process.env.STUB_NAME = "Movie.mkv";

  const tool = new SevenZipTool({ binary, timeoutMs: 5_000 });
  const listed = await tool.list(archive, limits());
  assert.equal(listed.ok, true);
  if (!listed.ok) return;

  const short = await tool.extract(listed.listing, path.join(work, "out-short"));
  assert.equal(short.ok, false);
  if (short.ok) return;
  assert.equal(short.refusal.code, "archive-damaged");
  assert.match(short.refusal.message, /5 bytes after extraction/);
});

test("a tool that prints more than the output bound is stopped and refused", async () => {
  const chatty = `#!/bin/sh
case "$1" in
  l) yes "Path = a-file-that-goes-on-and-on.mkv" | head -c 20000 ; exit 0 ;;
esac
exit 2
`;
  const binary = await stubTool(chatty);
  const work = await tmpDir();
  const archive = path.join(work, "release.rar");
  await fs.writeFile(archive, "archive bytes");

  // The bound is an option so the test needs 20 KB, not 32 MiB.
  const tool = new SevenZipTool({ binary, timeoutMs: 5_000, maxOutputBytes: 1_000 });
  const listed = await tool.list(archive, limits());
  assert.equal(listed.ok, false);
  if (listed.ok) return;
  assert.equal(listed.refusal.code, "archive-cap");
  assert.match(listed.refusal.message, /more than 1000 bytes of text/);
});

test("a tool that cannot be run is a named refusal, and a slow one times out", async () => {
  const work = await tmpDir();
  const archive = path.join(work, "release.rar");
  await fs.writeFile(archive, "bytes");

  const missing = new SevenZipTool({ binary: path.join(work, "not-7zz"), timeoutMs: 1_000 });
  const listed = await missing.list(archive, limits());
  assert.equal(listed.ok, false);
  if (listed.ok) return;
  assert.equal(listed.refusal.code, "archive-unsupported");
  assert.match(listed.refusal.message, /could not be run/);

  const slow = await stubTool("#!/bin/sh\nsleep 5\n");
  const timed = await new SevenZipTool({ binary: slow, timeoutMs: 100 }).list(archive, limits());
  assert.equal(timed.ok, false);
  if (timed.ok) return;
  assert.equal(timed.refusal.code, "archive-timeout");
});
