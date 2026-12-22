import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  screenDetailsFromTitle,
  type ScreenMetadataService,
  type ScreenTitle,
} from "../src/metadata/screen.js";
import { ProviderError } from "../src/metadata/types.js";
import {
  refreshMetadata,
  researchMetadataCandidates,
  type MetadataRefreshDeps,
  type MetadataRefreshProgress,
  type MetadataRefreshSubject,
} from "../src/library/metadata-refresh.js";
import type { MetadataCandidateInput, SubjectMetadataRecord } from "../src/library/catalog.js";
import type {
  LocalMetadataResult,
  LocalMusicMetadata,
  LocalScreenMetadata,
} from "../src/library/local-metadata.js";

const at = "2026-12-11T12:00:00.000Z";

function subject(overrides: Partial<MetadataRefreshSubject> = {}): MetadataRefreshSubject {
  return {
    catalogKey: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    name: "The Matrix",
    files: ["/movies/The Matrix/The Matrix.mkv"],
    lastAddedAt: at,
    ...overrides,
  };
}

function emptyLocal(): LocalMetadataResult<LocalScreenMetadata> {
  return {
    metadata: {
      kind: "movie",
      title: null,
      originalTitle: null,
      year: null,
      overview: null,
      runtimeMinutes: null,
      genres: [],
      providerIds: {},
      season: null,
      episode: null,
      seriesTitle: null,
      aired: null,
      nfoPath: null,
      artwork: [],
      sources: [],
    },
    warnings: [],
  };
}

function localMovie(): LocalMetadataResult<LocalScreenMetadata> {
  return {
    metadata: {
      kind: "movie",
      title: "The Matrix",
      originalTitle: null,
      year: 1999,
      overview: "A hacker learns the truth.",
      runtimeMinutes: 136,
      genres: ["Action"],
      providerIds: { tmdb: "603" },
      season: null,
      episode: null,
      seriesTitle: null,
      aired: null,
      nfoPath: "/movies/The Matrix/movie.nfo",
      artwork: [
        { kind: "poster", path: "/movies/The Matrix/poster.jpg", source: "sidecar" },
      ],
      sources: ["nfo", "sidecar"],
    },
    warnings: [],
  };
}

function emptyMusic(): LocalMetadataResult<LocalMusicMetadata> {
  return {
    metadata: { album: null, albumArtist: null, year: null, artwork: [], sources: [] },
    warnings: [],
  };
}

function details(): ScreenTitle {
  return {
    provider: "tmdb",
    id: "603",
    kind: "movie",
    title: "The Matrix",
    originalTitle: "The Matrix",
    year: 1999,
    releaseDate: "1999-03-31",
    endDate: null,
    overview: "Online overview",
    tagline: "Welcome to the Real World.",
    runtimeMinutes: 136,
    status: "Released",
    homepage: null,
    certification: "R",
    rating: { value: 8.2, votes: 25000 },
    genres: ["Action"],
    countries: ["United States of America"],
    studios: ["Warner Bros."],
    keywords: ["cyberpunk"],
    directors: ["Lana Wachowski", "Lilly Wachowski"],
    writers: ["Lana Wachowski"],
    creators: [],
    cast: [{ id: "6384", name: "Keanu Reeves", character: "Neo", order: 0, profilePath: "/keanu.jpg" }],
    collection: null,
    seasons: [],
    externalIds: { imdb: "tt0133093", tvdb: null },
    artwork: [
      {
        provider: "tmdb",
        path: "/poster.jpg",
        kind: "poster",
        width: null,
        height: null,
        language: null,
      },
      {
        provider: "tmdb",
        path: "/logo.png",
        kind: "logo",
        width: null,
        height: null,
        language: "en",
      },
    ],
    raw: {},
  };
}

