import { test } from "node:test";
import assert from "node:assert/strict";

import {
  episodeInventory,
  pageEpisodeInventory,
  parseTvSubjectId,
  tvEpisodeSubjectId,
  tvSeriesKeyOf,
} from "../src/library/episodes.js";
import type { LibraryEntry } from "../src/library/types.js";

function tvEntry(id: number, subjectId: string, sizeBytes = 100): LibraryEntry {
  return {
    id,
    recordedAt: `2026-12-01T00:0${id}:00.000Z`,
    decidedAt: null,
    decisionId: null,
    origin: "adopted",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId,
    subjectName: "The Show",
    path: `/library/The Show/${id}.mkv`,
    sizeBytes,
    placedHow: "adopted",
    quality: { raterId: "tv", raterVersion: 1, rank: 5, label: "1080p" },
    components: null,
    revision: null,
    updatedAt: null,
  };
}

test("the TV subject grammar keeps series keys with colons and expands coordinate forms", () => {
  assert.deepEqual(parseTvSubjectId("tvdb:81189:s01e02"), {
    seriesKey: "tvdb:81189",
    seasonNumber: 1,
    episodes: [2],
    absolute: null,
    absoluteRange: null,
    seasonPack: false,
  });
  assert.deepEqual(parseTvSubjectId("tvdb:81189:s01e03,01"), {
    seriesKey: "tvdb:81189",
    seasonNumber: 1,
    episodes: [1, 3],
    absolute: null,
    absoluteRange: null,
    seasonPack: false,
  });
  assert.deepEqual(parseTvSubjectId("folder:show:s02"), {
    seriesKey: "folder:show",
    seasonNumber: 2,
    episodes: [],
    absolute: null,
    absoluteRange: null,
    seasonPack: true,
  });
  assert.deepEqual(parseTvSubjectId("anime:absolute-12-14"), {
    seriesKey: "anime",
    seasonNumber: null,
    episodes: [],
    absolute: 12,
    absoluteRange: [12, 14],
    seasonPack: false,
  });
  assert.equal(parseTvSubjectId("no-coordinates"), null);
  assert.equal(tvSeriesKeyOf("tvdb:81189:s01e02"), "tvdb:81189");
  assert.equal(tvEpisodeSubjectId("tvdb:81189", { season: 2, episodes: [4, 3] }), "tvdb:81189:s2e3,4");
  assert.equal(tvEpisodeSubjectId("tvdb:81189", { absolute: 12 }), "tvdb:81189:absolute-12");
});

test("the inventory expands season packs and absolute episodes and merges duplicates", () => {
  const inventory = episodeInventory([
    tvEntry(1, "tvdb:81189:s01e01,2", 1000),
    tvEntry(2, "tvdb:81189:s01e02", 500),
    tvEntry(3, "tvdb:81189:s03", 700),
    tvEntry(4, "tvdb:81189:absolute-12", 300),
    tvEntry(5, "movie:movie:tmdb:1"),
  ]);

  assert.deepEqual(
    inventory.map((entry) => [entry.subjectId, entry.seasonNumber, entry.episodeNumber, entry.absolute, entry.seasonPack]),
    [
      ["tvdb:81189:s1e1", 1, 1, null, false],
      ["tvdb:81189:s1e2", 1, 2, null, false],
      ["tvdb:81189:s3", 3, null, null, true],
      ["tvdb:81189:absolute-12", null, null, 12, false],
    ],
  );
  const second = inventory.find((entry) => entry.subjectId === "tvdb:81189:s1e2");
  assert.deepEqual(second?.entryIds, [1, 2], "a pack and a single episode share one episode record");
  assert.equal(second?.sizeBytes, 1500);
  assert.equal(second?.path, "/library/The Show/2.mkv");

  const page = pageEpisodeInventory(
    [tvEntry(1, "tvdb:81189:s01e01"), tvEntry(2, "tvdb:81189:s01e02")],
    { seasonNumber: 1, text: "show", limit: 1, offset: 1 },
  );
  assert.equal(page.page.total, 2);
  assert.equal(page.page.returned, 1);
  assert.equal(page.items[0]?.subjectId, "tvdb:81189:s1e2");
});
