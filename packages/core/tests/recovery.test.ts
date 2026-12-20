/**
 * Recovery: tag-repair backups and upgrade holds get one listing, a previewed
 * restore that preserves the copy it replaces, and a previewed prune that only
 * removes expired copies whose target still exists.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-recovery-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const MBID = "11111111-1111-1111-1111-111111111111";
const DAY = 86_400_000;
const OLD = Date.now() - 40 * DAY;

function aged(file: string, atMs: number): void {
  const seconds = atMs / 1000;
  fs.utimesSync(file, seconds, seconds);
}

async function scannedRepair(label: string): Promise<{
  root: string;
  scanRoot: string;
  file: string;
  scanId: string;
  itemId: number;
  backupPath: string;
  original: Buffer;
}> {
  const root = path.join(stateDir, label);
  const scanRoot = path.join(root, "music");
  const file = path.join(scanRoot, "Artist", "Album", "01 - One.flac");
  write(file, Buffer.concat([flac({ MUSICBRAINZ_ALBUMID: MBID }), Buffer.from("AUDIO")]));
  const original = fs.readFileSync(file);
  core.writeSettings([{ key: "music.write_tags", value: true }], "test");
  const scan = await core.runLibraryScan({ roots: [{ path: scanRoot, mediaType: "music" }] });
  const item = core.getLibraryScanPage(scan.id, { limit: 10 })?.items[0];
  assert.ok(item !== undefined);
  const repaired = await core.repairLibraryTags({
    scanId: scan.id,
    items: [item.id],
    dryRun: false,
    confirm: true,
  });
  assert.equal(repaired.counts.written, 1);
  const backupPath = repaired.items[0]?.backupPath ?? null;
  assert.ok(backupPath !== null);
  return { root, scanRoot, file, scanId: scan.id, itemId: item.id, backupPath, original };
}

test("a tag-repair backup is listed, previewed, restored, and the replaced file becomes a hold", async () => {
  const fixture = await scannedRepair("restore-tags");
  core.writeSettings([{ key: "import.library_root", value: fixture.scanRoot }], "test");
  assert.ok(fs.existsSync(fixture.backupPath), "the repair wrote its backup");

  // `heldCopies` must not treat the tag-repair tree as upgrade holds.
  const held = await core.heldCopies(fixture.scanRoot);
  assert.deepEqual(held, [], "tag-repair backups are not upgrade holds");

  const listed = await core.listRecovery();
  const item = listed.items.find((entry) => entry.kind === "tag-repair");
  assert.ok(item, JSON.stringify(listed));
  assert.equal(item.targetPath, fixture.file);
  assert.equal(item.backupPath, fixture.backupPath);
  assert.equal(item.restorable, true);
  assert.deepEqual(
    item.changes.map((change) => change.field),
    ["TITLE", "ALBUM", "ALBUMARTIST", "TRACKNUMBER"],
  );

  const preview = await core.restoreRecovery({ id: item.id, dryRun: true });
  assert.equal(preview.outcome, "planned");
  assert.equal(preview.dryRun, true);
  assert.equal(preview.replacesExisting, true);
  assert.ok(preview.displacedTo !== null);
  // A preview touches neither the file nor the action log.
  assert.ok(fs.existsSync(fixture.backupPath));
  assert.notDeepEqual(fs.readFileSync(fixture.file), fixture.original);
  assert.equal((await core.listRecovery()).actions.length, 0);

  const restored = await core.restoreRecovery({ id: item.id, dryRun: false, actor: "test" });
  assert.equal(restored.outcome, "restored");
  assert.ok(fs.readFileSync(fixture.file).equals(fixture.original), "the original bytes are back");
  assert.ok(restored.displacedTo !== null && fs.existsSync(restored.displacedTo));
  assert.ok(
    restored.displacedTo.includes(`${path.sep}.held${path.sep}`),
    "the repaired file is held, not discarded",
  );
  assert.equal(fs.existsSync(fixture.backupPath), false, "the backup moved into place");

  const afterRestore = await core.listRecovery();
  assert.equal(afterRestore.items.some((entry) => entry.id === item.id), false);
  const heldAgain = afterRestore.items.find((entry) => entry.kind === "import-hold");
  assert.ok(heldAgain, "the displaced repaired file is now a recoverable hold");
  assert.equal(heldAgain.targetPath, fixture.file);
  assert.ok(afterRestore.actions.some((action) => action.outcome === "restored" && action.kind === "tag-repair"));
  assert.ok(core.listEvents({ type: "recovery.restored", limit: 10 }).length > 0);

  // Restoring that new hold swaps the repaired bytes back in.
  const repairedBytes = fs.readFileSync(restored.displacedTo);
  const swap = await core.restoreRecovery({ id: heldAgain.id, dryRun: false, actor: "test" });
  assert.equal(swap.outcome, "restored");
  assert.ok(fs.readFileSync(fixture.file).equals(repairedBytes));
  assert.ok(swap.displacedTo !== null && fs.readFileSync(swap.displacedTo).equals(fixture.original));
});

test("a nonexistent recovery id is refused with unknown-item", async () => {
  await assert.rejects(
    () => core.restoreRecovery({ id: "tag-repair:999999" }),
    (error: unknown) => error instanceof core.RecoveryError && error.code === "unknown-item",
  );
  await assert.rejects(
    () => core.restoreRecovery({ id: "import-hold:not-base64" }),
    (error: unknown) => error instanceof core.RecoveryError && error.code === "unknown-item",
  );
});

test("prune previews, removes only expired copies whose target exists, and logs the action", async () => {
  const root = path.join(stateDir, "prune");
  const libraryRoot = path.join(root, "library");
  fs.mkdirSync(path.join(libraryRoot, "music", "Artist", "Album"), { recursive: true });
  core.writeSettings(
    [
      { key: "import.library_root", value: libraryRoot },
      { key: "music.write_tags", value: true },
      { key: "recovery.retention_days", value: 30 },
    ],
    "test",
  );

  // One expired tag-repair backup whose target still exists.
  const scanRoot = path.join(libraryRoot, "music");
  const tagFile = path.join(scanRoot, "Artist", "Album", "01 - Old.flac");
  write(tagFile, Buffer.concat([flac({ MUSICBRAINZ_ALBUMID: MBID }), Buffer.from("AUDIO")]));
  const scan = await core.runLibraryScan({ roots: [{ path: scanRoot, mediaType: "music" }] });
  const scanItem = core.getLibraryScanPage(scan.id, { limit: 10 })?.items[0];
  assert.ok(scanItem !== undefined);
  const repair = await core.repairLibraryTags({
    scanId: scan.id,
    items: [scanItem.id],
    dryRun: false,
    confirm: true,
  });
  const tagBackup = repair.items[0]?.backupPath ?? null;
  assert.ok(tagBackup !== null);
  core
    .db()
    .prepare("UPDATE library_tag_writes SET at_ms = epoch_ms(?) WHERE backup_path = ?")
    .run(new Date(OLD).toISOString(), tagBackup);

  // An expired hold whose target exists, a fresh hold, and an orphan hold.
  const holdRoot = path.join(libraryRoot, ".held");
  function makeHold(relativeTarget: string, stamp: string, atMs: number, withTarget: boolean): {
    path: string;
    target: string;
  } {
    const target = path.join(libraryRoot, relativeTarget);
    if (withTarget) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "current");
    }
    const holdFile = path.join(holdRoot, relativeTarget, stamp);
    fs.mkdirSync(path.dirname(holdFile), { recursive: true });
    fs.writeFileSync(holdFile, "old");
    aged(holdFile, atMs);
    const marker = path.join(path.dirname(holdFile), `.freebootarr-held-at-${stamp}`);
    fs.writeFileSync(marker, "");
    aged(marker, atMs);
    return { path: holdFile, target };
  }
  const expiredHold = makeHold("music/Artist/Album/02 - Replaced.flac", "1700000000000-3", OLD, true);
  const freshHold = makeHold("music/Artist/Album/03 - Fresh.flac", "1700000000001-3", Date.now() - DAY, true);
  const orphanHold = makeHold("music/Artist/Album/04 - Orphan.flac", "1700000000002-3", OLD, false);

  const beforeActions = (await core.listRecovery()).actions.length;
  const preview = await core.pruneRecovery({ dryRun: true });
  assert.equal(preview.dryRun, true);
  const removedIds = preview.removed.map((entry) => entry.id);
  assert.ok(removedIds.includes(`import-hold:${Buffer.from(expiredHold.path).toString("base64url")}`));
  assert.ok(
    removedIds.some((id) => id.startsWith("tag-repair:")),
    JSON.stringify(preview),
  );
  assert.equal(preview.kept.find((entry) => entry.backupPath === freshHold.path)?.reason, "retained");
  assert.equal(preview.kept.find((entry) => entry.backupPath === orphanHold.path)?.reason, "only-copy");
  // Nothing changed on disk and no action rows were written.
  assert.equal(fs.existsSync(expiredHold.path), true);
  assert.equal(fs.existsSync(tagBackup), true);
  assert.equal((await core.listRecovery()).actions.length, beforeActions);

  const applied = await core.pruneRecovery({ dryRun: false, actor: "test" });
  assert.equal(applied.dryRun, false);
  assert.equal(fs.existsSync(expiredHold.path), false);
  assert.equal(fs.existsSync(tagBackup), false);
  assert.equal(fs.existsSync(freshHold.path), true);
  assert.equal(fs.existsSync(orphanHold.path), true);
  assert.equal(fs.existsSync(path.join(path.dirname(expiredHold.path), ".freebootarr-held-at-1700000000000-3")), false);
  assert.ok(fs.existsSync(expiredHold.target), "the library target is untouched");
  assert.ok(fs.existsSync(freshHold.target));
  assert.equal(fs.existsSync(orphanHold.target), false);

  const listed = await core.listRecovery();
  assert.equal(listed.items.some((item) => item.backupPath === expiredHold.path), false);
  assert.equal(listed.items.some((item) => item.backupPath === tagBackup), false);
  const pruned = listed.actions.filter((action) => action.outcome === "pruned" && action.action === "prune");
  assert.ok(pruned.length >= 2);
  assert.ok(core.listEvents({ type: "recovery.pruned", limit: 10 }).length > 0);

  // `0` keeps every copy, even an expired one, until a manual prune with a new window.
  core.writeSettings([{ key: "recovery.retention_days", value: 0 }], "test");
  const disabled = await core.pruneRecovery({ dryRun: false });
  assert.equal(disabled.removed.length, 0);
  assert.ok(disabled.kept.some((entry) => entry.reason === "disabled"));
});

test("recovery retention is validated and the old held-copy key is gone", () => {
  assert.ok(core.leafKeys().includes("recovery.retention_days"));
  assert.equal(core.leafKeys().includes("import.held_retention_days"), false);
  const outOfRange = core.applyUpdates(new Map(), [
    { key: "recovery.retention_days", value: 3_651 },
  ]);
  assert.equal(outOfRange.ok, false);
});
