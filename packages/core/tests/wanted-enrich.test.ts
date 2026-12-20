import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chartScoreFor,
  chartScores,
  enrichMusicCandidate,
  normaliseSignalCounts,
} from "../src/wanted/sources/enrich.js";
import type { MusicReleaseCandidate } from "../src/wanted/domains/music.js";

const ARTIST = "11111111-2222-3333-4444-555555555555";

function release(overrides: Partial<MusicReleaseCandidate> = {}): MusicReleaseCandidate {
  return {
    releaseId: "release-1",
    artistId: ARTIST,
    artist: "Beyoncé",
    title: "Album",
    released: "2026-12-01",
    ...overrides,
  };
}

test("signal counts are relative to the busiest artist", () => {
  const normalised = normaliseSignalCounts(
    new Map([
      ["a", 50],
      ["b", 10],
      ["c", 0],
    ]),
  );
  assert.equal(normalised.get("a"), 1);
  assert.equal(normalised.get("b"), 0.2);
  assert.equal(normalised.has("c"), false);
  assert.equal(normaliseSignalCounts(new Map()).size, 0);
});

test("a chart placing decays from rank one and is zero past the tail", () => {
  assert.equal(chartScoreFor(1, 1), 1);
  assert.equal(chartScoreFor(6, 1), 0.5);
  assert.equal(chartScoreFor(11, 1), 0);
  assert.equal(chartScoreFor(undefined, 1), 0);
  // A later best rank still makes that rank the head.
  assert.equal(chartScoreFor(5, 5), 1);
  assert.ok((chartScores(new Map([["x", 2], ["y", 4]])).get("x") ?? 0) > 0);
});

test("the merge adds tags, popularity, radio and a chart the source did not have", () => {
  const enriched = enrichMusicCandidate(release(), {
    popularity: new Map([[ARTIST, 0.8]]),
    radio: new Map([["beyonce", 0.25]]),
    chart: new Map([["beyonce", 0.9]]),
    genres: new Map([[ARTIST, ["symphonic metal", "Metal"]]]),
  });

  assert.deepEqual(enriched.genres, ["symphonic metal", "Metal"]);
  assert.equal(enriched.popularity, 0.8);
  assert.equal(enriched.radio, 0.25);
  assert.equal(enriched.chart, 0.9);
});

test("a source chart and a source relevance are not overwritten", () => {
  const enriched = enrichMusicCandidate(
    release({ chart: 0.4, relevance: 0.7, genres: ["Rock"] }),
    {
      popularity: new Map(),
      radio: new Map([["beyonce", 0.25]]),
      chart: new Map([["beyonce", 0.9]]),
      genres: new Map([[ARTIST, ["Pop"]]]),
    },
  );

  assert.equal(enriched.chart, 0.4);
  assert.equal(enriched.relevance, 0.7);
  assert.deepEqual(enriched.genres, ["Rock", "Pop"]);
});

test("an artist id that is not an MBID gets no tag or popularity lookup", () => {
  const enriched = enrichMusicCandidate(release({ artistId: "deezer:42" }), {
    popularity: new Map([["deezer:42", 1]]),
    radio: new Map([["beyonce", 0.3]]),
    chart: new Map(),
    genres: new Map([["deezer:42", ["Pop"]]]),
  });

  assert.equal(enriched.genres, undefined);
  assert.equal(enriched.popularity, undefined);
  assert.equal(enriched.radio, 0.3);
});