function deps(input: {
  subject: MetadataRefreshSubject;
  local: LocalMetadataResult<LocalScreenMetadata>;
  screen: Partial<ScreenMetadataService> | null;
  wrote: SubjectMetadataRecord[];
  candidates: MetadataCandidateInput[];
  coverArt?: { hasFront(releaseId: string): Promise<boolean> } | null;
  fanart?: MetadataRefreshDeps["fanart"];
  existing?: (catalogKey: string) => SubjectMetadataRecord | null;
}): MetadataRefreshDeps {
  return {
    subjects: () => [input.subject],
    existing: input.existing ?? (() => null),
    write: (record) => input.wrote.push(record),
    addCandidates: (candidates) => {
      input.candidates.push(...candidates);
      return candidates.length;
    },
    screen: input.screen as ScreenMetadataService | null,
    coverArt: input.coverArt ?? null,
    ...(input.fanart === undefined ? {} : { fanart: input.fanart }),
    now: () => at,
    local: {
      movie: async () => input.local,
      episode: async () => emptyLocal(),
      series: async () => emptyLocal(),
      music: async () => emptyMusic(),
    },
  };
}

function id3WithJpeg(): Buffer {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0xff, 0xd9]);
  const body = Buffer.concat([
    Buffer.from([0]),
    Buffer.from("image/jpeg\0", "latin1"),
    Buffer.from([3]),
    Buffer.from("cover\0", "latin1"),
    image,
  ]);
  const frame = Buffer.alloc(10);
  frame.write("APIC", 0, "latin1");
  frame.writeUInt32BE(body.length, 4);
  const tagSize = frame.length + body.length;
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  header[6] = (tagSize >> 21) & 0x7f;
  header[7] = (tagSize >> 14) & 0x7f;
  header[8] = (tagSize >> 7) & 0x7f;
  header[9] = tagSize & 0x7f;
  return Buffer.concat([header, frame, body]);
}

test("a cancelled sweep reports the subjects it visited, not the batch it was given", async () => {
  // The caller pages by `scanned`. Reporting the whole batch for a sweep that
  // stopped after one subject would advance the cursor past titles nobody read.
  const abort = new AbortController();
  const visited: string[] = [];
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  const subjects = ["101", "102", "103"].map((id) =>
    subject({ catalogKey: `movie:movie:tmdb:${id}`, subjectId: `tmdb:${id}`, name: `Film ${id}` }),
  );
  const base = deps({
    subject: subjects[0] as MetadataRefreshSubject,
    local: emptyLocal(),
    screen: null,
    wrote,
    candidates,
  });

  const report = await refreshMetadata(
    {
      ...base,
      subjects: () => subjects,
      existing: (catalogKey) => {
        visited.push(catalogKey);
        if (visited.length === 1) abort.abort();
        return null;
      },
      now: () => at,
    },
    { dryRun: false, limit: 3, matchFloor: 0.7, signal: abort.signal },
  );

  assert.equal(visited.length, 1, "the abort is checked before the next subject");
  assert.equal(report.scanned, 1, "and the report says one subject was read");
  assert.equal(report.items.length, 1);
});

