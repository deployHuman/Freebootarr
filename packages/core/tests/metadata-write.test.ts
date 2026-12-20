/**
 * NFO and artwork writing: previews touch nothing, an apply needs the switch
 * and confirmation, existing files are backed up before the atomic write, and
 * an undo restores or removes only files still matching the written hash.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-metadata-write-"));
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

const POSTER = Buffer.from("FAKE-JPEG-POSTER-BYTES");

function movieFixture(label: string) {
  const root = path.join(stateDir, label, "movies");
  const directory = path.join(root, "The Matrix (1999)");
  const file = path.join(directory, "The Matrix (1999).mkv");
  const nfo = path.join(directory, "The Matrix (1999).nfo");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(file, "video");
  fs.writeFileSync(nfo, "<movie><title>Old title</title></movie>\n");
  const group: import("../src/index.js").CatalogGroup = {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    subjectName: "The Matrix",
    fileCount: 1,
    totalBytes: 5,
    qualityLabels: [],
    firstAddedAt: null,
    lastAddedAt: null,
  };
  const metadata: import("../src/index.js").SubjectMetadataRecord = {
    catalogKey: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    name: "The Matrix",
    sortName: "Matrix",
    year: 1999,
    overview: "A hacker learns the truth.",
    provider: "tmdb",
    providerId: "603",
    poster: { kind: "provider", provider: "tmdb", path: "/poster.jpg", size: "w342", source: "tmdb" },
    backdrop: null,
    details: {
      originalTitle: "The Matrix",
      tagline: "Welcome to the Real World.",
      releaseDate: "1999-03-31",
      endDate: null,
      status: "Released",
      homepage: null,
      certification: "R",
      runtimeMinutes: 136,
      rating: { value: 8.2, votes: 25000 },
      genres: ["Action"],
      countries: ["United States of America"],
      studios: ["Warner Bros."],
      keywords: ["cyberpunk"],
      directors: ["Lana Wachowski"],
      writers: ["Lilly Wachowski"],
      creators: [],
      cast: [
        {
          id: "6384",
          name: "Keanu Reeves",
          character: "Neo",
          order: 0,
          profilePath: "/keanu.jpg",
        },
      ],
      collection: null,
      seasons: [],
      imdbId: "tt0133093",
      tvdbId: null,
    },
    artwork: [
      {
        kind: "poster",
        ref: { kind: "provider", provider: "tmdb", path: "/poster.jpg", size: "original", source: "tmdb" },
      },
      {
        kind: "logo",
        ref: { kind: "provider", provider: "tmdb", path: "/logo.png", size: "original", source: "tmdb" },
      },
    ],
    localNfoPath: null,
    localArt: [],
    provenance: { name: "tmdb" },
    state: "online",
    fetchedAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
  };
  const deps: import("../src/index.js").MetadataWriteDeps = {
    groups: () => [group],
    metadata: () => metadata,
    aliases: () => [
      { provider: "tmdb", providerId: "603" },
      { provider: "imdb", providerId: "tt0133093" },
    ],
    files: () => [file],
    root: () => root,
    artwork: async () => ({ bytes: POSTER, mime: "image/jpeg" }),
  };
  return { root, directory, file, nfo, group, metadata, deps };
}

test("nfo writing previews, refuses without the switch or confirm, then writes with a backup and undoes", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: false }], "test");
  const fixture = movieFixture("movie-write");
  const originalNfo = fs.readFileSync(fixture.nfo);
  const posterTarget = path.join(fixture.directory, "The Matrix (1999)-poster.jpg");

  const preview = await core.writeLibraryMetadata(fixture.deps, { dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.runId, null);
  assert.equal(preview.writeMetadata, false);
  assert.equal(preview.scanned, 1);
  assert.equal(preview.planned, 4);
  assert.equal(preview.written, 0);
  assert.deepEqual(
    preview.items.map((item) => [item.kind, item.action]),
    [
      ["nfo", "write"],
      ["actor", "write"],
      ["poster", "write"],
      ["logo", "write"],
    ],
  );
  assert.ok(fs.readFileSync(fixture.nfo).equals(originalNfo), "preview changed the NFO");
  assert.equal(fs.existsSync(posterTarget), false, "preview created the poster");

  await assert.rejects(
    () => core.writeLibraryMetadata(fixture.deps, { dryRun: false, confirm: true }),
    (error: unknown) => error instanceof core.MetadataWriteError && error.code === "metadata-writes-disabled",
  );
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  await assert.rejects(
    () => core.writeLibraryMetadata(fixture.deps, { dryRun: false }),
    (error: unknown) => error instanceof core.MetadataWriteError && error.code === "confirm-required",
  );

  const applied = await core.writeLibraryMetadata(fixture.deps, {
    dryRun: false,
    confirm: true,
    actor: "test",
  });
  assert.equal(applied.written, 4);
  assert.equal(applied.failed, 0);
  assert.ok(applied.runId !== null);
  const nfoText = fs.readFileSync(fixture.nfo, "utf8");
  assert.match(nfoText, /<title>The Matrix<\/title>/);
  assert.match(nfoText, /<year>1999<\/year>/);
  assert.match(nfoText, /<plot>A hacker learns the truth\.<\/plot>/);
  assert.match(nfoText, /<uniqueid type="tmdb" default="true">603<\/uniqueid>/);
  assert.match(nfoText, /<imdbid>tt0133093<\/imdbid>/);
  assert.ok(fs.readFileSync(posterTarget).equals(POSTER));
  const logoItem = applied.items.find((item) => item.kind === "logo");
  assert.ok(logoItem !== undefined && fs.existsSync(logoItem.targetPath));
  assert.match(nfoText, /<actor>/);
  assert.match(nfoText, /<name>Keanu Reeves<\/name>/);
  const actorTarget = path.join(fixture.root, ".actors", "Keanu Reeves.jpg");
  assert.ok(fs.readFileSync(actorTarget).equals(POSTER));
  assert.ok(nfoText.includes(`<thumb>${actorTarget}</thumb>`));
  assert.match(nfoText, /<director>Lana Wachowski<\/director>/);
  assert.match(nfoText, /<mpaa>R<\/mpaa>/);
  assert.match(nfoText, /<rating name="themoviedb" max="10" default="true">/);

  const nfoItem = applied.items.find((item) => item.kind === "nfo");
  assert.ok(nfoItem?.backupPath !== null && nfoItem?.backupPath !== undefined);
  assert.ok(fs.readFileSync(nfoItem.backupPath).equals(originalNfo));
  assert.ok(
    nfoItem.backupPath.includes(`${path.sep}.held${path.sep}metadata-write${path.sep}`),
  );
  const rows = core.selectMetadataWritesForRun(applied.runId);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((row) => row.outcome === "written"));
  assert.ok(core.listEvents({ type: "library.metadata.written", limit: 10 }).length >= 2);

  const second = await core.writeLibraryMetadata(fixture.deps, {
    dryRun: false,
    confirm: true,
  });
  assert.equal(second.planned, 0);
  assert.equal(second.written, 0);
  assert.equal(second.skipped, 4);
  assert.equal(second.runId, null);

  const undoPreview = await core.undoLibraryMetadataWrite(applied.runId, { dryRun: true });
  assert.equal(undoPreview.counts.undone, 0);
  assert.equal(undoPreview.steps.length, 4);
  assert.ok(undoPreview.steps.every((step) => step.outcome === "planned"));
  assert.ok(fs.readFileSync(fixture.nfo, "utf8").includes("The Matrix"));

  const undone = await core.undoLibraryMetadataWrite(applied.runId, {
    dryRun: false,
    actor: "test",
  });
  assert.equal(undone.counts.undone, 4);
  assert.equal(undone.counts.refused, 0);
  assert.ok(fs.readFileSync(fixture.nfo).equals(originalNfo));
  assert.equal(fs.existsSync(posterTarget), false);
  assert.equal(fs.existsSync(actorTarget), false);
  assert.equal(fs.existsSync(nfoItem.backupPath), false);
  assert.ok(
    core.selectMetadataWritesForRun(applied.runId).every((row) => row.outcome === "undone"),
  );
  assert.ok(core.listEvents({ type: "library.metadata.undone", limit: 10 }).length >= 2);

  const repeat = await core.undoLibraryMetadataWrite(applied.runId, { dryRun: false });
  assert.equal(repeat.steps.length, 0);
});

test("a tv write puts tvshow.nfo and poster beside the series, and a music write copies cover art", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const tvRoot = path.join(stateDir, "tv-write", "tv");
  const seriesDir = path.join(tvRoot, "Signal Show (2024)");
  const seasonDir = path.join(seriesDir, "Season 01");
  const episode = path.join(seasonDir, "Signal Show - S01E01.mkv");
  fs.mkdirSync(seasonDir, { recursive: true });
  fs.writeFileSync(episode, "video");
  const tvGroup: import("../src/index.js").CatalogGroup = {
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:456",
    subjectName: "Signal Show",
    fileCount: 1,
    totalBytes: 5,
    qualityLabels: [],
    firstAddedAt: null,
    lastAddedAt: null,
  };
  const tvMetadata: import("../src/index.js").SubjectMetadataRecord = {
    catalogKey: "tv:series:tmdb:456",
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:456",
    name: "Signal Show",
    sortName: "Signal Show",
    year: 2024,
    overview: "A show.",
    provider: "tmdb",
    providerId: "456",
    poster: { kind: "provider", provider: "tmdb", path: "/tv.jpg", size: "w342", source: "tmdb" },
    backdrop: { kind: "provider", provider: "tmdb", path: "/tvfan.jpg", size: "w780", source: "tmdb" },
    details: {
      originalTitle: "Signal Show",
      tagline: null,
      releaseDate: "2024-01-01",
      endDate: null,
      status: "Returning Series",
      homepage: null,
      certification: null,
      runtimeMinutes: 45,
      rating: { value: 7.5, votes: 100 },
      genres: ["Drama"],
      countries: [],
      studios: ["Network"],
      keywords: [],
      directors: [],
      writers: [],
      creators: ["Show Creator"],
      cast: [],
      collection: null,
      seasons: [
        {
          seriesId: "456",
          seasonNumber: 1,
          name: "Season 1",
          overview: "First season.",
          airDate: "2024-01-01",
          episodeCount: 8,
          poster: {
            provider: "tmdb",
            path: "/season-one.jpg",
            kind: "poster",
            width: null,
            height: null,
            language: null,
          },
        },
      ],
      imdbId: null,
      tvdbId: null,
    },
    artwork: [
      {
        kind: "poster",
        ref: { kind: "provider", provider: "tmdb", path: "/tv.jpg", size: "original", source: "tmdb" },
      },
      {
        kind: "backdrop",
        ref: { kind: "provider", provider: "tmdb", path: "/tvfan.jpg", size: "original", source: "tmdb" },
      },
    ],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "online",
    fetchedAt: null,
    updatedAt: "2026-12-14T00:00:00.000Z",
  };
  const tvDeps: import("../src/index.js").MetadataWriteDeps = {
    groups: () => [tvGroup],
    metadata: () => tvMetadata,
    aliases: () => [],
    files: () => [episode],
    root: () => tvRoot,
    artwork: async (ref) =>
      ref.kind === "provider" && ref.path?.endsWith(".png") === true
        ? { bytes: Buffer.from("FANART"), mime: "image/png" }
        : ref.kind === "provider"
          ? { bytes: POSTER, mime: "image/jpeg" }
          : null,
  };
  const tvReport = await core.writeLibraryMetadata(tvDeps, { dryRun: false, confirm: true });
  assert.equal(tvReport.written, 4);
  assert.ok(fs.existsSync(path.join(seriesDir, "tvshow.nfo")));
  assert.ok(fs.existsSync(path.join(seriesDir, "poster.jpg")));
  assert.ok(fs.existsSync(path.join(seriesDir, "fanart.jpg")));
  assert.ok(fs.existsSync(path.join(seriesDir, "season01-poster.jpg")));
  assert.match(fs.readFileSync(path.join(seriesDir, "tvshow.nfo"), "utf8"), /<tvshow>/);

  const musicRoot = path.join(stateDir, "music-write", "music");
  const albumDir = path.join(musicRoot, "Artist", "Album");
  const track = path.join(albumDir, "01 - Track.flac");
  fs.mkdirSync(albumDir, { recursive: true });
  fs.writeFileSync(track, "audio");
  const musicGroup: import("../src/index.js").CatalogGroup = {
    mediaType: "music",
    subjectKind: "release",
    subjectId: "release-1",
    subjectName: "Album",
    fileCount: 1,
    totalBytes: 5,
    qualityLabels: [],
    firstAddedAt: null,
    lastAddedAt: null,
  };
  const musicMetadata: import("../src/index.js").SubjectMetadataRecord = {
    catalogKey: "music:release:release-1",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "release-1",
    name: "Album",
    sortName: "Album",
    year: 2020,
    overview: null,
    provider: "musicbrainz",
    providerId: "release-1",
    poster: {
      kind: "provider",
      provider: "cover-art-archive",
      id: "11111111-1111-1111-1111-111111111111",
      size: "250",
      source: "cover-art-archive",
    },
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "online",
    fetchedAt: null,
    updatedAt: "2026-12-14T00:00:00.000Z",
  };
  const musicReport = await core.writeLibraryMetadata(
    {
      groups: () => [musicGroup],
      metadata: () => musicMetadata,
      aliases: () => [],
      files: () => [track],
      root: () => musicRoot,
      artwork: async () => ({ bytes: POSTER, mime: "image/jpeg" }),
    },
    { dryRun: false, confirm: true },
  );
  assert.equal(musicReport.written, 1);
  assert.ok(fs.existsSync(path.join(albumDir, "cover.jpg")));
  assert.equal(musicReport.items.some((item) => item.kind === "nfo"), false);
});

test("the Plex layout writes folder-level movie art and per-episode TV NFOs", async () => {
  core.writeSettings(
    [
      { key: "library.write_metadata", value: true },
      { key: "media.movie.metadata.layout", value: "plex" },
      { key: "media.tv.metadata.layout", value: "plex" },
    ],
    "test",
  );
  try {
    const movie = movieFixture("movie-plex");
    const movieDeps: import("../src/index.js").MetadataWriteDeps = {
      ...movie.deps,
      artwork: async (ref) =>
        ref.kind === "provider" && ref.path?.endsWith(".png") === true
          ? { bytes: Buffer.from("FAKE-PNG-LOGO"), mime: "image/png" }
          : { bytes: POSTER, mime: "image/jpeg" },
    };
    const moviePreview = await core.writeLibraryMetadata(movieDeps, { dryRun: true });
    const moviePoster = moviePreview.items.find((item) => item.kind === "poster");
    const movieLogo = moviePreview.items.find((item) => item.kind === "logo");
    assert.equal(moviePoster?.targetPath, path.join(movie.directory, "poster.jpg"));
    assert.equal(movieLogo?.targetPath, path.join(movie.directory, "clearlogo.png"));
    const movieApplied = await core.writeLibraryMetadata(movieDeps, {
      dryRun: false,
      confirm: true,
    });
    assert.equal(movieApplied.failed, 0);
    assert.ok(fs.existsSync(path.join(movie.directory, "poster.jpg")));
    assert.ok(fs.existsSync(path.join(movie.directory, "clearlogo.png")));
    assert.equal(fs.existsSync(path.join(movie.directory, "The Matrix (1999)-poster.jpg")), false);

    const tvRoot = path.join(stateDir, "tv-plex", "tv");
    const seriesDir = path.join(tvRoot, "Signal Show (2024)");
    const seasonDir = path.join(seriesDir, "Season 01");
    const firstEpisode = path.join(seasonDir, "Signal Show - S01E01.mkv");
    const secondEpisode = path.join(seasonDir, "Signal Show - S01E02.mkv");
    fs.mkdirSync(seasonDir, { recursive: true });
    fs.writeFileSync(firstEpisode, "video");
    fs.writeFileSync(secondEpisode, "video");
    const tvGroup: import("../src/index.js").CatalogGroup = {
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "tmdb:456",
      subjectName: "Signal Show",
      fileCount: 2,
      totalBytes: 10,
      qualityLabels: [],
      firstAddedAt: null,
      lastAddedAt: null,
    };
    const tvMetadata: import("../src/index.js").SubjectMetadataRecord = {
      catalogKey: "tv:series:tmdb:456",
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "tmdb:456",
      name: "Signal Show",
      sortName: "Signal Show",
      year: 2024,
      overview: "A show.",
      provider: "tmdb",
      providerId: "456",
      poster: { kind: "provider", provider: "tmdb", path: "/tv.jpg", size: "w342", source: "tmdb" },
      backdrop: { kind: "provider", provider: "tmdb", path: "/tvfan.jpg", size: "w780", source: "tmdb" },
      details: {
        originalTitle: "Signal Show",
        tagline: null,
        releaseDate: "2024-01-01",
        endDate: null,
        status: "Returning Series",
        homepage: null,
        certification: null,
        runtimeMinutes: 45,
        rating: { value: 7.5, votes: 100 },
        genres: ["Drama"],
        countries: [],
        studios: ["Network"],
        keywords: [],
        directors: [],
        writers: [],
        creators: ["Show Creator"],
        cast: [],
        collection: null,
        seasons: [
          {
            seriesId: "456",
            seasonNumber: 1,
            name: "Season 1",
            overview: "First season.",
            airDate: "2024-01-01",
            episodeCount: 2,
            poster: {
              provider: "tmdb",
              path: "/season-one.jpg",
              kind: "poster",
              width: null,
              height: null,
              language: null,
            },
            episodes: [
              {
                seriesId: "456",
                seasonNumber: 1,
                episodeNumber: 1,
                id: "63056",
                title: "Pilot",
                overview: "First episode.",
                airDate: "2024-01-01",
                runtimeMinutes: 45,
                still: {
                  provider: "tmdb",
                  path: "/episode-one-still.jpg",
                  kind: "still",
                  width: null,
                  height: null,
                  language: null,
                },
              },
              {
                seriesId: "456",
                seasonNumber: 1,
                episodeNumber: 2,
                id: "63057",
                title: "Second",
                overview: "Second episode.",
                airDate: "2024-01-08",
                runtimeMinutes: 45,
                still: null,
              },
            ],
          },
        ],
        imdbId: null,
        tvdbId: null,
      },
      artwork: [
        {
          kind: "poster",
          ref: { kind: "provider", provider: "tmdb", path: "/tv.jpg", size: "original", source: "tmdb" },
        },
        {
          kind: "backdrop",
          ref: { kind: "provider", provider: "tmdb", path: "/tvfan.jpg", size: "original", source: "tmdb" },
        },
      ],
      localNfoPath: null,
      localArt: [],
      provenance: {},
      state: "online",
      fetchedAt: null,
      updatedAt: "2026-12-14T00:00:00.000Z",
    };
    const tvDeps: import("../src/index.js").MetadataWriteDeps = {
      groups: () => [tvGroup],
      metadata: () => tvMetadata,
      aliases: () => [],
      files: () => [firstEpisode, secondEpisode],
      root: () => tvRoot,
      artwork: async () => ({ bytes: POSTER, mime: "image/jpeg" }),
    };
    const tvReport = await core.writeLibraryMetadata(tvDeps, { dryRun: false, confirm: true });
    assert.equal(tvReport.failed, 0);
    assert.ok(fs.existsSync(path.join(seriesDir, "tvshow.nfo")));
    assert.ok(fs.existsSync(path.join(seriesDir, "poster.jpg")));
    assert.ok(fs.existsSync(path.join(seriesDir, "fanart.jpg")));
    assert.ok(fs.existsSync(path.join(seasonDir, "Season01.jpg")));
    assert.equal(fs.existsSync(path.join(seriesDir, "season01-poster.jpg")), false);
    const firstNfo = fs.readFileSync(
      path.join(seasonDir, "Signal Show - S01E01.nfo"),
      "utf8",
    );
    assert.match(firstNfo, /<episodedetails>/);
    assert.match(firstNfo, /<title>Pilot<\/title>/);
    assert.match(firstNfo, /<season>1<\/season>/);
    assert.match(firstNfo, /<episode>1<\/episode>/);
    assert.match(firstNfo, /<uniqueid type="tmdb" default="true">63056<\/uniqueid>/);
    assert.match(firstNfo, /<thumb>https:\/\/image\.tmdb\.org\/t\/p\/original\/episode-one-still\.jpg<\/thumb>/);
    const secondNfo = fs.readFileSync(
      path.join(seasonDir, "Signal Show - S01E02.nfo"),
      "utf8",
    );
    assert.match(secondNfo, /<title>Second<\/title>/);
    assert.match(secondNfo, /<episode>2<\/episode>/);
  } finally {
    core.writeSettings(
      [
        { key: "media.movie.metadata.layout", value: "kodi-jellyfin" },
        { key: "media.tv.metadata.layout", value: "kodi-jellyfin" },
      ],
      "test",
    );
  }
});

test("the Plex TV layout reports an episode with no cached metadata", async () => {
  core.writeSettings(
    [
      { key: "library.write_metadata", value: true },
      { key: "media.tv.metadata.layout", value: "plex" },
    ],
    "test",
  );
  try {
    const tvRoot = path.join(stateDir, "tv-plex-missing", "tv");
    const seriesDir = path.join(tvRoot, "Signal Show (2024)");
    const seasonDir = path.join(seriesDir, "Season 01");
    const episode = path.join(seasonDir, "Signal Show - S01E03.mkv");
    fs.mkdirSync(seasonDir, { recursive: true });
    fs.writeFileSync(episode, "video");
    const group: import("../src/index.js").CatalogGroup = {
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "tmdb:456",
      subjectName: "Signal Show",
      fileCount: 1,
      totalBytes: 5,
      qualityLabels: [],
      firstAddedAt: null,
      lastAddedAt: null,
    };
    const metadata: import("../src/index.js").SubjectMetadataRecord = {
      catalogKey: "tv:series:tmdb:456",
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "tmdb:456",
      name: "Signal Show",
      sortName: "Signal Show",
      year: 2024,
      overview: "A show.",
      provider: "tmdb",
      providerId: "456",
      poster: null,
      backdrop: null,
      details: {
        originalTitle: "Signal Show",
        tagline: null,
        releaseDate: "2024-01-01",
        endDate: null,
        status: "Returning Series",
        homepage: null,
        certification: null,
        runtimeMinutes: 45,
        rating: null,
        genres: [],
        countries: [],
        studios: [],
        keywords: [],
        directors: [],
        writers: [],
        creators: [],
        cast: [],
        collection: null,
        seasons: [
          {
            seriesId: "456",
            seasonNumber: 1,
            name: "Season 1",
            overview: null,
            airDate: "2024-01-01",
            episodeCount: 3,
            poster: null,
            episodes: [],
          },
        ],
        imdbId: null,
        tvdbId: null,
      },
      artwork: [],
      localNfoPath: null,
      localArt: [],
      provenance: {},
      state: "online",
      fetchedAt: null,
      updatedAt: "2026-12-14T00:00:00.000Z",
    };
    const preview = await core.writeLibraryMetadata(
      {
        groups: () => [group],
        metadata: () => metadata,
        aliases: () => [],
        files: () => [episode],
        root: () => tvRoot,
      },
      { dryRun: true },
    );
    const missing = preview.items.find(
      (item) => item.targetPath === path.join(seasonDir, "Signal Show - S01E03.nfo"),
    );
    assert.equal(missing?.action, "skip");
    assert.equal(missing?.code, "missing-episode-metadata");
  } finally {
    core.writeSettings(
      [{ key: "media.tv.metadata.layout", value: "kodi-jellyfin" }],
      "test",
    );
  }
});

test("writes refuse symlinked targets and files outside the configured root", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const fixture = movieFixture("movie-refuse");
  const outside = path.join(stateDir, "movie-refuse", "outside.txt");
  fs.writeFileSync(outside, "outside");
  fs.rmSync(fixture.nfo);
  fs.symlinkSync(outside, fixture.nfo);
  const preview = await core.writeLibraryMetadata(fixture.deps, { dryRun: true });
  const nfo = preview.items.find((item) => item.kind === "nfo");
  assert.equal(nfo?.action, "refuse");
  assert.equal(nfo?.code, "not-regular");
  assert.equal(fs.readlinkSync(fixture.nfo), outside);

  const outsideDeps: import("../src/index.js").MetadataWriteDeps = {
    ...fixture.deps,
    files: () => [outside],
  };
  const missing = await core.writeLibraryMetadata(outsideDeps, { dryRun: true });
  assert.equal(missing.items[0]?.code, "no-file");
});

test("sidecars follow the movie file, never a screenshot imported after it", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const fixture = movieFixture("movie-screens");
  // A release folder's screenshots were imported after the feature, so the
  // newest-first list a subject's files come back in starts with a screenshot.
  const screens = path.join(stateDir, "movie-screens", "movies", "Matrix.1999.RELEASE", "Screens");
  fs.mkdirSync(screens, { recursive: true });
  const shot = path.join(screens, "mpv-shot0007.jpg");
  fs.writeFileSync(shot, "screenshot");
  const releaseNfo = path.join(screens, "release.nfo");
  fs.writeFileSync(releaseNfo, "<movie><title>Release</title></movie>\n");
  const withSidecars: import("../src/index.js").MetadataWriteDeps = {
    ...fixture.deps,
    files: () => [shot, releaseNfo, fixture.file],
  };

  const preview = await core.writeLibraryMetadata(withSidecars, { dryRun: true });
  const targets = preview.items.map((item) => [item.kind, item.targetPath]);
  assert.deepEqual(targets, [
    ["nfo", fixture.nfo],
    ["actor", path.join(fixture.root, ".actors", "Keanu Reeves.jpg")],
    ["poster", path.join(fixture.directory, "The Matrix (1999)-poster.jpg")],
    ["logo", path.join(fixture.directory, "The Matrix (1999)-clearlogo.jpg")],
  ]);
  assert.equal(
    preview.items.some((item) => item.targetPath.startsWith(screens)),
    false,
    "nothing may be written beside a screenshot",
  );

  const applied = await core.writeLibraryMetadata(withSidecars, {
    dryRun: false,
    confirm: true,
    actor: "test",
  });
  assert.equal(applied.failed, 0);
  assert.equal(applied.written, 4);
  assert.deepEqual(fs.readdirSync(screens).sort(), ["mpv-shot0007.jpg", "release.nfo"]);
});

test("a sample beside the feature does not become the file sidecars name", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const fixture = movieFixture("movie-sample");
  const sample = path.join(fixture.directory, "The Matrix (1999)-sample.mkv");
  fs.writeFileSync(sample, "smp");
  const withSample: import("../src/index.js").MetadataWriteDeps = {
    ...fixture.deps,
    files: () => [sample, fixture.file],
  };

  const preview = await core.writeLibraryMetadata(withSample, { dryRun: true });
  assert.deepEqual(
    preview.items.map((item) => [item.kind, path.basename(item.targetPath)]),
    [
      ["nfo", "The Matrix (1999).nfo"],
      ["actor", "Keanu Reeves.jpg"],
      ["poster", "The Matrix (1999)-poster.jpg"],
      ["logo", "The Matrix (1999)-clearlogo.jpg"],
    ],
  );
});

test("cast headshots follow the media-server path and the remote/off choices", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const fixture = movieFixture("movie-cast-modes");
  const written = await core.writeLibraryMetadata(fixture.deps, { dryRun: false, confirm: true });
  assert.equal(written.failed, 0);
  assert.ok(
    fs
      .readFileSync(fixture.nfo, "utf8")
      .includes(
        `<thumb>${path.join(fixture.root, ".actors", "Keanu Reeves.jpg")}</thumb>`,
      ),
    "a blank media-server path keeps this app's own path",
  );

  core.writeSettings(
    [{ key: "media.movie.metadata.cast_images_path", value: "/media/movies" }],
    "test",
  );
  const mapped = await core.writeLibraryMetadata(fixture.deps, { dryRun: false, confirm: true });
  assert.equal(mapped.failed, 0);
  const nfo = fs.readFileSync(fixture.nfo, "utf8");
  assert.ok(nfo.includes("<thumb>/media/movies/.actors/Keanu Reeves.jpg</thumb>"));
  assert.ok(
    fs.existsSync(path.join(fixture.root, ".actors", "Keanu Reeves.jpg")),
    "the file still lands in this app's library folder",
  );

  core.writeSettings([{ key: "media.movie.metadata.cast_images", value: "off" }], "test");
  const off = await core.writeLibraryMetadata(fixture.deps, { dryRun: false, confirm: true });
  assert.equal(off.failed, 0);
  assert.equal(off.items.some((item) => item.kind === "actor"), false);
  assert.doesNotMatch(fs.readFileSync(fixture.nfo, "utf8"), /<thumb>/);

  core.writeSettings(
    [
      { key: "media.movie.metadata.cast_images", value: "remote" },
      { key: "media.movie.metadata.cast_images_path", value: "" },
    ],
    "test",
  );
  const remote = await core.writeLibraryMetadata(fixture.deps, { dryRun: false, confirm: true });
  assert.equal(remote.failed, 0);
  assert.match(
    fs.readFileSync(fixture.nfo, "utf8"),
    /<thumb>https:\/\/image\.tmdb\.org\/t\/p\/h632\/keanu\.jpg<\/thumb>/,
  );

  core.writeSettings(
    [{ key: "media.movie.metadata.cast_images", value: "local" }],
    "test",
  );
});

test("actor headshots live once at the library root and are reused across titles", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const first = movieFixture("movie-shared-actors");
  const firstWrite = await core.writeLibraryMetadata(first.deps, { dryRun: false, confirm: true });
  assert.equal(firstWrite.failed, 0);

  const secondDirectory = path.join(first.root, "The Matrix Reloaded (2003)");
  fs.mkdirSync(secondDirectory, { recursive: true });
  const secondFile = path.join(secondDirectory, "The Matrix Reloaded (2003).mkv");
  fs.writeFileSync(secondFile, "video");
  const secondGroup: import("../src/index.js").CatalogGroup = {
    ...first.group,
    subjectId: "tmdb:604",
    subjectName: "The Matrix Reloaded",
  };
  const secondKey = "movie:movie:tmdb:604";
  const secondMetadata: import("../src/index.js").SubjectMetadataRecord = {
    ...first.metadata,
    catalogKey: secondKey,
    subjectId: "tmdb:604",
    name: "The Matrix Reloaded",
  };
  const secondWrite = await core.writeLibraryMetadata(
    {
      ...first.deps,
      groups: () => [secondGroup],
      metadata: () => secondMetadata,
      aliases: () => [{ provider: "tmdb", providerId: "604" }],
      files: () => [secondFile],
    },
    { dryRun: false, confirm: true },
  );
  assert.equal(secondWrite.failed, 0);
  const actorItem = secondWrite.items.find((item) => item.kind === "actor");
  assert.equal(actorItem?.outcome, "skipped");
  assert.equal(actorItem?.code, "no-changes");

  const shared = path.join(first.root, ".actors", "Keanu Reeves.jpg");
  assert.ok(fs.readFileSync(shared).equals(POSTER));
  assert.equal(fs.existsSync(path.join(first.directory, ".actors")), false);
  assert.equal(fs.existsSync(path.join(secondDirectory, ".actors")), false);
  const secondNfo = fs.readFileSync(
    path.join(secondDirectory, "The Matrix Reloaded (2003).nfo"),
    "utf8",
  );
  assert.ok(secondNfo.includes(`<thumb>${shared}</thumb>`));
});

test("two people with the same name get separate shared headshots", async () => {
  core.writeSettings([{ key: "library.write_metadata", value: true }], "test");
  const first = movieFixture("movie-actor-collision");
  const firstWrite = await core.writeLibraryMetadata(first.deps, { dryRun: false, confirm: true });
  assert.equal(firstWrite.failed, 0);

  const OTHER = Buffer.from("FAKE-JPEG-OTHER-ACTOR-BYTES");
  const secondDirectory = path.join(first.root, "Primetime (2026)");
  fs.mkdirSync(secondDirectory, { recursive: true });
  const secondFile = path.join(secondDirectory, "Primetime (2026).mkv");
  fs.writeFileSync(secondFile, "video");
  const secondGroup: import("../src/index.js").CatalogGroup = {
    ...first.group,
    subjectId: "tmdb:777",
    subjectName: "Primetime",
  };
  const secondKey = "movie:movie:tmdb:777";
  const firstDetails = first.metadata.details;
  assert.ok(firstDetails !== null);
  const secondMetadata: import("../src/index.js").SubjectMetadataRecord = {
    ...first.metadata,
    catalogKey: secondKey,
    subjectId: "tmdb:777",
    name: "Primetime",
    details: {
      ...firstDetails,
      cast: [
        {
          id: "6602450",
          name: "Keanu Reeves",
          character: "Host",
          order: 0,
          profilePath: "/keanu-other.jpg",
        },
      ],
    },
  };
  const secondDeps: import("../src/index.js").MetadataWriteDeps = {
    ...first.deps,
    groups: () => [secondGroup],
    metadata: () => secondMetadata,
    aliases: () => [{ provider: "tmdb", providerId: "777" }],
    files: () => [secondFile],
    artwork: async (ref) =>
      ref.kind === "provider" && ref.path === "/keanu-other.jpg"
        ? { bytes: OTHER, mime: "image/jpeg" }
        : { bytes: POSTER, mime: "image/jpeg" },
  };

  const secondWrite = await core.writeLibraryMetadata(secondDeps, {
    dryRun: false,
    confirm: true,
  });
  assert.equal(secondWrite.failed, 0);

  const base = path.join(first.root, ".actors", "Keanu Reeves.jpg");
  const suffixed = path.join(first.root, ".actors", "Keanu Reeves (6602450).jpg");
  assert.ok(fs.readFileSync(base).equals(POSTER), "the first title's headshot stays put");
  assert.ok(fs.readFileSync(suffixed).equals(OTHER), "the namesake gets its own file");
  assert.ok(
    fs
      .readFileSync(path.join(secondDirectory, "Primetime (2026).nfo"), "utf8")
      .includes(`<thumb>${suffixed}</thumb>`),
  );

  const repeat = await core.writeLibraryMetadata(secondDeps, { dryRun: false, confirm: true });
  const actorItem = repeat.items.find((item) => item.kind === "actor");
  assert.equal(actorItem?.outcome, "skipped");
  assert.equal(actorItem?.code, "no-changes");
});

test("a non-regular entry at the shared headshot path is disambiguated without being read", async () => {
  core.writeSettings(
    [
      { key: "library.write_metadata", value: true },
      { key: "media.movie.metadata.cast_images", value: "local" },
    ],
    "test",
  );
  const fixture = movieFixture("movie-actor-nonregular");
  const basePath = path.join(fixture.root, ".actors", "Keanu Reeves.jpg");
  fs.mkdirSync(basePath, { recursive: true });

  const written = await core.writeLibraryMetadata(fixture.deps, { dryRun: false, confirm: true });
  assert.equal(written.failed, 0);
  assert.equal(written.refused, 0);
  const suffixed = path.join(fixture.root, ".actors", "Keanu Reeves (6384).jpg");
  const actorItem = written.items.find((item) => item.kind === "actor");
  assert.equal(actorItem?.outcome, "written");
  assert.equal(actorItem?.targetPath, suffixed);
  assert.ok(fs.statSync(basePath).isDirectory(), "the blocking entry stays untouched");
  assert.ok(fs.readFileSync(suffixed).equals(POSTER));
});

test("cast image planning caps the billing order and makes each name a safe file", () => {
  const metadata = {
    details: {
      cast: [
        { id: "1", name: "A/B: Third", character: null, order: 2, profilePath: "/third.jpg" },
        { id: "2", name: "Keanu Reeves", character: null, order: 0, profilePath: "/keanu.jpg" },
        { id: "3", name: "Keanu Reeves", character: null, order: 1, profilePath: "/keanu.jpg" },
        { id: "4", name: "Keanu Reeves", character: null, order: 1, profilePath: "/other.png" },
        { id: "5", name: "No Photo", character: null, order: 0, profilePath: null },
      ],
    },
  } as unknown as import("../src/index.js").SubjectMetadataRecord;
  const plans = core.planCastImages(metadata, 4);
  assert.deepEqual(
    plans.map((plan) => [plan.member.name, plan.fileName, plan.ref.path]),
    [
      ["Keanu Reeves", "Keanu Reeves.jpg", "/keanu.jpg"],
      ["Keanu Reeves", "Keanu Reeves.png", "/other.png"],
      ["A/B: Third", "A B Third.jpg", "/third.jpg"],
    ],
  );
  assert.deepEqual(core.planCastImages(metadata, 1).map((plan) => plan.fileName), [
    "Keanu Reeves.jpg",
  ]);
});
