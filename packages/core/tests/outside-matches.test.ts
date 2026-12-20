import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closeDb } from "../src/db.js";
import { recordDecision } from "../src/decisions.js";
import { migrate } from "../src/migrations.js";
import {
  listOutsideMatches,
  selectDecisionReleaseHashes,
  syncOutsideMatches,
} from "../src/persist/outside-matches.js";
import {
  isOutsideMatchWanted,
  releaseNameMatchesWanted,
} from "../src/wanted/outside-match.js";
import type { WantedItem } from "../src/wanted/types.js";

let stateDir: string;

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-outside-matches-"));
  process.env.FREEBOOTARR_STATE_DIR = stateDir;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_STATE_DIR;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  migrate();
});

afterEach(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function wanted(overrides: Partial<WantedItem> = {}): WantedItem {
  return {
    id: "wanted-1",
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1567605",
    subjectName: "Ebenezer (2026)",
    state: "wanted",
    reason: "wanted from Discover",
    createdAt: "2026-12-19T16:49:43.000Z",
    updatedAt: "2026-12-19T16:49:43.000Z",
    runId: null,
    origin: "manual",
    ...overrides,
  };
}

const REGISTRY = {
  "2026-12-19T23:00:00.000Z": Date.parse("2026-12-19T23:00:00.000Z"),
};

test("a release name matches a wanted movie by title and year, not another film with the same word", () => {
  const ebenezer = wanted();
  assert.equal(
    releaseNameMatchesWanted(ebenezer, "Ebenezer.2026.HC.1080p.WEB-DL.AAC5.1.H.264-DUDU.mkv"),
    true,
  );
  assert.equal(
    releaseNameMatchesWanted(ebenezer, "Boxing 2019 09 27 Daniel Dubois vs Ebenezer Tetteh 480p x264-mSD"),
    false,
  );
  assert.equal(
    releaseNameMatchesWanted(ebenezer, "Ebenezer and the Invisible World NSW-VENOM"),
    false,
  );
});

test("TV and music wanted items use the same release-name matchers as acquisition", () => {
  const show = wanted({
    id: "wanted-show",
    domainId: "tv.episode",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:1399:s01e02",
    subjectName: "A Show S01E02",
  });
  assert.equal(releaseNameMatchesWanted(show, "A.Show.S01E02.1080p.WEB-DL"), true);
  assert.equal(releaseNameMatchesWanted(show, "A.Show.S01E03.1080p.WEB-DL"), false);

  const album = wanted({
    id: "wanted-album",
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "rel-1",
    subjectName: "Björk — Homogenic",
  });
  assert.equal(releaseNameMatchesWanted(album, "Bjork-Homogenic-1997-WEB-FLAC"), true);
  assert.equal(releaseNameMatchesWanted(album, "Bjork-Debut-1993-WEB-FLAC"), false);
});

test("only active wanted states are matched", () => {
  assert.equal(isOutsideMatchWanted(wanted({ state: "wanted" })), true);
  assert.equal(isOutsideMatchWanted(wanted({ state: "found" })), true);
  assert.equal(isOutsideMatchWanted(wanted({ state: "grabbed" })), true);
  assert.equal(isOutsideMatchWanted(wanted({ state: "imported" })), false);
  assert.equal(isOutsideMatchWanted(wanted({ state: "ignored" })), false);
});

test("syncing outside matches records additions once, preserves first-seen and prunes disappeared items", () => {
  const first = {
    clientId: "qbit-main",
    itemId: "a".repeat(40),
    itemName: "Ebenezer.2026.HC.1080p.WEB-DL",
    wantedId: "wanted-1",
    mediaType: "movie" as const,
    subjectId: "tmdb:1567605",
    matchedBy: "name" as const,
  };
  const at = REGISTRY["2026-12-19T23:00:00.000Z"];

  const created = syncOutsideMatches(["qbit-main"], [first], at);
  assert.equal(created.added.length, 1);
  assert.equal(created.active.length, 1);
  assert.equal(created.removed, 0);
  assert.equal(created.added[0]?.firstSeenAt, at);
  assert.equal(created.added[0]?.matchedBy, "name");

  const repeated = syncOutsideMatches(["qbit-main"], [first], at + 60_000);
  assert.equal(repeated.added.length, 0, "a still-present match is not announced again");
  assert.equal(repeated.active[0]?.firstSeenAt, at);
  assert.equal(repeated.active[0]?.lastSeenAt, at + 60_000);

  const replaced = syncOutsideMatches(
    ["qbit-main"],
    [{ ...first, itemId: "b".repeat(40), itemName: "Other.2026.1080p", matchedBy: "hash" }],
    at + 120_000,
  );
  assert.equal(replaced.added.length, 1);
  assert.equal(replaced.removed, 1);
  assert.deepEqual(listOutsideMatches({ wantedIds: ["wanted-1"] }).map((match) => match.itemId), [
    "b".repeat(40),
  ]);
  assert.equal(listOutsideMatches({ wantedIds: ["missing"] }).length, 0);
});

test("decisions' recorded release hashes are grouped per subject for exact matches", () => {
  const hash = "c".repeat(40);
  recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1567605",
    subjectName: "Ebenezer (2026)",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "site-1", guid: "guid-1", infoHash: hash, sizeBytes: 4_000_000_000 },
  });
  const hashes = selectDecisionReleaseHashes(["tmdb:1567605", "tmdb:unknown"]);
  assert.equal(hashes.get("tmdb:1567605")?.has(hash), true);
  assert.equal(hashes.has("tmdb:unknown"), false);
  assert.equal(selectDecisionReleaseHashes([]).size, 0);
});