test("a refresh reports lookup starts and outcomes as each subject is walked", async () => {
  const subjects = [
    subject({
      catalogKey: "movie:movie:tmdb:101",
      subjectId: "tmdb:101",
      name: "First",
    }),
    subject({
      catalogKey: "movie:movie:tmdb:102",
      subjectId: "tmdb:102",
      name: "Second",
    }),
  ];
  const existingRecord: SubjectMetadataRecord = {
    catalogKey: "movie:movie:tmdb:102",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:102",
    name: "Second",
    sortName: null,
    year: 1999,
    overview: "Local overview",
    provider: "tmdb",
    providerId: "102",
    poster: null,
    backdrop: null,
    details: screenDetailsFromTitle(details()),
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "local",
    fetchedAt: null,
    updatedAt: at,
  };
  const events: MetadataRefreshProgress[] = [];
  const base = deps({
    subject: subjects[0] as MetadataRefreshSubject,
    local: emptyLocal(),
    screen: null,
    wrote: [],
    candidates: [],
    existing: (catalogKey) =>
      catalogKey === existingRecord.catalogKey ? existingRecord : null,
  });
  await refreshMetadata(
    {
      ...base,
      subjects: () => subjects,
      local: {
        movie: async () => emptyLocal(),
        episode: async () => emptyLocal(),
        series: async () => emptyLocal(),
        music: async () => emptyMusic(),
      },
    },
    {
      dryRun: true,
      limit: 2,
      matchFloor: 0.6,
      onProgress: (event) => events.push(event),
    },
  );

  assert.deepEqual(
    events.map((event) => ({
      phase: event.phase,
      processed: event.processed,
      total: event.total,
      name: event.subject.name,
      mediaType: event.subject.mediaType,
      source: event.source ?? null,
    })),
    [
      { phase: "start", processed: 0, total: 2, name: "First", mediaType: "movie", source: null },
      { phase: "done", processed: 1, total: 2, name: "First", mediaType: "movie", source: "missing" },
      { phase: "done", processed: 2, total: 2, name: "Second", mediaType: "movie", source: "skipped" },
    ],
  );
  assert.equal(events[2]?.state, "local");
});

test("an embedded cover becomes the music poster without an online lookup", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-embedded-"));
  const file = path.join(dir, "01 - One.mp3");
  fs.writeFileSync(file, id3WithJpeg());
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  const music = subject({
    catalogKey: "music:release:11111111-1111-1111-1111-111111111111",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "11111111-1111-1111-1111-111111111111",
    name: "Album",
    files: [file],
  });
  const report = await refreshMetadata(
    deps({
      subject: music,
      local: emptyLocal(),
      screen: null,
      wrote,
      candidates,
    }),
    { dryRun: false, limit: 1, matchFloor: 0.6 },
  );
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(report.written, 1);
  assert.equal(wrote[0]?.poster?.kind, "embedded");
  assert.equal(wrote[0]?.poster?.path, file);
  assert.equal(wrote[0]?.poster?.source, "embedded");
  assert.equal(wrote[0]?.poster?.mime, "image/jpeg");
});

test("a music release with no local art asks Cover Art Archive by release id", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-caa-"));
  const file = path.join(dir, "01 - One.flac");
  fs.writeFileSync(file, "fLaC");
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  const releaseId = "22222222-2222-2222-2222-222222222222";
  const report = await refreshMetadata(
    deps({
      subject: subject({
        catalogKey: `music:release:${releaseId}`,
        mediaType: "music",
        subjectKind: "release",
        subjectId: releaseId,
        name: "Album",
        files: [file],
      }),
      local: emptyLocal(),
      screen: null,
      wrote,
      candidates,
      coverArt: { hasFront: async (id) => id === releaseId },
    }),
    { dryRun: false, limit: 1, matchFloor: 0.6 },
  );
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(report.written, 1);
  assert.equal(wrote[0]?.poster?.kind, "provider");
  assert.equal(wrote[0]?.poster?.provider, "cover-art-archive");
  assert.equal(wrote[0]?.poster?.id, releaseId);
  assert.equal(wrote[0]?.poster?.source, "cover-art-archive");
});

test("a local NFO and sidecar poster are enough; online is not called", async () => {
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  let searched = 0;
  const report = await refreshMetadata(
    deps({
      subject: subject(),
      local: localMovie(),
      screen: {
        search: async () => {
          searched += 1;
          return [];
        },
      },
      wrote,
      candidates,
    }),
    { dryRun: false, limit: 10, matchFloor: 0.6 },
  );

  assert.equal(searched, 0);
  assert.equal(report.local, 1);
  assert.equal(report.written, 1);
  assert.equal(wrote.length, 1);
  assert.equal(wrote[0]?.name, "The Matrix");
  assert.equal(wrote[0]?.year, 1999);
  assert.equal(wrote[0]?.provider, "tmdb");
  assert.equal(wrote[0]?.providerId, "603");
  assert.equal(wrote[0]?.poster?.kind, "local");
  assert.equal(wrote[0]?.state, "local");
  assert.equal(candidates.length, 0);
});

