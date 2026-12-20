/**
 * The library record, tested where it lives.
 *
 * The module is imported by path because `packages/core/src/index.ts` is
 * another workstream's file and does not export it yet; the rest of the record
 * comes through the barrel, and both resolve to the same module instances.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CONFIG } from "../src/config/index.js";

import { at } from "./support-at.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-library-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
type Library = typeof import("../src/library/index.js");

let core: Core;
let library: Library;

before(async () => {
  core = await import("../src/index.js");
  library = await import("../src/library/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const QUALITY = { raterId: "tv-ladder", raterVersion: 1, rank: 3, label: "WEB 1080p" };

function approved(overrides: Record<string, unknown> = {}) {
  return core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s01e01",
    subjectName: "Show",
    action: "import",
    outcome: "approved",
    quality: QUALITY,
    ...overrides,
  });
}

function placed(file: string, bytes = 4096, how: "link" | "copy" | "move" = "link") {
  return { path: file, how, bytes };
}

test("an import is recorded as the decision's evidence, file by file", () => {
  const decision = approved({ at: "2026-12-04T21:00:00.000Z" });

  const recorded = library.recordLibraryPlacements({
    decisionId: decision.id,
    recordedAt: "2026-12-04T21:05:00.000Z",
    placements: [
      placed("/library/Show/Season 01/Show - S01E01.mkv"),
      placed("/library/Show/Season 01/Show - S01E02.mkv", 2048, "copy"),
    ],
  });

  assert.equal(recorded.length, 2);
  assert.ok(recorded.every((item) => item.created === true));

  const first = at(recorded, 0).entry;
  assert.equal(first.decisionId, decision.id);
  assert.equal(first.mediaType, "tv");
  assert.equal(first.subjectKind, "episode");
  assert.equal(first.subjectId, "show-s01e01");
  assert.equal(first.subjectName, "Show");
  assert.equal(first.path, "/library/Show/Season 01/Show - S01E01.mkv");
  assert.equal(first.sizeBytes, 4096);
  assert.equal(first.placedHow, "link");
  assert.equal(first.decidedAt, "2026-12-04T21:00:00.000Z");
  assert.equal(first.recordedAt, "2026-12-04T21:05:00.000Z");
  assert.deepEqual(first.quality, QUALITY);
  assert.equal(at(recorded, 1).entry.placedHow, "copy");

  const page = library.listLibraryEntries({ text: "Show - S01E0" });
  assert.equal(page.entries.length, 2);
  // Newest first: the second placement was written after the first.
  assert.equal(at(page.entries, 0).id, at(recorded, 1).entry.id);
  assert.equal(page.limit, CONFIG.list.defaultLimit.default);
  assert.equal(page.offset, 0);
});

test("the same decision imported twice adds no second row, and the schema owns that", () => {
  const decision = approved({ subjectId: "show-s02e01" });
  const input = {
    decisionId: decision.id,
    recordedAt: "2026-12-04T21:10:00.000Z",
    placements: [placed("/library/Show/Season 02/Show - S02E01.mkv")],
  };

  const first = library.recordLibraryPlacements(input);
  assert.equal(first[0]?.created, true);

  const second = library.recordLibraryPlacements({
    ...input,
    recordedAt: "2026-12-04T23:59:00.000Z",
  });
  assert.equal(second[0]?.created, false, "a repeat is not a new fact");
  assert.equal(second[0]?.entry.id, first[0]?.entry.id);
  assert.equal(
    second[0]?.entry.recordedAt,
    "2026-12-04T21:10:00.000Z",
    "the older row keeps the time it was actually recorded",
  );

  const rows = library.listLibraryEntries({ text: "S02E01" });
  assert.equal(rows.entries.length, 1);

  // The natural key is a constraint, not a convention in this module.
  assert.throws(
    () =>
      core.db().prepare(
        `INSERT INTO library_entries
           (recorded_at_ms, decided_at_ms, decision_id, media_type, subject_kind, subject_id,
            subject_name, path, size_bytes, placed_how)
         VALUES (epoch_ms(?), epoch_ms(?), ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "2026-12-04T21:10:00.000Z",
        decision.at,
        decision.id,
        "tv",
        "episode",
        "show-s02e01",
        "Show",
        "/library/Show/Season 02/Show - S02E01.mkv",
        4096,
        "link",
      ),
    /UNIQUE constraint failed/,
  );
});

test("a different decision placing the same path is a second fact, not a duplicate", () => {
  const upgradePath = "/library/Movie/Some Movie (2026)/Some Movie.mkv";
  const old = approved({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "some-movie-2026",
    subjectName: "Some Movie",
    quality: { raterId: "movie-ladder", raterVersion: 1, rank: 1, label: "WEB 720p" },
  });
  const better = approved({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "some-movie-2026",
    subjectName: "Some Movie",
    quality: { raterId: "movie-ladder", raterVersion: 1, rank: 3, label: "WEB 1080p" },
  });

  library.recordLibraryPlacements({ decisionId: old.id, placements: [placed(upgradePath)] });
  library.recordLibraryPlacements({
    decisionId: better.id,
    placements: [placed(upgradePath, 8192)],
  });

  const rows = library.listLibraryEntries({ text: "Some Movie.mkv" });
  assert.equal(rows.entries.length, 2, "path alone is not the key");
  assert.deepEqual(
    rows.entries.map((entry) => entry.decisionId),
    [better.id, old.id],
  );
});

test("only an approved decision may place a file, and a malformed placement is refused", () => {
  const rejected = core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s09e99",
    action: "grab",
    outcome: "rejected",
    reasons: [{ code: "identity", severity: "reject", message: "not this show" }],
  });

  assert.throws(
    () =>
      library.recordLibraryPlacements({
        decisionId: rejected.id,
        placements: [placed("/library/Show/Show - S09E99.mkv")],
      }),
    /only an approved decision/,
  );

  assert.throws(
    () =>
      library.recordLibraryPlacements({
        decisionId: 999_999,
        placements: [placed("/library/Show/nothing.mkv")],
      }),
    /no decision/,
  );

  const good = approved({ subjectId: "show-s03e01" });
  assert.throws(
    () =>
      library.recordLibraryPlacements({
        decisionId: good.id,
        placements: [placed("library/relative.mkv")],
      }),
    /must be an absolute path/,
  );
  assert.throws(
    () =>
      library.recordLibraryPlacements({
        decisionId: good.id,
        placements: [placed("/library/Show/big.mkv", -1)],
      }),
    /non-negative integer/,
  );
  assert.throws(
    () =>
      library.recordLibraryPlacements({
        decisionId: good.id,
        placements: [{ path: "/library/Show/x.mkv", bytes: 1, how: "teleport" } as never],
      }),
    /link, copy, move/,
  );
  assert.throws(() => library.getLibraryEntry(0), /positive integer/);

  assert.equal(
    library.listLibraryEntries({ text: "S09E99" }).entries.length,
    0,
    "a refused recording writes nothing",
  );
  assert.equal(library.listLibraryEntries({ text: "relative.mkv" }).entries.length, 0);
});

test("filters narrow to what they claim", () => {
  const movie = approved({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "another-movie-2024",
    subjectName: "Another Movie",
    quality: { raterId: "movie-ladder", raterVersion: 1, rank: 2, label: "WEB 720p" },
  });
  const music = approved({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "mbid-release-1",
    subjectName: "The Band — First Album",
    quality: { raterId: "music-ladder", raterVersion: 1, rank: 2, label: "FLAC 16/44.1" },
  });

  library.recordLibraryPlacements({
    decisionId: movie.id,
    placements: [placed("/library/Movies/Another Movie (2024)/Another Movie.mkv")],
  });
  library.recordLibraryPlacements({
    decisionId: music.id,
    placements: [placed("/library/Music/The Band/First Album/01 - One.flac", 900, "move")],
  });

  assert.equal(
    library.listLibraryEntries({ mediaType: "movie", text: "another" }).entries.length,
    1,
  );
  assert.equal(library.listLibraryEntries({ mediaType: "music" }).entries.length, 1);
  assert.equal(
    library.listLibraryEntries({ mediaType: "movie", text: "show" }).entries.length,
    0,
    "the media filter narrows the text match rather than replacing it",
  );

  // Text matches the subject name, the subject id or the path, case-insensitively.
  assert.equal(library.listLibraryEntries({ text: "another movie" }).entries.length, 1);
  assert.equal(library.listLibraryEntries({ text: "MBID-RELEASE-1" }).entries.length, 1);
  assert.equal(library.listLibraryEntries({ text: "01 - one.flac" }).entries.length, 1);
  assert.equal(library.listLibraryEntries({ text: "nothing matches this" }).entries.length, 0);

  // `%` and `_` are literal, not wildcards.
  assert.equal(library.listLibraryEntries({ text: "%" }).entries.length, 0);

  assert.equal(
    library.listLibraryEntries({ quality: "WEB 720p", text: "another" }).entries.length,
    1,
  );
  assert.equal(
    library.listLibraryEntries({ quality: "web 720p", text: "another" }).entries.length,
    1,
    "the quality label matches case-insensitively",
  );
  assert.equal(
    library.listLibraryEntries({ mediaType: "music", quality: "WEB 720p" }).entries.length,
    0,
  );
  assert.equal(
    library.listLibraryEntries({ mediaType: "music", quality: "FLAC 16/44.1" }).entries.length,
    1,
  );

  assert.throws(() => library.listLibraryEntries({ text: "   " }), /non-empty string/);
  assert.throws(
    () => library.listLibraryEntries({ mediaType: "book" as never }),
    /music, movie, tv/,
  );
});

test("pagination returns the page it claims, and clamps what it must", () => {
  const decision = approved({ subjectId: "show-s04e01" });
  library.recordLibraryPlacements({
    decisionId: decision.id,
    placements: Array.from({ length: 5 }, (_, index) =>
      placed(`/library/Show/Season 04/Filler-${index}.mkv`, 128 + index),
    ),
  });

  const newest = library.listLibraryEntries({ text: "Season 04", limit: 2 });
  assert.equal(newest.limit, 2);
  assert.equal(newest.offset, 0);
  assert.equal(newest.entries.length, 2);
  assert.deepEqual(
    newest.entries.map((entry) => entry.path),
    ["/library/Show/Season 04/Filler-4.mkv", "/library/Show/Season 04/Filler-3.mkv"],
  );

  const next = library.listLibraryEntries({ text: "Season 04", limit: 2, offset: 2 });
  assert.equal(next.offset, 2);
  assert.equal(next.entries.length, 2);
  assert.equal(next.entries[0]?.path, "/library/Show/Season 04/Filler-2.mkv");

  const past = library.listLibraryEntries({ text: "Season 04", limit: 2, offset: 10 });
  assert.deepEqual(past.entries, []);
  assert.equal(past.limit, 2);
  assert.equal(past.offset, 10);

  assert.equal(library.listLibraryEntries({ limit: 0 }).limit, 1);
  assert.equal(
    library.listLibraryEntries({ limit: 5000 }).limit,
    CONFIG.list.maxLimit.default,
    "a limit far above the max clamps to config.list.maxLimit",
  );
  assert.equal(library.listLibraryEntries({ offset: -3 }).offset, 0);
});

test("one entry by id, and an absent id is null rather than an error", () => {
  const decision = approved({ subjectId: "show-s05e01" });
  const recorded = at(
    library.recordLibraryPlacements({
      decisionId: decision.id,
      placements: [placed("/library/Show/Season 05/Show - S05E01.mkv")],
    }),
    0,
  );

  assert.deepEqual(library.getLibraryEntry(recorded.entry.id), recorded.entry);
  assert.equal(library.getLibraryEntry(9_999_999), null);
});

test("stats agree with the list, and carry every media type", () => {
  const stats = library.libraryStats();
  const all = library.listLibraryEntries({ limit: 1000 });

  assert.equal(stats.total, all.entries.length);
  assert.deepEqual(Object.keys(stats.byMediaType).sort(), ["movie", "music", "tv"]);

  let summed = 0;
  for (const [mediaType, count] of Object.entries(stats.byMediaType)) {
    summed += count;
    assert.equal(
      count,
      library.listLibraryEntries({ mediaType: mediaType as never, limit: 1000 }).entries.length,
      `count for ${mediaType} must match its filtered list`,
    );
  }
  assert.equal(summed, stats.total);

  const rated = all.entries.filter((entry) => entry.quality !== null);
  const qualitySum = stats.byQuality.reduce((sum, row) => sum + row.count, 0);
  assert.equal(qualitySum, rated.length);
  for (const row of stats.byQuality) {
    assert.equal(
      row.count,
      library.listLibraryEntries({ quality: row.label, limit: 1000 }).entries.length,
    );
  }
});

test("a decision that never rated leaves the quality absent, not zero", () => {
  const unrated = core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s06e01",
    subjectName: "Show",
    action: "import",
    outcome: "approved",
  });

  const recorded = at(
    library.recordLibraryPlacements({
      decisionId: unrated.id,
      placements: [placed("/library/Show/Season 06/Show - S06E01.mkv")],
    }),
    0,
  );

  assert.equal(recorded.entry.quality, null);
  assert.equal(library.listLibraryEntries({ quality: "WEB 1080p", text: "S06E01" }).entries.length, 0);
});
