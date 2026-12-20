/**
 * Adoption over HTTP: a dry run writes nothing, an apply writes a row, and the
 * library read model shows where the row came from.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

function flac(tags: Readonly<Record<string, string>>): Buffer {
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  const packed = (44_100n << 44n) | (1n << 41n) | (15n << 36n) | BigInt(44_100 * 3);
  streamInfo.writeBigUInt64BE(packed, 10);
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
  return Buffer.concat([
    Buffer.from("fLaC"),
    Buffer.from([0x00, 0x00, 0x00, 34]),
    streamInfo,
    Buffer.from([0x84, 0, 0, comment.length]),
    comment,
  ]);
}

function write(file: string, contents: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

async function waitForScan(app: E2eApp, id: string): Promise<any> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await callJson(app, `/api/library/scans/${id}`);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    if (response.body.scan.state !== "running") return response;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`scan ${id} did not finish`);
}

test("a dry run writes nothing and an apply writes an adopted library row", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const musicRoot = path.join(app.stateDir, "music");
  write(
    path.join(musicRoot, "Artist", "Album", "01 - One.flac"),
    flac({
      MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
      ALBUM: "Album",
      ALBUMARTIST: "Artist",
      TITLE: "One",
      TRACKNUMBER: "1",
    }),
  );

  const started = await postJson(app, "/api/library/scan", {
    roots: [{ path: musicRoot, mediaType: "music" }],
  });
  const detail = await waitForScan(app, started.body.scan.id);
  const item = detail.body.items[0];
  assert.equal(item.confidence, "confirmed");

  const dry = await postJson(app, "/api/library/adopt", {
    scanId: detail.body.scan.id,
    items: [item.id],
  });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.dryRun, true);
  assert.equal(dry.body.counts.wouldAdopt, 1);
  assert.equal((await callJson(app, "/api/library")).body.entries.length, 0);

  const applied = await postJson(app, "/api/library/adopt", {
    scanId: detail.body.scan.id,
    items: [item.id],
    dryRun: false,
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.counts.adopted, 1);
  assert.equal(applied.body.items[0].entry.origin, "adopted");
  assert.equal(applied.body.items[0].entry.decisionId, null);
  assert.equal(applied.body.items[0].entry.decidedAt, null);
  assert.equal(applied.body.items[0].entry.placedHow, "adopted");

  const library = await callJson(app, "/api/library");
  assert.equal(library.body.entries.length, 1);
  assert.equal(library.body.entries[0].origin, "adopted");
  assert.equal(library.body.entries[0].quality.label, "Lossless 16-bit");

  const again = await postJson(app, "/api/library/adopt", {
    scanId: detail.body.scan.id,
    items: [item.id],
    dryRun: false,
  });
  assert.equal(again.body.counts.alreadyOwned, 1);
  assert.equal(again.body.items[0].action, "already-adopted");
  assert.equal((await callJson(app, "/api/library")).body.entries.length, 1);
});

test("a changed file is refused by name", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const movieRoot = path.join(app.stateDir, "movies");
  const file = path.join(movieRoot, "Some Movie (2026)", "Some Movie (2026) 1080p BluRay.mkv");
  write(file, "video");
  const started = await postJson(app, "/api/library/scan", {
    roots: [{ path: movieRoot, mediaType: "movie" }],
  });
  const detail = await waitForScan(app, started.body.scan.id);
  const item = detail.body.items[0];
  fs.appendFileSync(file, "changed");

  const result = await postJson(app, "/api/library/adopt", {
    scanId: detail.body.scan.id,
    items: [item.id],
    dryRun: false,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.counts.refused, 1);
  assert.equal(result.body.items[0].code, "changed-since-scan");
  assert.equal((await callJson(app, "/api/library")).body.entries.length, 0);
});

test("adopt refuses a bad body and an unknown scan", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  assert.equal((await postJson(app, "/api/library/adopt", {})).status, 400);
  assert.equal(
    (await postJson(app, "/api/library/adopt", { scanId: "nope", items: [1] })).status,
    400,
  );
  assert.equal(
    (await postJson(app, "/api/library/adopt", { scanId: "scan", items: ["one"] })).status,
    400,
  );
});

test("a selection larger than one apply may place is refused before the read", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const cap = app.core.CONFIG.import.bulkTargetLimit.default;
  const reply = await postJson(app, "/api/library/adopt", {
    scanId: "scan",
    items: Array.from({ length: cap + 1 }, (_, index) => index + 1),
  });
  assert.equal(reply.status, 400);
  assert.match(reply.body.error.message, new RegExp(`at most ${String(cap)} may be planned`));
});