test("one confident online match is accepted and its details are merged", async () => {
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  let lookedUp = 0;
  const report = await refreshMetadata(
    deps({
      subject: subject({ subjectId: "folder:the-matrix", files: ["/movies/The Matrix.mkv"] }),
      local: emptyLocal(),
      screen: {
        search: async () => [
          {
            provider: "tmdb",
            id: "603",
            kind: "movie",
            title: "The Matrix",
            originalTitle: null,
            year: 1999,
            overview: null,
            poster: null,
            score: 1,
          },
        ],
        movie: async () => {
          lookedUp += 1;
          return details();
        },
      },
      wrote,
      candidates,
    }),
    { dryRun: false, limit: 10, matchFloor: 0.6 },
  );

  assert.equal(lookedUp, 1);
  assert.equal(report.online, 1);
  assert.equal(wrote[0]?.state, "online");
  assert.equal(wrote[0]?.overview, "Online overview");
  assert.equal(wrote[0]?.poster?.kind, "provider");
  assert.equal(candidates.length, 0);
});

test("several credible matches are written as pending candidates, not accepted", async () => {
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  const report = await refreshMetadata(
    deps({
      subject: subject({ subjectId: "folder:the-matrix", files: ["/movies/The Matrix.mkv"] }),
      local: emptyLocal(),
      screen: {
        search: async () => [
          {
            provider: "tmdb",
            id: "603",
            kind: "movie",
            title: "The Matrix",
            originalTitle: "Matrix Original",
            year: 1999,
            overview: "A hacker learns the truth.",
            poster: {
              provider: "tmdb",
              path: "/matrix-poster.jpg",
              kind: "poster",
              width: null,
              height: null,
              language: null,
            },
            score: 0.75,
          },
          {
            provider: "tmdb",
            id: "604",
            kind: "movie",
            title: "The Matrix Reloaded",
            originalTitle: null,
            year: 2003,
            overview: null,
            poster: null,
            score: 0.6,
          },
        ],
      },
      wrote,
      candidates,
    }),
    { dryRun: false, limit: 10, matchFloor: 0.6 },
  );

  assert.equal(report.review, 1);
  assert.equal(wrote[0]?.state, "review");
  assert.equal(candidates.length, 2);
  assert.deepEqual(
    candidates.map((candidate) => candidate.providerId),
    ["603", "604"],
  );
  assert.equal(candidates[0]?.source, "online");
  assert.equal(candidates[0]?.originalTitle, "Matrix Original");
  assert.equal(candidates[0]?.overview, "A hacker learns the truth.");
  assert.equal(candidates[0]?.posterPath, "/matrix-poster.jpg");
});

test("a dry run reads but writes neither metadata nor candidates", async () => {
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  const report = await refreshMetadata(
    deps({
      subject: subject({ subjectId: "folder:the-matrix", files: ["/movies/The Matrix.mkv"] }),
      local: emptyLocal(),
      screen: {
        search: async () => [
          {
            provider: "tmdb",
            id: "603",
            kind: "movie",
            title: "The Matrix",
            originalTitle: null,
            year: 1999,
            overview: null,
            poster: null,
            score: 0.75,
          },
          {
            provider: "tmdb",
            id: "604",
            kind: "movie",
            title: "The Matrix Reloaded",
            originalTitle: null,
            year: 2003,
            overview: null,
            poster: null,
            score: 0.7,
          },
        ],
      },
      wrote,
      candidates,
    }),
    { dryRun: true, limit: 10, matchFloor: 0.6 },
  );

  assert.equal(report.review, 1);
  assert.equal(wrote.length, 0);
  assert.equal(candidates.length, 0);
});

