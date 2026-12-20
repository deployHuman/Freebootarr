/**
 * The wanted engine's ownership answer: an adopted row is owned.
 *
 * The oracle asks the library record by the exact subject identity the domain
 * would propose. It is exercised here without a discovery run, so the proof is
 * about the answer rather than about a source that happens to be offline.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-wanted-ownership-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");

let core: Core;
let oracles: typeof import("../src/wanted-ownership.js");

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  oracles = await import("../src/wanted-ownership.js");
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function adoptedRow(input: {
  mediaType: "music" | "movie" | "tv";
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  path: string;
}): void {
  core.insertAdoptedLibraryRows([
    {
      recordedAt: "2026-12-11T12:00:00.000Z",
      decidedAt: null,
      decisionId: null,
      origin: "adopted",
      mediaType: input.mediaType,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      subjectName: input.subjectName,
      path: input.path,
      sizeBytes: 1,
      placedHow: "adopted",
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: null,
    },
  ]);
}

test("an adopted release answers the music oracle", async () => {
  adoptedRow({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "release-1",
    subjectName: "Album",
    path: "/library/Artist/Album/01.flac",
  });
  const oracle = oracles.musicLibraryOwnership();
  assert.equal(await oracle.owned({ releaseId: "release-1", title: "Album" }), true);
  assert.equal(await oracle.owned({ releaseId: "release-2", title: "Other" }), false);
});

test("a provider-id movie answers the movie oracle", async () => {
  adoptedRow({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    subjectName: "The Matrix",
    path: "/library/The Matrix (1999)/The Matrix.mkv",
  });
  const oracle = oracles.movieLibraryOwnership();
  assert.equal(
    await oracle.owned({ title: "The Matrix", year: 1999, subjectId: "tmdb:603" }),
    true,
  );
  assert.equal(
    await oracle.owned({ title: "The Matrix", year: 1999, subjectId: "tmdb:604" }),
    false,
  );
});

test("an adopted episode answers the TV oracle", async () => {
  adoptedRow({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show:s1e1",
    subjectName: "Show S01E01",
    path: "/library/Show/Season 01/Show - S01E01.mkv",
  });
  const oracle = oracles.tvLibraryOwnership();
  assert.equal(
    await oracle.owned({ seriesId: "show", seriesTitle: "Show", season: 1, episodes: [1] }),
    true,
  );
  assert.equal(
    await oracle.owned({ seriesId: "show", seriesTitle: "Show", season: 1, episodes: [2] }),
    false,
  );
});

test("the subject policy oracle reads the durable policy by catalog key", async () => {
  const { subjectPolicyOracle } = await import("../src/subject-policy.js");
  const at = "2026-12-14T12:00:00.000Z";
  core.writeSubjectPolicy({
    catalogKey: "music:release:release-1",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "release-1",
    tracking: "never",
    favourite: true,
    priority: 3,
    origin: "manual",
    reason: "not for me",
    createdAt: at,
    updatedAt: at,
    updatedBy: "test",
  });
  core.writeSubjectPolicy({
    catalogKey: "tv:series:show",
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "show",
    tracking: "all",
    favourite: false,
    priority: 0,
    origin: "manual",
    reason: null,
    createdAt: at,
    updatedAt: at,
    updatedBy: "test",
  });
  core.writeSubjectPolicy({
    catalogKey: "movie:movie:tmdb:604",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:604",
    tracking: "owned",
    favourite: false,
    priority: 0,
    origin: "manual",
    reason: null,
    createdAt: at,
    updatedAt: at,
    updatedBy: "test",
  });

  const oracle = subjectPolicyOracle();
  assert.deepEqual(
    await oracle.forSubject({ mediaType: "music", subjectKind: "release", subjectId: "release-1" }),
    { tracking: "never", favourite: true, priority: 3 },
  );
  assert.deepEqual(
    await oracle.forSubject({ mediaType: "tv", subjectKind: "episode", subjectId: "show:s1e2" }),
    { tracking: "all", favourite: false, priority: 0 },
  );
  assert.equal(
    await oracle.forSubject({ mediaType: "movie", subjectKind: "movie", subjectId: "tmdb:999" }),
    null,
  );
});
