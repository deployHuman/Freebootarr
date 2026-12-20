/**
 * Post-import screen metadata: one catalog key is refreshed from TMDB and its
 * TMM/Jellyfin NFO and artwork files are written beside the media, through the
 * same composition import-poll calls after a film or show commits.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac } from "../../core/tests/support-media.js";

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

const MOVIE = {
  id: 603,
  imdb_id: "tt0133093",
  title: "The Matrix",
  original_title: "The Matrix",
  release_date: "1999-03-31",
  overview: "A hacker learns the truth.",
  tagline: "Welcome to the Real World.",
  runtime: 136,
  status: "Released",
  vote_average: 8.2,
  vote_count: 25000,
  poster_path: "/matrix-poster.jpg",
  backdrop_path: "/matrix-backdrop.jpg",
  genres: [{ id: 28, name: "Action" }],
  production_companies: [{ id: 1, name: "Warner Bros." }],
  production_countries: [{ iso_3166_1: "US", name: "United States of America" }],
  credits: {
    cast: [
      { id: 6384, name: "Keanu Reeves", character: "Neo", order: 0, profile_path: "/keanu.jpg" },
    ],
    crew: [
      { id: 2, name: "Lana Wachowski", job: "Director", department: "Directing" },
      { id: 3, name: "Lilly Wachowski", job: "Screenplay", department: "Writing" },
    ],
  },
  images: {
    posters: [
      { file_path: "/matrix-poster.jpg", width: 1000, height: 1500, iso_639_1: "en" },
    ],
    backdrops: [
      { file_path: "/matrix-backdrop.jpg", width: 1920, height: 1080, iso_639_1: null },
    ],
    logos: [
      { file_path: "/matrix-logo.png", width: 500, height: 200, iso_639_1: "en" },
      { file_path: "/matrix-logo.svg", width: 500, height: 200, iso_639_1: "en" },
    ],
  },
  keywords: { keywords: [{ id: 1, name: "cyberpunk" }] },
  release_dates: {
    results: [{ iso_3166_1: "US", release_dates: [{ certification: "R", type: 3 }] }],
  },
  external_ids: { imdb_id: "tt0133093", tvdb_id: null },
};

test("an imported film gets rich TMDB details, TMM NFO and Jellyfin artwork", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-screen-metadata-"));
  const previousState = process.env.FREEBOOTARR_STATE_DIR;
  const previousOverture = process.env.OVERTURE_STATE_DIR;
  const previousKey = process.env.FREEBOOTARR_TMDB_API_KEY;
  const previousFanart = process.env.FREEBOOTARR_FANARTTV_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.FREEBOOTARR_STATE_DIR = stateDir;
  process.env.OVERTURE_STATE_DIR = stateDir;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
  process.env.FREEBOOTARR_TMDB_API_KEY = "test-tmdb-key";
  delete process.env.FREEBOOTARR_FANARTTV_API_KEY;

  const root = path.join(stateDir, "movies");
  const directory = path.join(root, "The Matrix (1999)");
  const file = path.join(directory, "The Matrix (1999).mkv");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(file, "video");

  const core = await import("@freebootarr/core");
  core.migrate();
  core.writeSettings(
    [
      { key: "media.movie.library_root", value: root },
      { key: "library.write_metadata", value: true },
    ],
    "test",
  );
  const at = "2026-12-16T20:00:00.000Z";
  core.db()
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
               'The Matrix', ?, 5, 'adopted', ?, NULL, NULL, NULL)`,
    )
    .run(at, file, JSON.stringify({ label: "bluray-1080p", rank: 8 }));

  const requests: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    requests.push(url);
    if (url.hostname === "api.themoviedb.org") {
      assert.equal(url.pathname, "/3/movie/603");
      const includes = (url.searchParams.get("append_to_response") ?? "").split(",");
      assert.ok(includes.includes("credits"));
      assert.ok(includes.includes("images"));
      assert.ok(includes.includes("release_dates"));
      return Response.json(MOVIE);
    }
    if (url.hostname === "image.tmdb.org") {
      const png = url.pathname.endsWith(".png");
      return new Response(png ? PNG : JPEG, {
        status: 200,
        headers: { "content-type": png ? "image/png" : "image/jpeg" },
      });
    }
    throw new Error(`unexpected request ${url.origin}${url.pathname}`);
  });
  t.after(() => {
    globalThis.fetch = previousFetch;
    core.closeDb();
    fs.rmSync(stateDir, { recursive: true, force: true });
    if (previousState === undefined) delete process.env.FREEBOOTARR_STATE_DIR;
    else process.env.FREEBOOTARR_STATE_DIR = previousState;
    if (previousOverture === undefined) delete process.env.OVERTURE_STATE_DIR;
    else process.env.OVERTURE_STATE_DIR = previousOverture;
    if (previousKey === undefined) delete process.env.FREEBOOTARR_TMDB_API_KEY;
    else process.env.FREEBOOTARR_TMDB_API_KEY = previousKey;
    if (previousFanart === undefined) delete process.env.FREEBOOTARR_FANARTTV_API_KEY;
    else process.env.FREEBOOTARR_FANARTTV_API_KEY = previousFanart;
  });

  const { enrichScreenSubject } = await import("../src/screen-metadata.js");
  const result = await enrichScreenSubject("movie:movie:tmdb:603", {
    actor: "test",
    now: () => at,
  });
  assert.ok(result !== null, "the enrichment ran with a TMDB provider");
  assert.equal(result.refreshed.written, 1);
  assert.equal(result.written?.written, 5);
  assert.equal(requests.filter((url) => url.hostname === "api.themoviedb.org").length, 1);

  const nfo = fs.readFileSync(path.join(directory, "The Matrix (1999).nfo"), "utf8");
  assert.match(nfo, /<title>The Matrix<\/title>/);
  assert.match(nfo, /<originaltitle>The Matrix<\/originaltitle>/);
  assert.match(nfo, /<tagline>Welcome to the Real World\.<\/tagline>/);
  assert.match(nfo, /<mpaa>R<\/mpaa>/);
  assert.match(nfo, /<director>Lana Wachowski<\/director>/);
  assert.match(nfo, /<credits>Lilly Wachowski<\/credits>/);
  assert.match(nfo, /<name>Keanu Reeves<\/name>/);
  assert.match(nfo, /<role>Neo<\/role>/);
  assert.match(nfo, /<genre>Action<\/genre>/);
  assert.match(nfo, /<studio>Warner Bros\.<\/studio>/);
  assert.match(nfo, /<uniqueid type="tmdb" default="true">603<\/uniqueid>/);
  assert.match(nfo, /<uniqueid type="imdb"[^>]*>tt0133093<\/uniqueid>/);
  assert.equal(nfo.includes(".svg"), false, "an SVG logo is not written as a raster sidecar");

  assert.ok(fs.existsSync(path.join(directory, "The Matrix (1999)-poster.jpg")));
  assert.ok(fs.existsSync(path.join(directory, "The Matrix (1999)-fanart.jpg")));
  assert.ok(fs.existsSync(path.join(directory, "The Matrix (1999)-clearlogo.png")));
  const actorFile = path.join(root, ".actors", "Keanu Reeves.jpg");
  assert.ok(fs.existsSync(actorFile), "the cast headshot was downloaded into .actors");
  assert.ok(nfo.includes(`<thumb>${actorFile}</thumb>`));

  const stored = core.selectSubjectMetadataByKey("movie:movie:tmdb:603");
  assert.equal(stored?.details?.cast[0]?.name, "Keanu Reeves");
  assert.equal(stored?.details?.certification, "R");
  assert.equal(stored?.artwork.some((entry) => entry.kind === "logo"), true);
});

test("a music refresh refuses a cover symlink that points outside the library root", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-music-symlink-"));
  const previousState = process.env.FREEBOOTARR_STATE_DIR;
  const previousOverture = process.env.OVERTURE_STATE_DIR;
  process.env.FREEBOOTARR_STATE_DIR = stateDir;
  process.env.OVERTURE_STATE_DIR = stateDir;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

  const root = path.join(stateDir, "music");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file = path.join(albumDir, "01 - First Song.flac");
  const outside = path.join(stateDir, "outside-cover.jpg");
  fs.mkdirSync(albumDir, { recursive: true });
  fs.writeFileSync(
    file,
    Buffer.concat([
      flac({ TITLE: "First Song", ALBUM: "Blue Album", DATE: "2001", TRACKNUMBER: "1" }),
      Buffer.from("AUDIO"),
    ]),
  );
  fs.writeFileSync(outside, "outside-bytes");
  fs.symlinkSync(outside, path.join(albumDir, "cover.jpg"));

  const core = await import("@freebootarr/core");
  core.migrate();
  core.writeSettings([{ key: "media.music.library_root", value: root }], "test");
  const at = "2026-12-16T20:00:00.000Z";
  core.db()
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', 'deezer:900',
               'The Band — Blue Album', ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
    )
    .run(at, file, fs.statSync(file).size);
  t.after(() => {
    core.closeDb();
    fs.rmSync(stateDir, { recursive: true, force: true });
    if (previousState === undefined) delete process.env.FREEBOOTARR_STATE_DIR;
    else process.env.FREEBOOTARR_STATE_DIR = previousState;
    if (previousOverture === undefined) delete process.env.OVERTURE_STATE_DIR;
    else process.env.OVERTURE_STATE_DIR = previousOverture;
  });

  const { refreshMusicSubject } = await import("../src/screen-metadata.js");
  const result = await refreshMusicSubject("music:release:deezer:900", { now: () => at });
  assert.ok(result !== null, "the album is a placed music title");
  assert.equal(
    result.items[0]?.warnings.some((message) => /resolves outside/.test(message)),
    true,
    JSON.stringify(result.items[0]?.warnings),
  );
  const stored = core.selectSubjectMetadataByKey("music:release:deezer:900");
  assert.equal(stored?.poster, null, "the escaping symlink is not recorded as the poster");
  assert.equal(stored?.state, "partial");
});

const SERIES = {
  id: 456,
  name: "Signal Show",
  original_name: "Signal Show",
  first_air_date: "2024-01-01",
  last_air_date: "2024-06-01",
  overview: "A show.",
  tagline: null,
  status: "Returning Series",
  episode_run_time: [45],
  vote_average: 7.5,
  vote_count: 100,
  poster_path: "/tv-poster.jpg",
  backdrop_path: "/tv-backdrop.jpg",
  genres: [{ id: 18, name: "Drama" }],
  networks: [{ id: 1, name: "Network" }],
  production_companies: [],
  production_countries: [{ iso_3166_1: "US", name: "United States of America" }],
  created_by: [{ id: 1, name: "Show Creator" }],
  credits: { cast: [], crew: [] },
  images: { posters: [], backdrops: [], logos: [] },
  keywords: { results: [{ id: 1, name: "mystery" }] },
  external_ids: { imdb_id: "tt1234567", tvdb_id: 999 },
  content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-14" }] },
  seasons: [{
    season_number: 1,
    name: "Season 1",
    overview: "First season.",
    air_date: "2024-01-01",
    episode_count: 8,
    poster_path: "/season1.jpg",
  }],
};

test("an imported TV season pack gets the series NFO and artwork in its series folder", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-screen-tv-metadata-"));
  const previousState = process.env.FREEBOOTARR_STATE_DIR;
  const previousOverture = process.env.OVERTURE_STATE_DIR;
  const previousKey = process.env.FREEBOOTARR_TMDB_API_KEY;
  const previousFanart = process.env.FREEBOOTARR_FANARTTV_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.FREEBOOTARR_STATE_DIR = stateDir;
  process.env.OVERTURE_STATE_DIR = stateDir;
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
  process.env.FREEBOOTARR_TMDB_API_KEY = "test-tmdb-key";
  delete process.env.FREEBOOTARR_FANARTTV_API_KEY;

  const root = path.join(stateDir, "tv");
  const seriesDir = path.join(root, "Signal Show (2024)");
  const seasonDir = path.join(seriesDir, "Season 01");
  const file = path.join(seasonDir, "Signal Show - S01E01 - WEB 1080p.mkv");
  fs.mkdirSync(seasonDir, { recursive: true });
  fs.writeFileSync(file, "video");

  const core = await import("@freebootarr/core");
  core.migrate();
  core.writeSettings(
    [
      { key: "media.tv.library_root", value: root },
      { key: "library.write_metadata", value: true },
    ],
    "test",
  );
  const at = "2026-12-16T20:00:00.000Z";
  core.db()
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'tv', 'episode', 'tmdb:456:s01',
               'Signal Show S01', ?, 5, 'adopted', ?, NULL, NULL, NULL)`,
    )
    .run(at, file, JSON.stringify({ label: "WEB 1080p", rank: 7 }));

  const requests: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    requests.push(url);
    if (url.hostname === "api.themoviedb.org") {
      assert.equal(url.pathname, "/3/tv/456");
      const includes = (url.searchParams.get("append_to_response") ?? "").split(",");
      assert.ok(includes.includes("credits"));
      assert.ok(includes.includes("content_ratings"));
      return Response.json(SERIES);
    }
    if (url.hostname === "image.tmdb.org") {
      const png = url.pathname.endsWith(".png");
      return new Response(png ? PNG : JPEG, {
        status: 200,
        headers: { "content-type": png ? "image/png" : "image/jpeg" },
      });
    }
    throw new Error(`unexpected request ${url.origin}${url.pathname}`);
  });
  t.after(() => {
    globalThis.fetch = previousFetch;
    core.closeDb();
    fs.rmSync(stateDir, { recursive: true, force: true });
    if (previousState === undefined) delete process.env.FREEBOOTARR_STATE_DIR;
    else process.env.FREEBOOTARR_STATE_DIR = previousState;
    if (previousOverture === undefined) delete process.env.OVERTURE_STATE_DIR;
    else process.env.OVERTURE_STATE_DIR = previousOverture;
    if (previousKey === undefined) delete process.env.FREEBOOTARR_TMDB_API_KEY;
    else process.env.FREEBOOTARR_TMDB_API_KEY = previousKey;
    if (previousFanart === undefined) delete process.env.FREEBOOTARR_FANARTTV_API_KEY;
    else process.env.FREEBOOTARR_FANARTTV_API_KEY = previousFanart;
  });

  const { enrichScreenSubject } = await import("../src/screen-metadata.js");
  const result = await enrichScreenSubject("tv:series:tmdb:456", {
    actor: "test",
    now: () => at,
  });
  assert.ok(result !== null, "the TV enrichment ran with a TMDB provider");
  assert.equal(result.refreshed.written, 1);
  assert.equal(result.written?.written, 4);
  assert.equal(requests.filter((url) => url.hostname === "api.themoviedb.org").length, 1);

  const nfo = fs.readFileSync(path.join(seriesDir, "tvshow.nfo"), "utf8");
  assert.match(nfo, /<tvshow>/);
  assert.match(nfo, /<title>Signal Show<\/title>/);
  assert.match(nfo, /<tvdbid>999<\/tvdbid>/);
  assert.match(nfo, /<mpaa>TV-14<\/mpaa>/);
  assert.ok(fs.existsSync(path.join(seriesDir, "poster.jpg")));
  assert.ok(fs.existsSync(path.join(seriesDir, "fanart.jpg")));
  assert.ok(fs.existsSync(path.join(seriesDir, "season01-poster.jpg")));
  assert.equal(fs.existsSync(path.join(seasonDir, "tvshow.nfo")), false);

  const stored = core.selectSubjectMetadataByKey("tv:series:tmdb:456");
  assert.equal(stored?.year, 2024);
  assert.equal(stored?.details?.seasons[0]?.seasonNumber, 1);
});