test("re-search stores fresh pending candidates and a dry run writes nothing", async () => {
  const candidates: MetadataCandidateInput[] = [];
  const screen = {
    search: async () => [
      {
        provider: "tmdb",
        id: "603",
        kind: "movie",
        title: "The Matrix",
        originalTitle: "Matrix Original",
        year: 1999,
        overview: "A hacker learns the truth.",
        poster: {
          provider: "tmdb",
          path: "/matrix-poster.jpg",
          kind: "poster",
          width: null,
          height: null,
          language: null,
        },
        score: 0.9,
      },
    ],
  } as unknown as ScreenMetadataService;
  const researchDeps = {
    screen,
    addCandidates: (inputs: readonly MetadataCandidateInput[]) => {
      candidates.push(...inputs);
      return inputs.length;
    },
    now: () => at,
  };
  const dry = await researchMetadataCandidates(researchDeps, {
    catalogKey: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectName: "The Matrix",
    query: "Matrix",
    year: 1999,
    limit: 3,
    dryRun: true,
  });
  assert.equal(dry.candidates.length, 1);
  assert.equal(dry.written, 0);
  assert.equal(candidates.length, 0);
  assert.equal(dry.candidates[0]?.evidence.research, true);

  const applied = await researchMetadataCandidates(researchDeps, {
    catalogKey: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectName: "The Matrix",
    query: "Matrix",
    year: 1999,
    limit: 3,
    dryRun: false,
  });
  assert.equal(applied.provider, "tmdb");
  assert.equal(applied.written, 1);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.providerId, "603");
  assert.equal(candidates[0]?.originalTitle, "Matrix Original");
  assert.equal(candidates[0]?.overview, "A hacker learns the truth.");
  assert.equal(candidates[0]?.posterPath, "/matrix-poster.jpg");

  const music = await researchMetadataCandidates(researchDeps, {
    catalogKey: "music:release:abc",
    mediaType: "music",
    subjectName: "Album",
    query: "Album",
    year: null,
    limit: 3,
    dryRun: false,
  });
  assert.equal(music.provider, null);
  assert.equal(music.warnings.length, 1);
});

test("rich online details and Fanart.tv artwork are stored on the metadata record", async () => {
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  await refreshMetadata(
    deps({
      subject: subject({ subjectId: "folder:the-matrix", files: ["/movies/The Matrix.mkv"] }),
      local: emptyLocal(),
      screen: {
        search: async () => [
          {
            provider: "tmdb",
            id: "603",
            kind: "movie",
            title: "The Matrix",
            originalTitle: null,
            year: 1999,
            overview: null,
            poster: null,
            score: 1,
          },
        ],
        movie: async () => details(),
      },
      fanart: {
        movie: async () => [
          {
            kind: "banner",
            url: "https://assets.fanart.tv/fanart/movies/603/moviebanner/matrix.jpg",
            language: "en",
            likes: 4,
          },
        ],
        series: async () => [],
      } as never,
      wrote,
      candidates,
    }),
    { dryRun: false, limit: 1, matchFloor: 0.6 },
  );
  const record = wrote[0];
  assert.ok(record?.details !== null && record?.details !== undefined);
  assert.equal(record.details.cast[0]?.name, "Keanu Reeves");
  assert.deepEqual(record.details.directors, ["Lana Wachowski", "Lilly Wachowski"]);
  assert.equal(record.details.imdbId, "tt0133093");
  assert.equal(record.artwork.some((entry) => entry.kind === "logo"), true);
  assert.equal(
    record.artwork.some(
      (entry) => entry.kind === "banner" && entry.ref.provider === "fanarttv",
    ),
    true,
  );
});

