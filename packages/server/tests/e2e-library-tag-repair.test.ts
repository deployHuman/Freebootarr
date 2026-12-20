/**
 * Tag repair over HTTP: a preview that writes nothing, the switch and the
 * confirmation as separate refusals, a journaled write with a byte-identical
 * backup, and a rescan that can see the repaired fields.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const MBID = "11111111-1111-1111-1111-111111111111";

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

test("tag repair previews, refuses without the switch or a confirm, then writes with a backup", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const musicRoot = path.join(app.stateDir, "music");
  const source = path.join(musicRoot, "Artist", "Album", "01 - One.flac");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, Buffer.concat([
    flac({ MUSICBRAINZ_ALBUMID: MBID }),
    Buffer.from("AUDIO"),
  ]));
  const original = fs.readFileSync(source);

  const started = await postJson(app, "/api/library/scan", {
    roots: [{ path: musicRoot, mediaType: "music" }],
  });
  const scan = await waitForScan(app, started.body.scan.id);
  const item = scan.body.items[0];
  assert.equal(item.confidence, "confirmed");

  const preview = await postJson(app, "/api/library/tag-repair", {
    scanId: scan.body.scan.id,
    items: [item.id],
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.writeTags, false);
  assert.deepEqual(
    preview.body.items[0].changes.map((change: { field: string }) => change.field),
    ["TITLE", "ALBUM", "ALBUMARTIST", "TRACKNUMBER"],
  );
  assert.ok(fs.readFileSync(source).equals(original));

  const disabled = await postJson(app, "/api/library/tag-repair", {
    scanId: scan.body.scan.id,
    items: [item.id],
    dryRun: false,
    confirm: true,
  });
  assert.equal(disabled.status, 409);
  assert.equal(disabled.body.error.details.code, "tags-disabled");

  await patchJson(app, "/api/settings", {
    updates: [{ key: "music.write_tags", value: true }],
  });

  const unconfirmed = await postJson(app, "/api/library/tag-repair", {
    scanId: scan.body.scan.id,
    items: [item.id],
    dryRun: false,
  });
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.body.error.details.code, "confirm-required");

  const applied = await postJson(app, "/api/library/tag-repair", {
    scanId: scan.body.scan.id,
    items: [item.id],
    dryRun: false,
    confirm: true,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.counts.written, 1);
  const backup = applied.body.items[0].backupPath;
  assert.ok(backup);
  assert.ok(fs.readFileSync(backup).equals(original));

  const rescan = await postJson(app, "/api/library/scan", {
    roots: [{ path: musicRoot, mediaType: "music" }],
  });
  const after = await waitForScan(app, rescan.body.scan.id);
  const repaired = after.body.items[0];
  assert.equal(repaired.facts.tags.TITLE, "One");
  assert.equal(repaired.facts.tags.ALBUM, "Album");
  assert.equal(repaired.facts.tags.ALBUMARTIST, "Artist");
  assert.equal(repaired.facts.tags.TRACKNUMBER, "1");
});

test("tag repair refuses a bad body and an unknown scan", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  assert.equal((await postJson(app, "/api/library/tag-repair", {})).status, 400);
  assert.equal(
    (await postJson(app, "/api/library/tag-repair", { scanId: "nope", items: [1] })).status,
    404,
  );
});
