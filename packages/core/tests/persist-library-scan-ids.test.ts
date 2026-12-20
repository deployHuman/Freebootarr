/**
 * One `IN (…)` per 500 ids, so a selection stays under SQLite's variable
 * ceiling.
 *
 * The routes cap an adoption or an organise with `import.bulkTargetLimit`, but
 * that setting is operator-editable to 100 000 and the ceiling is a SQLite
 * build flag rather than one of our constants. This spec asks for more ids than
 * that ceiling so the chunking is what makes the read succeed — without it the
 * statement cannot even be prepared — and pins the merged order and contents to
 * the single-statement answer.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-scan-ids-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
delete process.env.OVERTURE_SKIP_MIGRATIONS;

type Persist = typeof import("../src/persist/library-scan.js");
type Db = typeof import("../src/db.js");
type Migrations = typeof import("../src/migrations.js");

let persist: Persist;
let database: Db;
let migrations: Migrations;

before(async () => {
  migrations = await import("../src/migrations.js");
  database = await import("../src/db.js");
  persist = await import("../src/persist/library-scan.js");
  migrations.migrate();
});

after(() => {
  database.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

/** More ids than any SQLite build allows as bound parameters (32 766 today). */
const OVER_THE_VARIABLE_LIMIT = 40_000;

function seed(scanId: string, paths: readonly string[]): number[] {
  persist.insertScan({
    id: scanId,
    startedAt: "2026-12-12T10:00:00.000Z",
    roots: [{ path: "/library", mediaType: "music", realPath: "/library", error: null }],
    mediaTypes: ["music"],
    fingerprint: false,
  });
  persist.insertScanItems(
    scanId,
    paths.map((file, index) => ({
      path: file,
      mediaType: "music",
      sizeBytes: 1024,
      identity: { dev: 1, ino: index + 1, mtimeMs: 1_700_000_000_000, sizeBytes: 1024 },
      rung: null,
      confidence: "unmatched" as const,
      subject: null,
      action: "none" as const,
      reason: "fixture",
      facts: { tags: {}, audio: null, quality: null, components: null, revision: null, template: {} },
    })),
  );
  return (persist.selectScanItemRows(scanId, { limit: 100, offset: 0 })).map((row) => row.id);
}

test("a selection larger than the variable limit is read in chunks", () => {
  const scanId = "scan-many-ids";
  const ids = seed(scanId, ["/library/a.flac", "/library/b.flac", "/library/c.flac"]);
  assert.equal(ids.length, 3);

  // 39 999 ids the scan does not hold plus the three it does, in an order that
  // is neither ascending nor the order the rows were written.
  const filler = Array.from({ length: OVER_THE_VARIABLE_LIMIT - 1 }, (_, index) => 10_000 + index);
  const requested = [ids[2] as number, ...filler, ids[0] as number, ids[1] as number];
  const rows = persist.selectScanItemRowsById(scanId, requested);

  assert.deepEqual(
    rows.map((row) => row.id),
    [ids[0], ids[1], ids[2]],
    "the merged answer is the same ascending-id set one statement would return",
  );
  assert.deepEqual(rows.map((row) => row.path), [
    "/library/a.flac",
    "/library/b.flac",
    "/library/c.flac",
  ]);
});

test("a selection within one chunk keeps its exact answer", () => {
  const scanId = "scan-few-ids";
  const ids = seed(scanId, ["/library/d.flac", "/library/e.flac"]);
  const rows = persist.selectScanItemRowsById(scanId, [ids[1] as number, ids[0] as number, 999_999]);
  assert.deepEqual(rows.map((row) => row.path), ["/library/d.flac", "/library/e.flac"]);
  assert.equal(
    persist.selectScanItemRowsById(scanId, [ids[0] as number, ids[0] as number, ids[1] as number]).length,
    2,
    "a repeated id is still one row, as one IN (…) would return",
  );
  assert.deepEqual(persist.selectScanItemRowsById(scanId, []), []);
});