test("a rejected TMDB key stops the sweep after the first failed lookup", async () => {
  const subjects = [
    subject({ catalogKey: "movie:movie:tmdb:101", subjectId: "tmdb:101", name: "First" }),
    subject({ catalogKey: "movie:movie:tmdb:102", subjectId: "tmdb:102", name: "Second" }),
  ];
  let calls = 0;
  const screen = {
    movie: async () => {
      calls += 1;
      throw new ProviderError("auth", "TMDB refused the request for movie/101", { status: 401 });
    },
  } as unknown as ScreenMetadataService;
  const base = deps({
    subject: subjects[0] as MetadataRefreshSubject,
    local: emptyLocal(),
    screen,
    wrote: [],
    candidates: [],
  });
  await assert.rejects(
    () =>
      refreshMetadata(
        { ...base, subjects: () => subjects },
        { dryRun: true, limit: 2, matchFloor: 0.6 },
      ),
    (error: unknown) =>
      ProviderError.is(error) &&
      error.kind === "auth" &&
      /Metadata refresh stopped/.test(error.message) &&
      /Settings → Connections → Metadata/.test(error.message),
  );
  assert.equal(calls, 1, "the second title is never asked of the rejected provider");
});

test("the Plex TV refresh fetches season episodes for placed seasons and skips them once cached", async () => {
  const wrote: SubjectMetadataRecord[] = [];
  const candidates: MetadataCandidateInput[] = [];
  const seasonCalls: [string, number][] = [];
  const series = (): ScreenTitle => ({
    ...details(),
    id: "456",
    kind: "series",
    title: "Signal Show",
    originalTitle: "Signal Show",
    releaseDate: "2024-01-01",
    seasons: [
      {
        seriesId: "456",
        seasonNumber: 1,
        name: "Season 1",
        overview: "First season.",
        airDate: "2024-01-01",
        episodeCount: 2,
        poster: null,
      },
    ],
    externalIds: { imdb: null, tvdb: null },
  });
  const tvSubject = subject({
    catalogKey: "tv:series:tmdb:456",
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:456",
    name: "Signal Show",
    files: [
      "/tv/Signal Show/Season 01/Signal Show - S01E01.mkv",
      "/tv/Signal Show/Season 01/Signal Show - S01E02.mkv",
    ],
  });
  const base = deps({
    subject: tvSubject,
    local: emptyLocal(),
    screen: {
      series: async () => series(),
      season: async (seriesId, seasonNumber) => {
        seasonCalls.push([seriesId, seasonNumber]);
        return {
          seriesId,
          seasonNumber,
          name: "Season 1",
          overview: "First season.",
          airDate: "2024-01-01",
          episodeCount: 2,
          poster: null,
          episodes: [
            {
              seriesId,
              seasonNumber,
              episodeNumber: 1,
              id: "63056",
              title: "Pilot",
              overview: "First episode.",
              airDate: "2024-01-01",
              runtimeMinutes: 45,
              still: null,
            },
            {
              seriesId,
              seasonNumber,
              episodeNumber: 2,
              title: "Second",
              overview: "Second episode.",
              airDate: "2024-01-08",
              runtimeMinutes: 45,
              still: null,
            },
          ],
        };
      },
    },
    wrote,
    candidates,
  });

  const report = await refreshMetadata(base, {
    dryRun: false,
    limit: 1,
    matchFloor: 0.6,
    includeEpisodes: true,
  });
  assert.equal(report.written, 1);
  assert.deepEqual(seasonCalls, [["456", 1]]);
  const season = wrote[0]?.details?.seasons[0];
  assert.equal(season?.episodes?.length, 2);
  assert.equal(season?.episodes?.[0]?.title, "Pilot");
  assert.equal(season?.episodes?.[0]?.id, "63056");

  const second = await refreshMetadata(
    {
      ...base,
      existing: () => wrote[0] ?? null,
    },
    { dryRun: false, limit: 1, matchFloor: 0.6, includeEpisodes: true },
  );
  assert.equal(second.skipped, 1);
  assert.equal(second.written, 0);
  assert.deepEqual(seasonCalls, [["456", 1]]);
});

