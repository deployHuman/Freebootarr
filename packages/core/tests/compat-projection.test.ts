/**
 * The compat projections, tested where they live.
 *
 * The module has no side effects by design, so this file needs no state
 * directory and no database: every fixture is a record the rest of `core`
 * produces, and every assertion is about the *shape* that reaches a v3 client.
 *
 * Two kinds of test are here on purpose. The behavioural ones check that a
 * field we cannot fill is explicit (`null`, `false`, `[]`) rather than absent,
 * and that a projection does not mutate its input. The snapshot ones pin the
 * **key set** of the resources with the widest surface — a field that vanishes
 * is a wire-contract break even when its value never changed, and a value
 * snapshot would fail on every unrelated change instead.
 *
 * Imported by relative path, like every other test in this package.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  COMPAT_COMMANDS,
  COMPAT_COMMAND_SPECS,
  COMPAT_SUPPORTED_ROUTES,
  COMPAT_UNSUPPORTED_ROUTES,
  COMPAT_VERSION,
  HISTORY_EVENT_TYPES,
  compatCommandSpec,
  historyEventType,
  isCompatCommandName,
  mediaTypeForProfileId,
  qualityProfileIdFor,
} from "../src/compat/capabilities.js";
import {
  toCommand,
  toHealth,
  toHistory,
  toMovie,
  toQualityProfile,
  toQueue,
  toRelease,
  toSeries,
  toSystemStatus,
  type CompatCommandInput,
  type CompatSystemInput,
} from "../src/compat/projection.js";
import type { Decision } from "../src/decisions.js";
import type { DownloadState, GrabRecord } from "../src/downloads/types.js";
import type { Release } from "../src/indexers/types.js";
import type { LibraryEntry } from "../src/library/types.js";
import type { SearchCandidate } from "../src/search/types.js";

import { at } from "./support-at.js";

const TV_ROW: LibraryEntry = {
  id: 7,
  recordedAt: "2026-12-04T21:00:00.000Z",
  decidedAt: "2026-12-04T20:59:00.000Z",
  decisionId: 11,
  origin: "import",
  mediaType: "tv",
  subjectKind: "episode",
  subjectId: "show-s01e01",
  subjectName: "The Show",
  path: "/library/The Show/Season 01/The Show - S01E01.mkv",
  sizeBytes: 4096,
  placedHow: "link",
  quality: { raterId: "tv-ladder", raterVersion: 1, rank: 3, label: "WEB 1080p" },
  components: null,
  revision: null,
  updatedAt: null,
};

const MOVIE_ROW: LibraryEntry = {
  id: 9,
  recordedAt: "2026-12-04T21:02:00.000Z",
  decidedAt: "2026-12-04T21:01:00.000Z",
  decisionId: 13,
  origin: "import",
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "a-film-2024",
  subjectName: "A Film",
  path: "/library/A Film (2024)/A Film.mkv",
  sizeBytes: 8192,
  placedHow: "copy",
  quality: null,
  components: null,
  revision: null,
  updatedAt: null,
};

const SYSTEM: CompatSystemInput = {
  schema: 12,
  latestSchema: 12,
  pending: false,
  stateDir: "/var/lib/freebootarr",
  startupPath: "/app",
  startTime: "2026-12-04T20:00:00.000Z",
  platform: "linux",
  osName: "Linux x64",
  osVersion: "6.8.0",
  runtimeVersion: "v24.0.0",
  runtimeName: "node",
  sqliteVersion: "3.46.0",
  docker: false,
  debug: false,
  branch: null,
  instanceName: null,
  authentication: false,
};

function grab(state: DownloadState, endReason: string | null = null): GrabRecord {
  return {
    id: `grab-${state}`,
    releaseId: "release-1",
    intentId: "intent-1",
    clientId: "qbittorrent",
    clientItemId: "item-1",
    state,
    attempts: 1,
    lastSeenAt: 1_766_000_000_000,
    createdAt: 1_765_999_000_000,
    endReason,
    decisionId: null,
  };
}

const DECISION: Decision = {
  id: 41,
  at: "2026-12-04T21:05:00.000Z",
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "a-film-2024",
  subjectName: "A Film",
  action: "grab",
  outcome: "approved",
  gate: null,
  reasons: null,
  quality: null,
  components: { chart: 0.5 },
  score: 0.5,
  reason: null,
  runId: "run-1",
  release: null,
};

const RELEASE: Release = {
  id: "abc",
  title: "A Film 2024 1080p WEB-DL",
  sizeBytes: 4096,
  publishedAt: "2026-12-01T00:00:00.000Z",
  categories: [2000],
  indexerCategories: ["2040"],
  downloadUrl: "https://indexer.example/download?apikey=SECRET",
  infoUrl: "https://indexer.example/details/abc",
  guid: "abc",
  protocol: "torrent",
  seeders: 12,
  peers: 30,
  magnetUri: null,
  infoHash: "ABCDEF",
};

const CANDIDATE: SearchCandidate = {
  id: "site-a:abc",
  key: { tier: "info-hash", value: "abc" },
  release: RELEASE,
  origin: { indexerId: "site-a", release: RELEASE },
  sources: [
    {
      indexerId: "site-a",
      indexerName: "Site A",
      guid: "abc",
      seeders: 12,
      sizeBytes: 4096,
      publishedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  indexerCount: 1,
};

test("a library row projects to a series with every gap explicit", () => {
  const series = toSeries(TV_ROW);

  assert.equal(series.id, 7);
  assert.equal(series.title, "The Show");
  assert.equal(series.path, "/library/The Show/Season 01");
  assert.equal(series.qualityProfileId, 1);
  assert.equal(series.hasFile, true);
  assert.equal(series.sizeOnDisk, 4096);
  assert.equal(series.added, "2026-12-04T21:00:00.000Z");
  assert.equal(series.titleSlug, "the-show-7");

  // The gaps: no season number, no metadata id, no monitoring flag.
  assert.deepEqual(series.seasons, []);
  assert.deepEqual(series.images, []);
  assert.deepEqual(series.genres, []);
  assert.deepEqual(series.tags, []);
  assert.equal(series.year, null);
  assert.equal(series.tvdbId, null);
  assert.equal(series.imdbId, null);
  assert.equal(series.monitored, false);
  assert.equal(series.rootFolderPath, "");
  assert.deepEqual(series.statistics, {
    seasonCount: 0,
    episodeFileCount: 1,
    episodeCount: 1,
    totalEpisodeCount: 1,
    sizeOnDisk: 4096,
    percentOfEpisodes: 100,
  });
});

test("a library row projects to a movie, and the wrong media type is refused", () => {
  const movie = toMovie(MOVIE_ROW);

  assert.equal(movie.id, 9);
  assert.equal(movie.title, "A Film");
  assert.equal(movie.path, "/library/A Film (2024)");
  assert.equal(movie.qualityProfileId, 2);
  assert.equal(movie.hasFile, true);
  assert.equal(movie.isAvailable, true);
  assert.equal(movie.sizeOnDisk, 8192);
  assert.equal(movie.tmdbId, null);
  assert.deepEqual(movie.images, []);

  // A film in the series list would be a lie about the record, so the mapper
  // refuses rather than answering.
  assert.throws(() => toSeries(MOVIE_ROW), /needs a tv library entry/);
  assert.throws(() => toMovie(TV_ROW), /needs a movie library entry/);
});

test("an empty library projects to an empty list, not a placeholder", () => {
  assert.deepEqual([].map((row: LibraryEntry) => toSeries(row)), []);
  assert.deepEqual([].map((row: LibraryEntry) => toMovie(row)), []);
});

test("projections are pure: the input is untouched and repeats agree", () => {
  const before = JSON.stringify(TV_ROW);
  const first = toSeries(TV_ROW);
  const second = toSeries(TV_ROW);

  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(TV_ROW), before);
  assert.notEqual(first, second);
});

test("every grab state maps to one tracked download, with no invented counters", () => {
  const expected: Record<DownloadState, { state: string; status: string }> = {
    sent: { state: "downloading", status: "ok" },
    queued: { state: "downloading", status: "ok" },
    downloading: { state: "downloading", status: "ok" },
    stalled: { state: "downloading", status: "warning" },
    paused: { state: "downloading", status: "warning" },
    finished: { state: "downloaded", status: "ok" },
    failed: { state: "failed", status: "error" },
    vanished: { state: "failed", status: "error" },
    cleaned: { state: "imported", status: "ok" },
  };

  for (const [state, want] of Object.entries(expected) as [DownloadState, typeof expected.downloading][]) {
    const record = toQueue(grab(state, state === "failed" ? "the client refused the torrent" : null));
    assert.equal(record.trackedDownloadState, want.state, `state ${state}`);
    assert.equal(record.trackedDownloadStatus, want.status, `status ${state}`);
    assert.equal(record.size, null);
    assert.equal(record.sizeleft, null);
    assert.equal(record.timeleft, null);
    assert.equal(record.protocol, null);
    assert.equal(record.title, null);
  }

  // Only an error state carries the manager's own words, and only when it has them.
  assert.equal(toQueue(grab("failed", "no space")).errorMessage, "no space");
  assert.equal(toQueue(grab("failed")).errorMessage, null);
  assert.equal(toQueue(grab("finished", "done")).errorMessage, null);
});

test("a grab projects its client id but never a title it does not hold", () => {
  const record = toQueue(grab("downloading"));
  assert.equal(record.id, "grab-downloading");
  assert.equal(record.downloadClient, "qbittorrent");
  assert.equal(record.downloadId, "item-1");
  assert.equal(record.seriesId, null);
  assert.equal(record.movieId, null);
  assert.equal(record.outputPath, null);
  assert.deepEqual(record.statusMessages, []);
});

test("a decision becomes one history event, unknown unless it is a real v3 event", () => {
  assert.equal(toHistory(DECISION).eventType, HISTORY_EVENT_TYPES.grabbed);
  assert.equal(toHistory({ ...DECISION, action: "import" }).eventType, HISTORY_EVENT_TYPES.imported);
  assert.equal(
    toHistory({ ...DECISION, outcome: "rejected", gate: "cutoff_met" }).eventType,
    HISTORY_EVENT_TYPES.failed,
  );
  assert.equal(toHistory({ ...DECISION, outcome: "deferred" }).eventType, 0);
  assert.equal(toHistory({ ...DECISION, action: "monitor" }).eventType, 0);

  const record = toHistory(DECISION);
  assert.equal(record.id, 41);
  assert.equal(record.date, "2026-12-04T21:05:00.000Z");
  assert.equal(record.sourceTitle, "A Film");
  assert.equal(record.seriesId, null);
  assert.equal(record.episodeId, null);
  assert.equal(record.movieId, null);
  assert.equal(record.downloadId, null);
  assert.deepEqual(record.data, {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "a-film-2024",
    action: "grab",
    outcome: "approved",
    gate: null,
    reason: null,
    score: 0.5,
  });
});

test("system status names us and the API generation, not a Sonarr build", () => {
  const status = toSystemStatus(SYSTEM);
  assert.equal(status.appName, "Freebootarr");
  assert.equal(status.version, COMPAT_VERSION);
  assert.equal(status.authentication, "none");
  assert.equal(status.migrationVersion, 12);
  assert.equal(status.isLinux, true);
  assert.equal(status.isWindows, false);
  assert.equal(status.buildTime, null);

  const secured = toSystemStatus({ ...SYSTEM, authentication: true });
  assert.equal(secured.authentication, "external");
});

test("health maps a pending schema to one warning and nothing else", () => {
  assert.deepEqual(toHealth(SYSTEM), []);

  const items = toHealth({ ...SYSTEM, schema: 11, pending: true });
  assert.equal(items.length, 1);
  const item = at(items, 0);
  assert.equal(item.type, "warning");
  assert.equal(item.source, "database");
  assert.match(item.message ?? "", /v11.*v12/);
});

test("a quality profile id is fixed by media type, and survives a round trip", () => {
  assert.deepEqual(
    [qualityProfileIdFor("tv"), qualityProfileIdFor("movie"), qualityProfileIdFor("music")],
    [1, 2, 3],
  );
  assert.equal(mediaTypeForProfileId(1), "tv");
  assert.equal(mediaTypeForProfileId(2), "movie");
  assert.equal(mediaTypeForProfileId(9), null);

  const named = toQualityProfile("tv", { id: "tv-ladder", version: 2 });
  assert.equal(named.id, 1);
  assert.equal(named.name, "tv: tv-ladder v2");
  assert.equal(named.cutoff, 1);
  assert.deepEqual(named.items, []);
  assert.deepEqual(named.language, { id: -1, name: "Unknown" });

  assert.equal(toQualityProfile("movie", null).name, "movie (no active rater)");
});

test("a release carries no download link, because one would carry the indexer key", () => {
  const release = toRelease(CANDIDATE, { movieId: 9 });
  assert.equal(release.guid, "abc");
  assert.equal(release.title, "A Film 2024 1080p WEB-DL");
  assert.equal(release.indexer, "Site A");
  assert.equal(release.size, 4096);
  assert.equal(release.seeders, 12);
  assert.equal(release.leechers, 30);
  assert.equal(release.mappedMovieId, 9);
  assert.equal(release.mappedSeriesId, null);
  assert.equal(release.downloadUrl, null);
  assert.equal(release.infoUrl, null);
  assert.equal(release.rejected, false);
});

test("a command is terminal when it is returned, and its duration is a clock read", () => {
  const input: CompatCommandInput = {
    id: 3,
    name: "RssSync",
    body: { name: "RssSync" },
    status: "completed",
    message: "RssSync: 0 considered",
    exception: null,
    trigger: "manual",
    clientUserAgent: "Seerr/1.0",
    queuedAt: "2026-12-04T21:00:00.000Z",
    startedAt: "2026-12-04T21:00:00.000Z",
    endedAt: "2026-12-04T21:00:05.000Z",
  };
  const record = toCommand(input);

  assert.equal(record.status, "completed");
  assert.equal(record.commandName, "RssSync");
  assert.equal(record.duration, "00:00:05");
  assert.equal(record.stateChangeTime, "2026-12-04T21:00:05.000Z");
  assert.equal(record.sendUpdatesToClient, false);
  assert.equal(record.clientUserAgent, "Seerr/1.0");

  // A command that never started has no duration; zero would read as instant.
  assert.equal(toCommand({ ...input, startedAt: null, endedAt: null }).duration, null);
});

/**
 * Key-set snapshots.
 *
 * Keys, not values: a value change is a normal edit, a missing key is a client
 * crash. The order is the literal order in `projection.ts`, so this doubles as
 * a readable record of what a client sees.
 */
