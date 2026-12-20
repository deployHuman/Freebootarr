/**
 * A packed release, through the real app.
 *
 * The importer has always planned only the files a downloader reported, and a
 * scene release reports one zip. This spec proves the route now opens it: the
 * media inside becomes the plan, the library row names the placed file, the
 * archive the downloader wrote is untouched, and the temporary extraction is
 * gone afterwards. It also proves the two answers a dry run and a foreign
 * container get — `archive-required` and `archive-unsupported` — because a
 * refusal an operator cannot read is the same as no answer.
 *
 * The archives are built here rather than checked in: a stored ZIP is a local
 * header per entry and a central directory, which is short enough to write in
 * the test and keeps the fixture readable.
 */

import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-e2e-unpack-"));
  downloadRoot = path.join(bed, "downloads");
  libraryRoot = path.join(bed, "library");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });
  app = await startE2eApp();
});

after(async () => {
  await app.close();
  fs.rmSync(bed, { recursive: true, force: true });
});

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32Of(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

/** A classic single-disk ZIP whose entries are all stored, not deflated. */
function storedZip(entries: readonly ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32Of(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    parts.push(local, name, entry.data);
    centrals.push(central, name);
    offset += local.length + name.length + entry.data.length;
  }

  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

function put(relativeName: string, bytes: Buffer | string): string {
  const target = path.join(downloadRoot, relativeName);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  return target;
}

/** The names directly under `root`, so a test can prove a temporary folder is gone. */
function namesUnder(root: string): string[] {
  return fs.readdirSync(root);
}

function codesOf(body: {
  refused?: { code: string }[];
  plan?: { refusals?: { code: string }[] };
}): string[] {
  return (body.refused ?? body.plan?.refusals ?? []).map((refusal) => refusal.code);
}

async function recordDecision(subjectName: string): Promise<number> {
  const response = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: `e2e-unpack-${subjectName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    subjectName,
    action: "import",
    outcome: "approved",
    release: { indexerId: "e2e-indexer", guid: `${subjectName}-release` },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.decision.id as number;
}

test("a zip-only release is unpacked, placed and committed", async () => {
  const decisionId = await recordDecision("Film (2020)");
  const bytes = Buffer.from("the feature, unpacked from a container");
  const archive = put(
    "Film.2020.1080p.zip",
    storedZip([{ name: "Film.2020.1080p.mkv", data: bytes }]),
  );

  const applied = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Film.2020.1080p.zip", sourcePath: archive }],
    decisionId,
    apply: true,
  });

  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.importState, "committed");
  assert.deepEqual(codesOf(applied.body), []);

  const target = path.join(fs.realpathSync(libraryRoot), "Film.2020.1080p.mkv");
  assert.equal(fs.existsSync(target), true, "the media inside the archive was placed");
  assert.deepEqual(fs.readFileSync(target), bytes);

  const library = await callJson(app, "/api/library?q=Film.2020.1080p");
  const entry = (library.body.entries as { path: string }[]).find(
    (candidate) => candidate.path === target,
  );
  assert.ok(entry, "the library row names the placed file");

  assert.equal(fs.existsSync(archive), true, "the downloader's archive is not consumed");
  assert.deepEqual(
    namesUnder(downloadRoot).filter((name) => name.startsWith(".freebootarr-unpack-")),
    [],
    "the temporary extraction was removed",
  );
});

test("a dry run writes nothing and names the container", async () => {
  const archive = put(
    "Dry.2020.1080p.zip",
    storedZip([{ name: "Dry.2020.1080p.mkv", data: Buffer.from("not placed") }]),
  );

  const planned = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Dry.2020.1080p.zip", sourcePath: archive }],
    apply: false,
  });

  assert.equal(planned.status, 200, JSON.stringify(planned.body));
  assert.equal(planned.body.dryRun, true);
  assert.ok(codesOf(planned.body).includes("archive-required"), JSON.stringify(planned.body));
  assert.equal(fs.existsSync(path.join(fs.realpathSync(libraryRoot), "Dry.2020.1080p.mkv")), false);
  assert.deepEqual(
    namesUnder(downloadRoot).filter((name) => name.startsWith(".freebootarr-unpack-")),
    [],
    "a dry run created no temporary folder",
  );
});

test("a container this build cannot read is refused with its kind", async () => {
  const archive = put("Other.2020.1080p.rar", Buffer.from("Rar!\x1a\x07\x00not really", "latin1"));

  const refused = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Other.2020.1080p.rar", sourcePath: archive }],
    placeOnly: true,
    apply: true,
  });

  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.ok(codesOf(refused.body).includes("archive-unsupported"), JSON.stringify(refused.body));
  assert.match(JSON.stringify(refused.body), /rar/);
  assert.deepEqual(refused.body.placed, []);
});

test("an entry that would leave the extraction root is refused, not written", async () => {
  const archive = put(
    "Escape.2020.1080p.zip",
    storedZip([{ name: "../Escape.2020.1080p.mkv", data: Buffer.from("escaped") }]),
  );

  const refused = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Escape.2020.1080p.zip", sourcePath: archive }],
    placeOnly: true,
    apply: true,
  });

  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.ok(
    codesOf(refused.body).includes("archive-entry-unsafe"),
    JSON.stringify(refused.body),
  );
  assert.equal(fs.existsSync(path.join(bed, "Escape.2020.1080p.mkv")), false);
  assert.equal(fs.existsSync(path.join(downloadRoot, "Escape.2020.1080p.mkv")), false);
  assert.deepEqual(refused.body.placed, []);

  // The audit trail carries the codes, not only the count: this is the record
  // an operator reads after the log lines have been pruned.
  const events = (await callJson(app, "/api/events?type=import.refused")) as unknown as {
    body: { events: { payload: { codes: string[] } }[] };
  };
  assert.ok(
    events.body.events.some((event) => event.payload.codes.includes("archive-entry-unsafe")),
    JSON.stringify(events.body.events.at(0)),
  );
});