test("a rejected Fanart.tv key stops the sweep instead of warning on every title", async () => {
  const subjects = [
    subject({ catalogKey: "movie:movie:tmdb:101", subjectId: "tmdb:101", name: "First" }),
    subject({ catalogKey: "movie:movie:tmdb:102", subjectId: "tmdb:102", name: "Second" }),
  ];
  let fanartCalls = 0;
  const screen = {
    movie: async () => details(),
  } as unknown as ScreenMetadataService;
  const fanart = {
    movie: async () => {
      fanartCalls += 1;
      throw new ProviderError("auth", "Fanart.tv rejected the configured API key", { status: 401 });
    },
    series: async () => [],
  } as never;
  const base = deps({
    subject: subjects[0] as MetadataRefreshSubject,
    local: emptyLocal(),
    screen,
    wrote: [],
    candidates: [],
    fanart,
  });
  await assert.rejects(
    () =>
      refreshMetadata(
        { ...base, subjects: () => subjects },
        { dryRun: true, limit: 2, matchFloor: 0.6 },
      ),
    (error: unknown) =>
      ProviderError.is(error) &&
      error.kind === "auth" &&
      /Fanart\.tv rejected/.test(error.message) &&
      /Metadata refresh stopped/.test(error.message),
  );
  assert.equal(fanartCalls, 1, "the second title is never asked of the rejected Fanart.tv key");
});

test("a local record without rich details is refreshed once, then skipped", async () => {
  const existingRecord: SubjectMetadataRecord = {
    catalogKey: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    name: "The Matrix",
    sortName: null,
    year: 1999,
    overview: "Local overview",
    provider: "tmdb",
    providerId: "603",
    poster: null,
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "local",
    fetchedAt: null,
    updatedAt: at,
  };
  const wrote: SubjectMetadataRecord[] = [];
  let lookups = 0;
  const screen = {
    search: async () => [],
    movie: async () => {
      lookups += 1;
      return details();
    },
  } as unknown as ScreenMetadataService;
  const base = deps({
    subject: subject(),
    local: localMovie(),
    screen,
    wrote,
    candidates: [],
    existing: () => existingRecord,
  });
  const first = await refreshMetadata(base, { dryRun: false, limit: 1, matchFloor: 0.6 });
  assert.equal(first.written, 1);
  assert.equal(lookups, 1);
  assert.equal(wrote[0]?.details?.cast[0]?.name, "Keanu Reeves");
  const refreshed = wrote[0];

  const second = await refreshMetadata(
    { ...base, existing: () => refreshed },
    { dryRun: false, limit: 1, matchFloor: 0.6 },
  );
  assert.equal(second.skipped, 1);
  assert.equal(lookups, 1);
});

test("the local reader is handed the movie file, not a screenshot recorded after it", async () => {
  const seen: string[] = [];
  const input = deps({
    subject: subject({
      files: [
        "/movies/Matrix.1999.RELEASE/Screens/mpv-shot0007.jpg",
        "/movies/The Matrix (1999)/AOC.nfo",
        "/movies/The Matrix (1999)/The Matrix (1999).mkv",
      ],
    }),
    local: localMovie(),
    screen: null,
    wrote: [],
    candidates: [],
  });
  const local = input.local;
  const readMovie =
    local === undefined
      ? async (_file: string) => {
          throw new Error("the deps under test must supply a movie reader");
        }
      : (file: string) => local.movie(file);
  const report = await refreshMetadata(
    {
      ...input,
      local: {
        ...input.local,
        movie: async (file: string) => {
          seen.push(file);
          return readMovie(file);
        },
      } as NonNullable<MetadataRefreshDeps["local"]>,
    },
    { dryRun: true, limit: 10, matchFloor: 0.7 },
  );
  assert.equal(report.scanned, 1);
  assert.deepEqual(seen, ["/movies/The Matrix (1999)/The Matrix (1999).mkv"]);
});