test("SystemStatus keeps its key set", () => {
  assert.deepEqual(Object.keys(toSystemStatus(SYSTEM)), [
    "appName",
    "instanceName",
    "version",
    "buildTime",
    "isDebug",
    "isProduction",
    "isAdmin",
    "isUserInteractive",
    "startupPath",
    "appData",
    "osName",
    "osVersion",
    "isNetCore",
    "isLinux",
    "isOsx",
    "isWindows",
    "isDocker",
    "mode",
    "branch",
    "authentication",
    "sqliteVersion",
    "migrationVersion",
    "urlBase",
    "runtimeVersion",
    "runtimeName",
    "startTime",
    "packageUpdateMechanism",
    "databaseVersion",
    "databaseType",
  ]);
});

test("QualityProfileResource keeps its key set", () => {
  assert.deepEqual(Object.keys(toQualityProfile("tv", null)), [
    "id",
    "name",
    "upgradeAllowed",
    "cutoff",
    "items",
    "minFormatScore",
    "cutoffFormatScore",
    "minUpgradeFormatScore",
    "language",
    "formatItems",
  ]);
});

test("QueueResource keeps its key set", () => {
  assert.deepEqual(Object.keys(toQueue(grab("downloading"))), [
    "id",
    "seriesId",
    "episodeId",
    "seasonNumber",
    "movieId",
    "title",
    "status",
    "trackedDownloadStatus",
    "trackedDownloadState",
    "statusMessages",
    "size",
    "sizeleft",
    "timeleft",
    "estimatedCompletionTime",
    "downloadId",
    "protocol",
    "downloadClient",
    "indexer",
    "outputPath",
    "errorMessage",
  ]);
});

