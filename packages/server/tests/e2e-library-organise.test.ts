/**
 * Organise and undo over HTTP: the plan is readable, the apply moves, the undo
 * restores, and the library read model follows the path.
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

async function waitForScan(app: E2eApp, id: string): Promise<any> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await callJson(app, `/api/library/scans/${id}`);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    if (response.body.scan.state !== "running") return response;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`scan ${id} did not finish`);
}

test("organise previews, applies and undoes over HTTP", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const musicRoot = path.join(app.stateDir, "music");
  const source = path.join(musicRoot, "Artist", "Album", "01 - One.flac");
  const target = path.join(musicRoot, "Artist", "Album", "01 One.flac");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(
    source,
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
  const scan = await waitForScan(app, started.body.scan.id);
  const item = scan.body.items[0];
  assert.equal(item.confidence, "confirmed");
  await postJson(app, "/api/library/adopt", {
    scanId: scan.body.scan.id,
    items: [item.id],
    dryRun: false,
  });

  const template = "{albumartist}/{release}/{track:02} {title}.{ext}";
  const dry = await postJson(app, "/api/library/organise", {
    scanId: scan.body.scan.id,
    items: [item.id],
    template,
  });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.dryRun, true);
  assert.equal(dry.body.runId, null);
  assert.equal(dry.body.steps.length, 1);
  assert.equal(dry.body.steps[0].to, target);
  assert.equal(fs.existsSync(source), true);
  assert.equal(fs.existsSync(target), false);

  const applied = await postJson(app, "/api/library/organise", {
    scanId: scan.body.scan.id,
    items: [item.id],
    template,
    dryRun: false,
  });
  assert.equal(applied.status, 200);
  assert.ok(applied.body.runId);
  assert.equal(fs.existsSync(source), false);
  assert.equal(fs.existsSync(target), true);
  const entry = (await callJson(app, "/api/library")).body.entries[0];
  assert.equal(entry.path, target);
  assert.equal(entry.origin, "organised");

  const undoPreview = await postJson(
    app,
    `/api/library/organise/${applied.body.runId}/undo`,
    {},
  );
  assert.equal(undoPreview.status, 200);
  assert.equal(undoPreview.body.dryRun, true);
  assert.equal(undoPreview.body.steps.length, 1);

  const undone = await postJson(
    app,
    `/api/library/organise/${applied.body.runId}/undo`,
    { dryRun: false },
  );
  assert.equal(undone.status, 200);
  assert.equal(undone.body.counts.undone, 1);
  assert.equal(fs.existsSync(source), true);
  assert.equal(fs.existsSync(target), false);
  assert.equal((await callJson(app, "/api/library")).body.entries[0].path, source);
});

test("organise refuses a bad body and an unknown run", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  assert.equal((await postJson(app, "/api/library/organise", {})).status, 400);
  assert.equal(
    (await postJson(app, "/api/library/organise", { scanId: "nope", items: [1] })).status,
    400,
  );
  assert.equal(
    (await postJson(app, "/api/library/organise/nope/undo", {})).status,
    400,
  );
});

test("a selection larger than one apply may place is refused before the read", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const cap = app.core.CONFIG.import.bulkTargetLimit.default;
  const reply = await postJson(app, "/api/library/organise", {
    scanId: "scan",
    items: Array.from({ length: cap + 1 }, (_, index) => index + 1),
  });
  assert.equal(reply.status, 400);
  assert.match(reply.body.error.message, new RegExp(`at most ${String(cap)} may be planned`));
});
