/**
 * The discovery composition, end to end and offline.
 *
 * A fake transport answers every feed, so this exercises what the server wires:
 * fresh releases and chart albums become candidates, popularity, airplay, chart
 * placings and artist tags are merged before scoring, and the run's base signals
 * are read once however many sources ask for them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, type Settings } from "../src/settings.js";
import type { DiscoveryContext } from "../src/wanted/types.js";
import { createMusicDiscoverySources } from "../src/wanted/sources/discovery.js";

import { at } from "./support-at.js";

const ARTIST = "11111111-2222-3333-4444-555555555555";
const GROUP = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const NOW = "2026-12-04T12:00:00Z";

const settings: Settings = {
  ...DEFAULTS,
  lookback_days: 7,
  preferred_genres: { metal: 4 },
  radio: { ...DEFAULTS.radio, stations: ["sr:164", "sr:2576"] },
};

const taste = {
  preferredGenres: { metal: 4 },
  extraGenres: [],
  excludeGenres: [],
  seedArtists: [],
  blockedArtists: [],
  genreTopN: 40,
};

const context: DiscoveryContext = { limit: 50, now: NOW, taste };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function transport(radioPlays = 1) {
  const calls: string[] = [];
  const impl: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);

    if (url.includes("/explore/fresh-releases/")) {
      return json({
        payload: {
          releases: [
            {
              artist_credit_name: "Beyoncé",
              artist_mbids: [ARTIST],
              release_name: "Renaissance",
              release_group_mbid: GROUP,
              release_date: "2026-12-01",
              release_group_primary_type: "Album",
            },
          ],
        },
      });
    }
    if (url.includes("/stats/sitewide/artists")) {
      return json({ payload: { artists: [{ artist_mbid: ARTIST, listen_count: 100 }] } });
    }
    if (url.includes("getplaylistbychannelid")) {
      const played = Date.parse("2026-12-04T11:00:00Z");
      return json({
        song: Array.from({ length: radioPlays }, () => ({
          artist: "Beyoncé",
          starttimeutc: `/Date(${played})/`,
        })),
      });
    }
    if (url.includes("musicbrainz.org/ws/2/artist/")) {
      return json({ tags: [{ name: "Symphonic Metal" }, { name: "Metal" }] });
    }
    if (url.includes("api.deezer.com/chart/464/albums")) {
      return json({
        data: [
          {
            id: 42,
            title: "Radical Optimism",
            position: 1,
            record_type: "album",
            artist: { name: "Dua Lipa" },
          },
        ],
      });
    }
    if (url.includes("api.deezer.com/chart/0/tracks")) {
      return json({ data: [{ title: "Song", artist: { name: "Beyoncé" } }] });
    }
    if (url.includes("rss.marketingtools.apple.com")) {
      return json({ feed: { results: [] } });
    }
    // The other Deezer genre charts are empty today.
    if (url.includes("api.deezer.com/chart/")) return json({ data: [] });
    throw new Error(`unexpected request: ${url}`);
  };
  return { impl, calls };
}

test("a run merges fresh releases, charts, airplay, popularity and tags", async () => {
  const { impl, calls } = transport();
  const sources = createMusicDiscoverySources({
    settings,
    fetch: impl,
    userAgent: "Freebootarr-test/1.0",
    now: () => new Date(NOW),
    paceMs: 0,
  });

  const fresh = sources.find((source) => source.id === "listenbrainz-fresh");
  assert.ok(fresh, "the fresh source is wired");
  const freshRows = await fresh.fetch(context);
  assert.equal(freshRows.length, 1);
  const release = at(freshRows, 0);
  assert.equal(release.releaseId, GROUP);
  assert.equal(release.artistId, ARTIST);
  // The tag lookup supplies relevance; the other signals supply the rest.
  assert.deepEqual(release.genres, ["symphonic metal", "metal"]);
  assert.equal(release.popularity, 1);
  assert.equal(release.radio, 1);
  assert.equal(release.chart, 1);

  const chart = sources.find((source) => source.id === "deezer-464");
  assert.ok(chart, "one Deezer album chart per genre is wired");
  const chartRows = await chart.fetch(context);
  assert.equal(chartRows.length, 1);
  const chartRow = at(chartRows, 0);
  assert.equal(chartRow.title, "Radical Optimism");
  assert.equal(chartRow.chart, 1);
  assert.equal(chartRow.released, "2026-12-04");
  assert.ok(chartRow.genres?.includes("Metal"));

  // The sitewide chart and the radio window are run-level, not source-level.
  assert.equal(
    calls.filter((url) => url.includes("/stats/sitewide/artists")).length,
    1,
    "popularity is read once per run",
  );
});

test("an injected artist genre source replaces the MusicBrainz tag lookup", async () => {
  const { impl, calls } = transport();
  const asked: { artistId: string; artist: string }[][] = [];
  const sources = createMusicDiscoverySources({
    settings,
    fetch: impl,
    userAgent: "Freebootarr-test/1.0",
    now: () => new Date(NOW),
    paceMs: 0,
    genreSource: {
      id: "fixture-tags",
      async fetch(artists) {
        asked.push(artists.map((entry) => ({ ...entry })));
        return {
          genres: new Map(artists.map((entry) => [entry.artistId, ["trance"]])),
          cache: { tags: {} },
        };
      },
    },
  });

  const fresh = sources.find((source) => source.id === "listenbrainz-fresh");
  assert.ok(fresh, "the fresh source is wired");
  const release = at(await fresh.fetch(context), 0);
  assert.deepEqual(asked, [[{ artistId: ARTIST, artist: "Beyoncé" }]]);
  assert.deepEqual(release.genres, ["trance"]);
  assert.equal(
    calls.some((url) => url.includes("musicbrainz.org/ws/2/artist/")),
    false,
    "the selected source answers, not MusicBrainz",
  );
});

test("radio.min_plays keeps airplay below the threshold out of the signal", async () => {
  const { impl } = transport(1);
  const sources = createMusicDiscoverySources({
    settings: {
      ...settings,
      radio: { ...DEFAULTS.radio, stations: ["sr:164"], min_plays: 2 },
    },
    fetch: impl,
    userAgent: "Freebootarr-test/1.0",
    now: () => new Date(NOW),
    paceMs: 0,
  });

  const fresh = sources.find((source) => source.id === "listenbrainz-fresh");
  assert.ok(fresh, "the fresh source is wired");
  const release = at(await fresh.fetch(context), 0);
  assert.equal(release.radio, undefined, "one play is below min_plays 2");

  const counted = createMusicDiscoverySources({
    settings: {
      ...settings,
      radio: { ...DEFAULTS.radio, stations: ["sr:164"], min_plays: 2 },
    },
    fetch: transport(2).impl,
    userAgent: "Freebootarr-test/1.0",
    now: () => new Date(NOW),
    paceMs: 0,
  });
  const countedFresh = counted.find((source) => source.id === "listenbrainz-fresh");
  assert.ok(countedFresh, "the fresh source is wired");
  const countedRelease = at(await countedFresh.fetch(context), 0);
  assert.equal(countedRelease.radio, 1, "two plays meet the threshold and normalise to 1");
});