test("the capability matrix is closed: every command has a spec and a reason", () => {
  assert.deepEqual(
    COMPAT_COMMAND_SPECS.map((spec) => spec.name).sort(),
    [...COMPAT_COMMANDS].sort(),
  );
  for (const name of COMPAT_COMMANDS) {
    assert.equal(isCompatCommandName(name), true);
    assert.equal(compatCommandSpec(name).name, name);
  }
  assert.equal(isCompatCommandName("RefreshMovie"), false);

  for (const route of COMPAT_SUPPORTED_ROUTES) {
    assert.match(route.path, /^\/api\/v3\//u);
    assert.ok(route.summary.length > 0);
  }

  // The unsupported list is the half a client hits; an empty one would mean the
  // surface is complete, which it is not.
  assert.ok(COMPAT_UNSUPPORTED_ROUTES.length >= 5);
  for (const entry of COMPAT_UNSUPPORTED_ROUTES) {
    assert.ok(entry.route.length > 0);
    assert.ok(entry.reason.length > 20);
  }

  // A supported route may not also be listed as unsupported.
  const supported = new Set(COMPAT_SUPPORTED_ROUTES.map((route) => `${route.method} ${route.path}`));
  for (const entry of COMPAT_UNSUPPORTED_ROUTES) {
    assert.equal(supported.has(entry.route), false, entry.route);
  }
});

test("history event types are the v3 numbers, and every combination is defined", () => {
  assert.deepEqual(HISTORY_EVENT_TYPES, { unknown: 0, grabbed: 1, imported: 3, failed: 4 });
  assert.equal(historyEventType("grab", "approved"), 1);
  assert.equal(historyEventType("import", "approved"), 3);
  assert.equal(historyEventType("request", "approved"), 0);
  assert.equal(historyEventType("grab", "deferred"), 0);
  assert.equal(historyEventType("import", "rejected"), 4);
});
