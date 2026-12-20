/**
 * Recovery over HTTP: list kept copies, preview and apply a restore, preview
 * and apply a prune, and read the persisted effect and action log back.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const MBID = "11111111-1111-1111-1111-111111111111";
const DAY = 86_400_000;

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

test("recovery lists, restores with a preview, prunes with a preview, and logs both", async (t) => {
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

  const set = await patchJson(app, "/api/settings", {
    updates: [
      { key: "music.write_tags", value: true },
      { key: "import.library_root", value: musicRoot },
    ],
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));

  const started = await postJson(app, "/api/library/scan", {
    roots: [{ path: musicRoot, mediaType: "music" }],
  });
  const scan = await waitForScan(app, started.body.scan.id);
  const scanItem = scan.body.items[0];
  const repaired = await postJson(app, "/api/library/tag-repair", {
    scanId: scan.body.scan.id,
    items: [scanItem.id],
    dryRun: false,
    confirm: true,
  });
  assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
  const backupPath = repaired.body.items[0].backupPath;
  assert.ok(fs.existsSync(backupPath));

  const listed = await callJson(app, "/api/recovery");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.retentionDays, 30);
  assert.equal(listed.body.total, 1);
  const tagItem = listed.body.items[0];
  assert.equal(tagItem.kind, "tag-repair");
  assert.equal(tagItem.targetPath, source);
  assert.equal(tagItem.backupPath, backupPath);
  assert.equal(tagItem.restorable, true);

  const preview = await postJson(app, "/api/recovery/restore", { id: tagItem.id, dryRun: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.outcome, "planned");
  assert.equal(preview.body.replacesExisting, true);
  assert.ok(fs.existsSync(backupPath), "a preview removes nothing");
  assert.notDeepEqual(fs.readFileSync(source), original, "a preview writes nothing");

  const restored = await postJson(app, "/api/recovery/restore", { id: tagItem.id, dryRun: false });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.outcome, "restored");
  assert.ok(fs.readFileSync(source).equals(original), "the backup is back at the target");
  assert.ok(restored.body.displacedTo !== null);
  assert.ok(fs.existsSync(restored.body.displacedTo), "the replaced repaired copy is held");

  const afterRestore = await callJson(app, "/api/recovery");
  assert.equal(afterRestore.status, 200);
  const hold = afterRestore.body.items.find((item: any) => item.kind === "import-hold");
  assert.ok(hold, JSON.stringify(afterRestore.body));
  assert.equal(hold.targetPath, source);
  assert.ok(afterRestore.body.actions.some((action: any) => action.outcome === "restored"));

  // Age the displaced hold past the retention window (and its marker), then
  // preview and apply a prune.
  const holdPath = restored.body.displacedTo as string;
  const marker = path.join(path.dirname(holdPath), `.freebootarr-held-at-${path.basename(holdPath)}`);
  const oldSeconds = (Date.now() - 40 * DAY) / 1000;
  fs.utimesSync(holdPath, oldSeconds, oldSeconds);
  fs.utimesSync(marker, oldSeconds, oldSeconds);

  const badRetention = await patchJson(app, "/api/settings", {
    updates: [{ key: "recovery.retention_days", value: 9_999 }],
  });
  assert.equal(badRetention.status, 400, JSON.stringify(badRetention.body));

  const prunePreview = await postJson(app, "/api/recovery/prune", { dryRun: true });
  assert.equal(prunePreview.status, 200, JSON.stringify(prunePreview.body));
  assert.equal(prunePreview.body.dryRun, true);
  assert.equal(prunePreview.body.removed.length, 1);
  assert.equal(prunePreview.body.removed[0].backupPath, holdPath);
  assert.equal(fs.existsSync(holdPath), true, "a prune preview deletes nothing");

  const prune = await postJson(app, "/api/recovery/prune", { dryRun: false });
  assert.equal(prune.status, 200, JSON.stringify(prune.body));
  assert.equal(prune.body.removed.length, 1);
  assert.equal(fs.existsSync(holdPath), false, "the expired hold is gone");
  assert.ok(fs.existsSync(source), "the library target stays");

  const afterPrune = await callJson(app, "/api/recovery");
  assert.equal(afterPrune.status, 200);
  assert.equal(afterPrune.body.total, 0);
  assert.ok(afterPrune.body.actions.some((action: any) => action.action === "prune" && action.outcome === "pruned"));

  const events = await callJson(app, "/api/events?type=recovery.pruned");
  assert.equal(events.status, 200);
  assert.ok(events.body.events.length >= 1);
});

test("recovery routes refuse bad input", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());

  assert.equal((await postJson(app, "/api/recovery/restore", {})).status, 400);
  assert.equal(
    (await postJson(app, "/api/recovery/restore", { id: "tag-repair:1", dryRun: "yes" })).status,
    400,
  );
  const unknown = await postJson(app, "/api/recovery/restore", { id: "tag-repair:999" });
  assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
  assert.equal(unknown.body.error.details.code, "unknown-item");
  assert.equal((await postJson(app, "/api/recovery/prune", { dryRun: "no" })).status, 400);
  assert.equal((await postJson(app, "/api/recovery/prune", {})).status, 200);
});
