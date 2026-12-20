/**
 * Organise and undo: a seen plan, a held conflict, and a journal that reverses.
 *
 * The proofs are the plan's B1 ones: a dry run moves nothing; an apply moves to
 * the template path; a conflicting target is held instead of overwritten; undo
 * restores byte-identical paths (and the held conflict); and a crash between a
 * planned row and its move is reconciled from the filesystem.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-organise-"));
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

const TEMPLATE = "{albumartist}/{release}/{track:02} {title}.{ext}";

interface Tree {
  readonly root: string;
  readonly musicRoot: string;
  readonly source: string;
  readonly target: string;
}

function tree(label: string, tags: Record<string, string> = {}): Tree {
  const root = path.join(stateDir, label);
  const musicRoot = path.join(root, "music");
  const source = path.join(musicRoot, "Artist", "Album", "01 - One.flac");
  write(
    source,
    flac({
      MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
      ALBUM: "Album",
      ALBUMARTIST: "Artist",
      TITLE: "One",
      TRACKNUMBER: "1",
      ...tags,
    }),
  );
  return {
    root,
    musicRoot,
    source,
    target: path.join(musicRoot, "Artist", "Album", "01 One.flac"),
  };
}

async function scanned(tree: Tree) {
  const scan = await core.runLibraryScan({ roots: [{ path: tree.musicRoot, mediaType: "music" }] });
  const page = core.getLibraryScanPage(scan.id, { limit: 10 });
  const item = page?.items[0];
  assert.ok(item !== undefined);
  return { scan, item };
}

async function adopted(tree: Tree) {
  const { scan, item } = await scanned(tree);
  const result = await core.adoptLibraryItems({ scanId: scan.id, items: [item.id], dryRun: false });
  assert.equal(result.counts.adopted, 1);
  return { scan, item };
}

test("a read-only root blocks only the items in it, not a writable one beside it", async () => {
  // A scan can cover a read-only music share and a writable film share. Checking
  // every root the scan walked refused the films too, and an apply then moved
  // nothing while reporting success.
  const musicTree = tree("mixed-music");
  const filmRoot = path.join(stateDir, "mixed-films");
  write(path.join(filmRoot, "A Film (2026)", "A Film (2026) 1080p.mkv"), Buffer.from("film"));

  // One scan holding both roots, the way a real library scan does.
  const combined = await core.runLibraryScan({
    roots: [
      { path: musicTree.musicRoot, mediaType: "music" },
      { path: filmRoot, mediaType: "movie" },
    ],
  });
  const page = core.getLibraryScanPage(combined.id, { limit: 50 });
  const film = (page?.items ?? []).find((item) => item.mediaType === "movie");
  const musicItem = (page?.items ?? []).find((item) => item.mediaType === "music");
  assert.ok(film !== undefined, "the fixture scans one film");
  assert.ok(musicItem !== undefined, "and one track");
  await core.adoptLibraryItems({ scanId: combined.id, items: [film.id], dryRun: false });

  fs.chmodSync(musicTree.musicRoot, 0o555);
  try {
    const filmOnly = await core.organiseLibraryItems({
      scanId: combined.id,
      items: [film.id],
      dryRun: false,
      template: "{title} ({year})/{title} ({year}).{ext}",
    });
    assert.equal(
      filmOnly.refusals.some((entry) => entry.code === "library-read-only"),
      false,
      "the read-only music root is not in the selection",
    );
    assert.equal(filmOnly.steps.filter((step) => step.kind === "move").length, 1);

    const musicIncluded = await core.organiseLibraryItems({
      scanId: combined.id,
      items: [musicItem.id],
      dryRun: true,
      template: TEMPLATE,
    });
    assert.ok(
      musicIncluded.refusals.some((entry) => entry.code === "library-read-only"),
      "and selecting an item in the read-only root still says so",
    );
  } finally {
    fs.chmodSync(musicTree.musicRoot, 0o755);
  }
});

test("a read-only library previews the plan and refuses to apply it, naming the fix", async () => {
  const treeFixture = tree("read-only");
  const { scan, item } = await adopted(treeFixture);
  // Read and execute, no write: the arrangement a library mounted read-only
  // presents, and the only thing standing between this scan and a tidy shelf.
  fs.chmodSync(treeFixture.musicRoot, 0o555);
  try {
    const preview = await core.organiseLibraryItems({
      scanId: scan.id,
      items: [item.id],
      dryRun: true,
      template: TEMPLATE,
    });
    const refusal = preview.refusals.find((entry) => entry.code === "library-read-only");
    assert.ok(refusal !== undefined, "the preview says why it cannot be applied");
    assert.match(refusal.message, /read-only/i);
    assert.match(refusal.message, /mount|group|mode/i, "and names what to change");
    assert.equal(
      preview.steps.filter((step) => step.kind === "move").length,
      1,
      "the plan is still the measure of the tidying",
    );
    assert.equal(fs.existsSync(treeFixture.source), true);

    const applied = await core.organiseLibraryItems({
      scanId: scan.id,
      items: [item.id],
      dryRun: false,
      template: TEMPLATE,
    });
    assert.ok(applied.refusals.some((entry) => entry.code === "library-read-only"));
    assert.equal(applied.steps.filter((step) => step.kind === "move").length, 0);
    assert.equal(applied.runId, null);
    assert.equal(fs.existsSync(treeFixture.source), true, "nothing was moved");
    assert.equal(fs.existsSync(treeFixture.target), false);
  } finally {
    fs.chmodSync(treeFixture.musicRoot, 0o755);
  }
});

test("planning a library's worth of items reads them concurrently, not one at a time", async () => {
  // Two filesystem calls per item, and a collection is tens of thousands of
  // them: planned one file at a time, a whole library is hours inside a single
  // request on a network share.
  const root = path.join(stateDir, "concurrent");
  const musicRoot = path.join(root, "music");
  const files = 40;
  for (let index = 1; index <= files; index += 1) {
    write(
      path.join(musicRoot, "Artist", "Album", `${String(index).padStart(2, "0")} - Track.flac`),
      flac({
        MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
        ALBUM: "Album",
        ALBUMARTIST: "Artist",
        TITLE: "Track",
        TRACKNUMBER: String(index),
      }),
    );
  }
  const scan = await core.runLibraryScan({ roots: [{ path: musicRoot, mediaType: "music" }] });
  const page = core.getLibraryScanPage(scan.id, { limit: 200 });
  const ids = (page?.items ?? []).filter((item) => item.confidence === "confirmed").map((item) => item.id);
  assert.equal(ids.length, files, "the fixture gives one confirmed item per file");

  const original = fs.promises.lstat;
  let inFlight = 0;
  let peak = 0;
  const patched = async (target: unknown): Promise<unknown> => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      return await (original as (path: never) => Promise<unknown>)(target as never);
    } finally {
      inFlight -= 1;
    }
  };
  (fs.promises as unknown as { lstat: typeof patched }).lstat = patched;
  try {
    const plan = await core.organiseLibraryItems({
      scanId: scan.id,
      items: ids,
      dryRun: true,
      // Forty moves under one album folder trips the bulk guard's share rule;
      // the yes is explicit here because the subject of this test is fan-out.
      allowBulk: true,
      template: TEMPLATE,
    });
    assert.equal(plan.steps.filter((step) => step.kind === "move").length, files);
  } finally {
    (fs.promises as unknown as { lstat: typeof original }).lstat = original;
  }

  assert.ok(peak > 1, `the plan reads files at once (peak ${peak} in flight)`);
  assert.ok(
    peak <= core.CONFIG.library.readConcurrency.default,
    `and never more than the configured bound (peak ${peak})`,
  );
});

test("a dry run moves nothing and an apply organises with a journal", async () => {
  const treeFixture = tree("apply");
  const { scan, item } = await adopted(treeFixture);
  const original = fs.readFileSync(treeFixture.source);

  const dry = await core.organiseLibraryItems({
    scanId: scan.id,
    items: [item.id],
    dryRun: true,
    template: TEMPLATE,
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.runId, null);
  assert.equal(dry.steps.filter((step) => step.kind === "move").length, 1);
  assert.equal(dry.steps[0]?.to, treeFixture.target);
  assert.equal(fs.existsSync(treeFixture.source), true);
  assert.equal(fs.existsSync(treeFixture.target), false);

  const applied = await core.organiseLibraryItems({
    scanId: scan.id,
    items: [item.id],
    dryRun: false,
    template: TEMPLATE,
  });
  assert.equal(applied.dryRun, false);
  assert.ok(applied.runId !== null);
  assert.equal(fs.existsSync(treeFixture.source), false);
  assert.deepEqual(fs.readFileSync(treeFixture.target), original);

  const row = core.getLibraryEntryByPath(treeFixture.target);
  assert.equal(row?.origin, "organised");
  assert.equal(row?.updatedAt !== null, true);

  const journal = core.organiseRunMoves(applied.runId);
  assert.equal(journal.length, 1);
  assert.equal(journal[0]?.outcome, "moved");
  assert.equal(journal[0]?.kind, "move");
  assert.equal(journal[0]?.from_path, treeFixture.source);
  assert.equal(journal[0]?.to_path, treeFixture.target);
});

test("undo restores the path and the row's origin", async () => {
  const treeFixture = tree("undo");
  const { scan, item } = await adopted(treeFixture);
  const original = fs.readFileSync(treeFixture.source);
  const applied = await core.organiseLibraryItems({
    scanId: scan.id,
    items: [item.id],
    dryRun: false,
    template: TEMPLATE,
  });
  assert.ok(applied.runId !== null);

  const preview = await core.undoOrganiseRun(applied.runId, { dryRun: true });
  assert.equal(preview.steps.length, 1);
  assert.equal(preview.steps[0]?.from, treeFixture.target);
  assert.equal(preview.steps[0]?.to, treeFixture.source);
  assert.equal(fs.existsSync(treeFixture.source), false);

  const undone = await core.undoOrganiseRun(applied.runId, { dryRun: false });
  assert.equal(undone.counts.undone, 1);
  assert.deepEqual(fs.readFileSync(treeFixture.source), original);
  assert.equal(fs.existsSync(treeFixture.target), false);
  assert.equal(core.getLibraryEntryByPath(treeFixture.source)?.origin, "adopted");
  assert.equal(core.getLibraryEntryByPath(treeFixture.source)?.updatedAt !== null, true);
  assert.equal(core.organiseRunMoves(applied.runId).length, 2);
});

test("a conflicting target is held, never overwritten, and undo restores it", async () => {
  const treeFixture = tree("conflict");
  const { scan, item } = await adopted(treeFixture);
  const original = fs.readFileSync(treeFixture.source);
  write(treeFixture.target, "old conflict");

  const applied = await core.organiseLibraryItems({
    scanId: scan.id,
    items: [item.id],
    dryRun: false,
    template: TEMPLATE,
  });
  assert.ok(applied.runId !== null);
  assert.equal(applied.steps.some((step) => step.kind === "hold" && step.outcome === "held"), true);
  assert.deepEqual(fs.readFileSync(treeFixture.target), original);

  const journal = core.organiseRunMoves(applied.runId);
  const hold = journal.find((row) => row.kind === "hold");
  assert.ok(hold !== undefined);
  assert.equal(fs.readFileSync(hold.to_path, "utf8"), "old conflict");

  const preview = await core.undoOrganiseRun(applied.runId, { dryRun: true });
  assert.equal(preview.counts.refused, 0, "the preview sees the target freed by the earlier undo step");
  assert.equal(preview.steps.filter((step) => step.outcome === "planned").length, 2);

  const undone = await core.undoOrganiseRun(applied.runId, { dryRun: false });
  assert.equal(undone.counts.undone, 2);
  assert.deepEqual(fs.readFileSync(treeFixture.source), original);
  assert.equal(fs.readFileSync(treeFixture.target, "utf8"), "old conflict");
  assert.equal(fs.existsSync(hold.to_path), false);
});

test("two selected files planned for the same target are refused at preview time", async () => {
  const root = path.join(stateDir, "duplicate-target");
  const musicRoot = path.join(root, "music");
  const first = path.join(musicRoot, "Dupe A", "01 - Same.flac");
  const second = path.join(musicRoot, "Dupe B", "01 - Same.flac");
  const tags = {
    MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
    ALBUM: "Album",
    ALBUMARTIST: "Artist",
    TITLE: "One",
    TRACKNUMBER: "1",
  };
  write(first, flac(tags));
  write(second, flac(tags));
  const scan = await core.runLibraryScan({ roots: [{ path: musicRoot, mediaType: "music" }] });
  const items = (core.getLibraryScanPage(scan.id, { limit: 10 })?.items ?? []).filter(
    (item) => item.confidence === "confirmed",
  );
  assert.equal(items.length, 2);
  const ids = items.map((item) => item.id);
  await core.adoptLibraryItems({ scanId: scan.id, items: ids, dryRun: false });

  const preview = await core.organiseLibraryItems({
    scanId: scan.id,
    items: ids,
    dryRun: true,
    template: TEMPLATE,
  });
  const duplicate = preview.refusals.find((entry) => entry.code === "duplicate-target");
  assert.ok(duplicate !== undefined, "the preview names the collision instead of promising two moves");
  assert.match(duplicate.message, /already planned/);
  assert.equal(preview.steps.filter((step) => step.kind === "move").length, 1);

  const applied = await core.organiseLibraryItems({
    scanId: scan.id,
    items: ids,
    dryRun: false,
    template: TEMPLATE,
  });
  assert.equal(applied.refusals.some((entry) => entry.code === "duplicate-target"), true);
  assert.equal(applied.steps.some((step) => step.outcome === "failed"), false);
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.existsSync(second), true, "the refused duplicate stays where it was");
});

test("a possible item is refused and a changed file is refused", async () => {
  const possibleTree = tree("possible", { MUSICBRAINZ_ALBUMID: "" });
  const possibleScan = await core.runLibraryScan({
    roots: [{ path: possibleTree.musicRoot, mediaType: "music" }],
  });
  const possibleItem = core.getLibraryScanPage(possibleScan.id, { limit: 10 })?.items[0];
  assert.equal(possibleItem?.confidence, "possible");
  const possiblePlan = await core.organiseLibraryItems({
    scanId: possibleScan.id,
    items: [possibleItem?.id ?? 1],
    dryRun: true,
    template: TEMPLATE,
  });
  assert.equal(possiblePlan.refusals[0]?.code, "not-confirmed");

  const changedTree = tree("changed");
  const changed = await scanned(changedTree);
  fs.appendFileSync(changedTree.source, "changed");
  const changedPlan = await core.organiseLibraryItems({
    scanId: changed.scan.id,
    items: [changed.item.id],
    dryRun: false,
    template: TEMPLATE,
  });
  assert.equal(changedPlan.refusals[0]?.code, "changed-since-scan");
  assert.equal(fs.existsSync(changedTree.target), false);
});

test("the bulk guard refuses a plan past the target limit unless overridden", async () => {
  const targetDir = path.join(stateDir, "bulk-targets");
  fs.mkdirSync(targetDir, { recursive: true });
  const targets = Array.from({ length: 101 }, (_, index) => path.join(targetDir, `track-${index}.flac`));
  const refused = await core.assessBulk(targets, {});
  assert.equal(refused.overLimit, true);
  assert.equal(refused.refused, true);
  const overridden = await core.assessBulk(targets, { allowBulk: true });
  assert.equal(overridden.refused, false);
  assert.equal(overridden.overridden, true);
});

test("a planned move is reconciled from the filesystem after a crash", async () => {
  const directory = path.join(stateDir, "reconcile");
  fs.mkdirSync(directory, { recursive: true });
  const source = path.join(directory, "from.flac");
  const target = path.join(directory, "to.flac");
  write(target, "moved bytes");

  const moved = core.insertMove({
    runId: "crashed-run",
    scanId: null,
    itemId: null,
    kind: "move",
    direction: "organise",
    reversesId: null,
    fromPath: source,
    toPath: target,
    dev: 1,
    ino: 2,
    sizeBytes: fs.statSync(target).size,
    mtimeMs: fs.statSync(target).mtimeMs,
    originBefore: null,
    at: "2026-12-11T12:00:00.000Z",
  });
  const stillThere = path.join(directory, "still.flac");
  write(stillThere, "still here");
  const failed = core.insertMove({
    runId: "crashed-run",
    scanId: null,
    itemId: null,
    kind: "move",
    direction: "organise",
    reversesId: null,
    fromPath: stillThere,
    toPath: path.join(directory, "never.flac"),
    dev: 1,
    ino: 3,
    sizeBytes: fs.statSync(stillThere).size,
    mtimeMs: fs.statSync(stillThere).mtimeMs,
    originBefore: null,
    at: "2026-12-11T12:00:00.000Z",
  });

  const report = await core.reconcilePlannedMoves();
  assert.equal(report.moved, 1);
  assert.equal(report.failed, 1);
  assert.equal(core.organiseMove(moved.id)?.outcome, "moved");
  assert.equal(core.organiseMove(failed.id)?.outcome, "failed");
  assert.equal(fs.existsSync(stillThere), true);
});

test("TV items with bound coordinates organise through the TV naming template", async () => {
  const root = path.join(stateDir, "tv-organise");
  const tvRoot = path.join(root, "tv");
  const seriesDir = path.join(tvRoot, "Show (2024)");
  write(
    path.join(seriesDir, "tvshow.nfo"),
    `<?xml version="1.0"?><tvshow><title>Show</title><year>2024</year><uniqueid type="tmdb">99</uniqueid></tvshow>`,
  );
  const source = path.join(seriesDir, "Show - S01E02.mkv");
  write(source, "video");
  const scan = await core.runLibraryScan({ roots: [{ path: tvRoot, mediaType: "tv" }] });
  const page = core.getLibraryScanPage(scan.id, { limit: 10 });
  const item = page?.items[0];
  assert.ok(item !== undefined);
  assert.equal(item.confidence, "confirmed");

  const applied = await core.organiseLibraryItems({
    scanId: scan.id,
    items: [item.id],
    dryRun: false,
  });
  assert.equal(applied.refusals.length, 0, JSON.stringify(applied.refusals));
  const target = path.join(seriesDir, "Season 01", "Show - S01E02.mkv");
  assert.equal(fs.existsSync(target), true);
  assert.equal(fs.readFileSync(target, "utf8"), "video");
  assert.equal(fs.existsSync(source), false);
});
