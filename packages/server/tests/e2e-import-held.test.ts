/**
 * The `.held` directory over HTTP: what is held, and what a sweep does.
 *
 * The sweep is the only delete path in the import module, so the proof is never
 * the sweep's own counts — it is that the file is gone or still there. This spec
 * builds a real library on disk with three holds that must be treated
 * differently, and reads the directory back after every call:
 *
 * - an expired hold whose library file exists → removed;
 * - an expired hold whose library file is **gone** → `only-copy`, kept, because
 *   after a crash between hold and finalize it may be the last complete copy;
 * - a fresh hold → `retained`.
 *
 * The default is a dry run. `apply` is the only thing that unlinks, which is the
 * repository rule for anything that touches files, and it is asserted here by
 * checking that the first POST removed nothing.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const DAY_MS = 86_400_000;

/** `<library>/.held/<target relative>/<mtime>-<size>`, the layout `plan.ts` writes. */
function holdPath(libraryRoot: string, targetRelative: string, mtimeMs: number, size: number): string {
  return path.join(libraryRoot, ".held", targetRelative, `${mtimeMs}-${size}`);
}

/**
 * `mtimeMs` is what the sweep judges age by, not the number in the hold's name,
 * so the fixture has to set it: a file written a moment ago is `retained`
 * whatever its directory says.
 */
function write(file: string, bytes: number, atMs?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 0x61));
  if (atMs !== undefined) {
    const seconds = atMs / 1000;
    fs.utimesSync(file, seconds, seconds);
  }
}

let app: E2eApp;
let library: string;
let expired: string;
let orphan: string;
let fresh: string;

before(async () => {
  library = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-held-"));
  const old = Date.now() - 40 * DAY_MS;

  // An expired hold whose library file is back: nothing depends on it.
  expired = holdPath(library, "music/Artist/Album", old, 4);
  write(expired, 4, old);
  write(path.join(library, "music", "Artist", "Album"), 4);

  // An expired hold whose library file is gone: the last copy.
  orphan = holdPath(library, "music/Other/Broken", old, 5);
  write(orphan, 5, old);

  // A hold inside the retention window.
  fresh = holdPath(library, "music/New/Release", Date.now() - DAY_MS, 3);
  write(fresh, 3, Date.now() - DAY_MS);
  write(path.join(library, "music", "New", "Release"), 3);

  app = await startE2eApp();
});

after(async () => {
  await app.close();
  fs.rmSync(library, { recursive: true, force: true });
});

test("the listing reports every hold, and a dry run removes nothing", async () => {
  const listed = await callJson(app, `/api/import/held?libraryRoot=${encodeURIComponent(library)}`);
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.count, 3, JSON.stringify(listed.body));
  assert.equal(listed.body.bytes, 12);
  assert.equal(listed.body.disabled, false);
  assert.equal(listed.body.retentionDays, 30);

  const dry = await postJson(app, "/api/import/held/sweep", { libraryRoot: library });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.dryRun, true, "the sweep defaults to a dry run");
  assert.equal(dry.body.removed.length, 1, JSON.stringify(dry.body.removed));
  assert.equal(dry.body.removed[0].path, expired);

  // The whole point: reporting is not doing.
  assert.equal(fs.existsSync(expired), true, "a dry run touched the filesystem");
  assert.equal(fs.existsSync(orphan), true);
  assert.equal(fs.existsSync(fresh), true);

  const reasons = Object.fromEntries(
    [...dry.body.kept].map((entry: { path: string; reason: string }) => [entry.path, entry.reason]),
  );
  assert.equal(reasons[orphan], "only-copy", "a hold whose library file is gone is never pruned");
  assert.equal(reasons[fresh], "retained");
});

test("apply removes the expired hold, keeps the only copy, and reads back from disk", async () => {
  const applied = await postJson(app, "/api/import/held/sweep", {
    libraryRoot: library,
    apply: true,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.dryRun, false);
  assert.deepEqual(
    applied.body.removed.map((entry: { path: string }) => entry.path),
    [expired],
  );

  // The effect, not the response.
  assert.equal(fs.existsSync(expired), false, "the expired hold is gone");
  assert.equal(fs.existsSync(orphan), true, "the last copy survives");
  assert.equal(fs.existsSync(fresh), true, "a hold inside the window survives");

  const after = await callJson(app, `/api/import/held?libraryRoot=${encodeURIComponent(library)}`);
  assert.equal(after.status, 200);
  assert.deepEqual(
    after.body.holds.map((hold: { path: string }) => hold.path).sort(),
    [orphan, fresh].sort(),
  );
});

test("the routes refuse what they cannot answer", async () => {
  const noRoot = await callJson(app, "/api/import/held");
  assert.equal(noRoot.status, 400, JSON.stringify(noRoot.body));
  assert.match(String(noRoot.body.error.message), /libraryRoot is required/);

  const noRootSweep = await postJson(app, "/api/import/held/sweep", {});
  assert.equal(noRootSweep.status, 400, JSON.stringify(noRootSweep.body));

  const badApply = await postJson(app, "/api/import/held/sweep", {
    libraryRoot: library,
    apply: "yes",
  });
  assert.equal(badApply.status, 400, JSON.stringify(badApply.body));
  assert.match(String(badApply.body.error.message), /apply must be a boolean/);

  // A library that never had a replacement is an empty result, not an error.
  const empty = await callJson(app, `/api/import/held?libraryRoot=${encodeURIComponent(path.join(library, "not-a-library"))}`);
  assert.equal(empty.status, 200);
  assert.equal(empty.body.count, 0);
});
