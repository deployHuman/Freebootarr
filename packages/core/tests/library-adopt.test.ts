/**
 * Adoption: rows for what a scan found, and a rating the upgrade comparison can
 * actually use.
 *
 * The proofs are the plan's A2 ones: a dry run writes nothing, adopting twice is
 * idempotent, a changed file is refused, and an adopted file's rating decides an
 * upgrade (equal refuses, a better rank approves). An unrated row is excluded
 * rather than treated as rank 0.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs, { type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, signature, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-library-adopt-"));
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

interface Fixture {
  readonly root: string;
  readonly musicRoot: string;
  readonly movieRoot: string;
  readonly tvRoot: string;
  readonly movie: string;
}

function fixture(label: string): Fixture {
  const root = path.join(stateDir, label);
  const musicRoot = path.join(root, "music");
  const movieRoot = path.join(root, "movies");
  const tvRoot = path.join(root, "tv");
  const movie = path.join(movieRoot, "Some Movie (2026)", "Some Movie (2026) 1080p BluRay.mkv");
  write(movie, "movie bytes");
  write(
    path.join(musicRoot, "Untagged Artist", "Untagged Album", "01 - One.flac"),
    flac({}),
  );
  write(path.join(tvRoot, "Show", "Season 01", "Show - S01E01.mkv"), "video");
  // A file with no episode coordinates cannot be bound to an episode.
  write(path.join(tvRoot, "Show", "Season 01", "Pilot.mkv"), "video");
  return { root, musicRoot, movieRoot, tvRoot, movie };
}

async function scanOf(tree: Fixture) {
  return core.runLibraryScan({
    roots: [
      { path: tree.musicRoot, mediaType: "music" },
      { path: tree.movieRoot, mediaType: "movie" },
      { path: tree.tvRoot, mediaType: "tv" },
    ],
  });
}

function itemAt(scanId: string, suffix: string) {
  const page = core.getLibraryScanPage(scanId, { limit: 100 });
  const item = page?.items.find((candidate) => candidate.path.endsWith(suffix));
  assert.ok(item !== undefined, `expected an item ending in ${suffix}`);
  return item;
}

function candidate(rank: number, raterId = "movie.quality") {
  return {
    candidateId: `candidate-${rank}`,
    release: { indexerId: "test", protocol: "torrent" as const, sizeBytes: null },
    rating: {
      raterId,
      raterVersion: 1,
      rank,
      label: `rank ${rank}`,
      components: {},
    },
    validation: { outcome: "approved" as const, gate: null, reasons: [] },
  };
}

test("a dry run writes nothing and an apply writes an adopted row", async () => {
  const tree = fixture("apply");
  const treeBefore = signature(tree.root);
  const scan = await scanOf(tree);
  const movie = itemAt(scan.id, "Some Movie (2026) 1080p BluRay.mkv");
  assert.equal(movie.confidence, "confirmed");

  const dry = await core.adoptLibraryItems({
    scanId: scan.id,
    items: [movie.id],
    dryRun: true,
    recordedAt: "2026-12-11T12:00:00.000Z",
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.counts.wouldAdopt, 1);
  assert.equal(core.libraryStats().total, 0, "the first adoption test starts on an empty library");
  assert.equal(signature(tree.root), treeBefore);

  const applied = await core.adoptLibraryItems({
    scanId: scan.id,
    items: [movie.id],
    dryRun: false,
    recordedAt: "2026-12-11T12:00:00.000Z",
  });
  assert.equal(applied.counts.adopted, 1);
  const entry = applied.items[0]?.entry;
  assert.ok(entry !== null && entry !== undefined);
  assert.equal(entry.origin, "adopted");
  assert.equal(entry.decisionId, null);
  assert.equal(entry.decidedAt, null);
  assert.equal(entry.placedHow, "adopted");
  assert.equal(entry.subjectKind, "movie");
  assert.equal(entry.subjectId, "some-movie-2026");
  assert.equal(entry.quality?.label, "Blu-ray 1080p");
  assert.deepEqual(entry.components, {});
  assert.equal(entry.recordedAt, "2026-12-11T12:00:00.000Z");

  const listed = core.listLibraryEntries({ mediaType: "movie" });
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0]?.id, entry.id);
  assert.equal(core.libraryStats().byMediaType.movie, 1);
});

test("adopting twice is idempotent", async () => {
  const tree = fixture("idempotent");
  const scan = await scanOf(tree);
  const movie = itemAt(scan.id, "Some Movie (2026) 1080p BluRay.mkv");
  const before = core.libraryStats().total;
  const first = await core.adoptLibraryItems({ scanId: scan.id, items: [movie.id], dryRun: false });
  const second = await core.adoptLibraryItems({ scanId: scan.id, items: [movie.id], dryRun: false });

  assert.equal(first.counts.adopted, 1);
  assert.equal(second.counts.adopted, 0);
  assert.equal(second.counts.alreadyOwned, 1);
  assert.equal(second.items[0]?.action, "already-adopted");
  assert.equal(second.items[0]?.entry?.id, first.items[0]?.entry?.id);
  assert.equal(core.libraryStats().total, before + 1);
});

test("a possible item is adoptable only because a person named it", async () => {
  const tree = fixture("possible");
  const scan = await scanOf(tree);
  const possible = itemAt(scan.id, "01 - One.flac");
  assert.equal(possible.confidence, "possible");
  assert.equal(possible.rung, 3);

  const result = await core.adoptLibraryItems({
    scanId: scan.id,
    items: [possible.id],
    dryRun: false,
  });
  assert.equal(result.counts.adopted, 1);
  assert.equal(result.items[0]?.entry?.subjectKind, "release");
  assert.match(result.items[0]?.entry?.subjectId ?? "", /^folder:/);
  assert.equal(result.items[0]?.entry?.quality?.label, "Lossless 16-bit");
});

test("a file that changed after the scan is refused and writes no row", async () => {
  const tree = fixture("changed");
  const scan = await scanOf(tree);
  const movie = itemAt(scan.id, "Some Movie (2026) 1080p BluRay.mkv");
  await fs.promises.appendFile(tree.movie, "changed after the scan");

  const before = core.libraryStats().total;
  const result = await core.adoptLibraryItems({ scanId: scan.id, items: [movie.id], dryRun: false });
  assert.equal(result.counts.refused, 1);
  assert.equal(result.items[0]?.code, "changed-since-scan");
  assert.equal(core.libraryStats().total, before);
});

test("dev and ino still tell a certain identity from a well-evidenced one", async () => {
  const { identityCorroborated, identityMatches } = await import("../src/library/file-identity.js");
  const identity = { dev: 7, ino: 41, sizeBytes: 9, mtimeMs: 1.5 };
  const same = { dev: 7, ino: 41, size: 9, mtimeMs: 1.5, isFile: () => true } as unknown as fs.Stats;
  const renumbered = { dev: 7, ino: 42, size: 9, mtimeMs: 1.5, isFile: () => true } as unknown as fs.Stats;

  assert.equal(identityMatches(same, identity), true);
  assert.equal(identityCorroborated(same, identity), true, "the inode agrees too");
  assert.equal(identityMatches(renumbered, identity), true, "a remount does not change the file");
  assert.equal(
    identityCorroborated(renumbered, identity),
    false,
    "and the diagnostic can say the evidence was weaker this time",
  );
});

test("a file the network mount renumbered is still the same file", async () => {
  // A CIFS client synthesises an inode from what the server reports, and a
  // reconnect renumbers the share without touching a byte — measured on a real
  // deployment as 76 900 075 -> 77 341 416 with an identical mtime and size.
  // Requiring `ino` refused 962 of 1 000 unchanged files as changed.
  const tree = fixture("renumbered");
  const scan = await scanOf(tree);
  const movie = itemAt(scan.id, "Some Movie (2026) 1080p BluRay.mkv");

  const original = fs.promises.lstat;
  const patched = async (target: unknown): Promise<unknown> => {
    const stat = (await (original as (path: never) => Promise<Stats>)(target as never));
    stat.ino = stat.ino + 12345;
    stat.dev = stat.dev + 1;
    return stat;
  };
  (fs.promises as unknown as { lstat: typeof patched }).lstat = patched;
  try {
    const result = await core.adoptLibraryItems({ scanId: scan.id, items: [movie.id], dryRun: false });
    assert.equal(result.counts.adopted, 1, "size and mtime are the identity that survives a remount");
  } finally {
    (fs.promises as unknown as { lstat: typeof original }).lstat = original;
  }
});

test("a path an import already owns is not adopted twice", async () => {
  const tree = fixture("owned");
  const decision = core.recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "some-movie-2026",
    subjectName: "Some Movie",
    action: "import",
    outcome: "approved",
    quality: { raterId: "movie.quality", raterVersion: 1, rank: 9, label: "Blu-ray 1080p" },
    components: { quality: 1 },
    score: 1,
  });
  core.recordLibraryPlacements({
    decisionId: decision.id,
    placements: [{ path: tree.movie, how: "copy", bytes: fs.statSync(tree.movie).size }],
  });

  const before = core.libraryStats().total;
  const scan = await scanOf(tree);
  const movie = itemAt(scan.id, "Some Movie (2026) 1080p BluRay.mkv");
  const result = await core.adoptLibraryItems({ scanId: scan.id, items: [movie.id], dryRun: false });
  assert.equal(result.counts.alreadyOwned, 1);
  assert.equal(result.items[0]?.action, "already-owned");
  assert.equal(result.items[0]?.entry?.origin, "import");
  assert.equal(core.libraryStats().total, before);
});

test("an unmatched item is not adoptable", async () => {
  const tree = fixture("unmatched");
  const scan = await scanOf(tree);
  const orphan = itemAt(scan.id, "Pilot.mkv");
  assert.equal(orphan.confidence, "unmatched");
  assert.equal(orphan.reason, "tv-episode-coordinates-missing");
  const result = await core.adoptLibraryItems({ scanId: scan.id, items: [orphan.id], dryRun: false });
  assert.equal(result.items[0]?.code, "not-adoptable");
  assert.equal(result.counts.adopted, 0);
});

test("an adopted rating drives the upgrade comparison", async () => {
  const tree = fixture("upgrade");
  const scan = await scanOf(tree);
  const movie = itemAt(scan.id, "Some Movie (2026) 1080p BluRay.mkv");
  const adopted = await core.adoptLibraryItems({ scanId: scan.id, items: [movie.id], dryRun: false });
  const entry = adopted.items[0]?.entry;
  assert.ok(entry !== null && entry !== undefined);
  const existing = core.libraryEntryAsExistingFile(entry);
  assert.equal(existing.qualityRank, 9);
  assert.deepEqual(existing.components, {});

  const equal = core.decideUpgrade({
    candidate: candidate(9),
    existing,
    options: { weights: {} },
  });
  assert.equal(equal.upgrade, false);
  if (!equal.upgrade) assert.equal(equal.gate, "already_imported");

  const better = core.decideUpgrade({
    candidate: candidate(13),
    existing,
    options: { weights: {} },
  });
  assert.deepEqual(better, { upgrade: true, because: "quality" });
});

test("an unrated adopted row is excluded from the comparison", async () => {
  const tree = fixture("unrated");
  const unratedPath = path.join(tree.movieRoot, "Mystery Feature (2026)", "mystery.mkv");
  write(unratedPath, "unparseable");
  const scan = await scanOf(tree);
  const item = itemAt(scan.id, "mystery.mkv");
  assert.equal(item.facts.quality, null);
  const adopted = await core.adoptLibraryItems({ scanId: scan.id, items: [item.id], dryRun: false });
  const entry = adopted.items[0]?.entry;
  assert.ok(entry !== null && entry !== undefined);
  const existing = core.libraryEntryAsExistingFile(entry);
  assert.equal(existing.qualityRank, -1);

  const decision = core.decideUpgrade({
    candidate: candidate(9),
    existing,
    options: { weights: {} },
  });
  assert.equal(decision.upgrade, false);
  if (!decision.upgrade) assert.equal(decision.gate, "upgrade_denied");
});
