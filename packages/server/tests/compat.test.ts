/**
 * The compat router, mounted the way the parent mounts it.
 *
 * `app.ts` belongs to another workstream, so this test builds the same router
 * around `handleCompat` that the app will: the same URL parsing, the same error
 * envelope, the same 404 fall-through. The sources are the real ports
 * (`MemoryGrabStore`, the policy registry, a fake indexer) rather than fakes of
 * the whole dependency object, so the shapes the route reads are the shapes the
 * composition supplies.
 *
 * Authentication is exercised twice: through the real `createAuth` guard with a
 * fake authority, which is what every route sees, and once through a real
 * `TokenStore` in a temporary state directory, which proves the wiring the
 * composition performs.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

import type { Decision, GrabRecord, Indexer, LibraryEntry, Logger } from "@freebootarr/core";
import type { AuthGuard, TokenAuthority } from "../src/auth.js";
import type { CompatDeps } from "../src/compat.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-compat-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type AuthModule = typeof import("../src/auth.js");
type CompatModule = typeof import("../src/compat.js");
type ProjectionModule = typeof import("../src/compat-projection.js");
type HttpModule = typeof import("../src/http.js");

let core: Core;
let authModule: AuthModule;
let compat: CompatModule;
let projection: ProjectionModule;
let httpModule: HttpModule;
let server: http.Server;
let base: string;

const VALID_KEY = `fbk_00000000000a_${"0".repeat(43)}`;
const WRONG_KEY = `fbk_00000000000b_${"1".repeat(43)}`;

const warned: string[] = [];

function silentLogger(): Logger {
  const logger: Logger = {
    module: "compat.test",
    trace: () => undefined,
    debug: () => undefined,
    info: () => undefined,
    warn: (message) => warned.push(message),
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
    logError: () => undefined,
  };
  return logger;
}

function tokenAuthority(): TokenAuthority {
  return {
    authorize(presented, required) {
      if (presented !== VALID_KEY) return { ok: false, reason: "unknown" };
      return required === undefined || required === "read"
        ? {
            ok: true,
            token: {
              id: "tok",
              name: "compat",
              prefix: "fbk_0000000000aa",
              scopes: ["read", "write"],
            },
          }
        : { ok: false, reason: "scope" };
    },
  };
}

const ROWS: LibraryEntry[] = [
  {
    id: 1,
    recordedAt: "2026-12-04T21:00:00.000Z",
    decidedAt: "2026-12-04T20:59:00.000Z",
    decisionId: 11,
    origin: "import" as const,
    mediaType: "tv" as const,
    subjectKind: "episode",
    subjectId: "show-s01e01",
    subjectName: "The Show",
    path: "/library/The Show/Season 01/The Show - S01E01.mkv",
    sizeBytes: 4096,
    placedHow: "link" as const,
    quality: { raterId: "tv-ladder", raterVersion: 1, rank: 3, label: "WEB 1080p" },
    components: null,
    revision: null,
    updatedAt: null,
  },
  {
    id: 2,
    recordedAt: "2026-12-04T21:01:00.000Z",
    decidedAt: "2026-12-04T21:00:30.000Z",
    decisionId: 12,
    origin: "import" as const,
    mediaType: "tv" as const,
    subjectKind: "episode",
    subjectId: "show-s01e02",
    subjectName: "The Show",
    path: "/library/The Show/Season 01/The Show - S01E02.mkv",
    sizeBytes: 2048,
    placedHow: "copy" as const,
    quality: null,
    components: null,
    revision: null,
    updatedAt: null,
  },
  {
    id: 3,
    recordedAt: "2026-12-04T21:02:00.000Z",
    decidedAt: "2026-12-04T21:01:30.000Z",
    decisionId: 13,
    origin: "import" as const,
    mediaType: "movie" as const,
    subjectKind: "movie",
    subjectId: "a-film-2024",
    subjectName: "A Film",
    path: "/library/A Film (2024)/A Film.mkv",
    sizeBytes: 8192,
    placedHow: "move" as const,
    quality: null,
    components: null,
    revision: null,
    updatedAt: null,
  },
  {
    id: 4,
    recordedAt: "2026-12-04T21:03:00.000Z",
    decidedAt: "2026-12-04T21:02:30.000Z",
    decisionId: 14,
    origin: "import" as const,
    mediaType: "music" as const,
    subjectKind: "release",
    subjectId: "mbid-1",
    subjectName: "The Band — First Album",
    path: "/library/Music/The Band/First Album/01 - One.flac",
    sizeBytes: 900,
    placedHow: "link" as const,
    quality: null,
    components: null,
    revision: null,
    updatedAt: null,
  },
];

const DECISIONS: Decision[] = [
  {
    id: 41,
    at: "2026-12-04T21:05:00.000Z",
    mediaType: "movie" as const,
    subjectKind: "movie",
    subjectId: "a-film-2024",
    subjectName: "A Film",
    action: "grab" as const,
    outcome: "approved" as const,
    gate: null,
    reasons: null,
    quality: null,
    components: null,
    score: 0.5,
    reason: null,
    runId: null,
    release: null,
  },
  {
    id: 40,
    at: "2026-12-04T21:04:00.000Z",
    mediaType: "tv" as const,
    subjectKind: "episode",
    subjectId: "show-s01e01",
    subjectName: "The Show",
    action: "grab" as const,
    outcome: "rejected" as const,
    gate: "cutoff_met" as const,
    reasons: null,
    quality: null,
    components: null,
    score: 0.1,
    reason: "already owned",
    runId: null,
    release: null,
  },
  {
    id: 39,
    at: "2026-12-04T21:03:00.000Z",
    mediaType: "movie" as const,
    subjectKind: "movie",
    subjectId: "another-film",
    subjectName: "Another Film",
    action: "import" as const,
    outcome: "approved" as const,
    gate: null,
    reasons: null,
    quality: null,
    components: null,
    score: 0.9,
    reason: null,
    runId: null,
    release: null,
  },
];

const SYSTEM = {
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
  authentication: true,
};

const INDEXERS: Indexer[] = [];
let baseline: typeof SYSTEM;
const audited: { commands: string[]; refused: unknown[]; targets: string[] } = {
  commands: [],
  refused: [],
  targets: [],
};
const ran: string[] = [];
const ranBodies: Readonly<Record<string, unknown>>[] = [];
let system: typeof SYSTEM;
const nowMs = Date.parse("2026-12-04T21:10:00.000Z");

function deps(guard: AuthGuard): CompatDeps {
  const store = new core.MemoryGrabStore();
  for (const [index, state] of (["queued", "downloading", "failed"] as const).entries()) {
    void store.saveGrab({
      id: `grab-${index + 1}`,
      releaseId: `release-${index + 1}`,
      intentId: `intent-${index + 1}`,
      clientId: "qbittorrent",
      clientItemId: `item-${index + 1}`,
      state,
      attempts: 1,
      lastSeenAt: 1_766_000_000_000,
      createdAt: 1_765_999_000_000,
      endReason: state === "failed" ? "the client refused the torrent" : null,
      decisionId: null,
    });
  }

  return {
    auth: guard,
    library: {
      list(query) {
        const filtered = ROWS.filter(
          (row) => query.mediaType === undefined || row.mediaType === query.mediaType,
        );
        const limit = Math.min(query.limit ?? 100, 1000);
        const offset = query.offset ?? 0;
        return { entries: filtered.slice(offset, offset + limit), limit, offset };
      },
      get: (id) => ROWS.find((row) => row.id === id) ?? null,
      stats: () => ({
        total: ROWS.length,
        byMediaType: { music: 1, movie: 1, tv: 2 },
        byQuality: [],
      }),
    },
    downloads: { store },
    policies: core.createPolicies(),
    indexers: INDEXERS,
    history: {
      page({ limit, offset }) {
        return { decisions: DECISIONS.slice(offset, offset + limit), total: DECISIONS.length };
      },
    },
    run: async (name, body) => {
      ran.push(name);
      ranBodies.push(body);
      return { status: "completed", message: `${name}: ran` };
    },
    commands: new compat.MemoryCommandLog(),
    audit: {
      command(command) {
        audited.commands.push(command);
      },
      refusedCommand(command) {
        audited.refused.push(command);
      },
      refusedTarget(command, target) {
        audited.targets.push(`${command}:${target}`);
      },
    },
    system: () => system,
    // The real reader, so the root-folder test exercises the setting rather
    // than a list the test wrote for itself.
    roots: () => projection.rootFoldersFromSettings(core.effectiveSettings().import.library_root),
    now: () => nowMs,
    logger: silentLogger(),
  };
}

let activeDeps: CompatDeps;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  // The status route reads the schema through the injected `system` port, so the
  // fixture starts from the version this process actually migrated to.
  baseline = { ...SYSTEM, schema: core.userVersion(), latestSchema: core.userVersion() };
  system = baseline;
  authModule = await import("../src/auth.js");
  compat = await import("../src/compat.js");
  projection = await import("../src/compat-projection.js");
  httpModule = await import("../src/http.js");

  activeDeps = deps(
    authModule.createAuth({
      authority: tokenAuthority(),
      enabled: true,
      logger: silentLogger(),
    }),
  );

  const router: http.RequestListener = (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void (async () => {
      try {
        const handled = await compat.handleCompat(
          request,
          response,
          url,
          url.pathname,
          request.method ?? "GET",
          activeDeps,
        );
        if (!handled) httpModule.send(response, 404, { error: { message: "not found" } });
      } catch (error) {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof httpModule.HttpError) {
          httpModule.send(response, error.status, { error: { message: error.message } });
          return;
        }
        httpModule.send(response, 500, {
          error: { message: error instanceof Error ? error.message : "internal error" },
        });
      }
    })();
  };

  server = http.createServer(router);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  data: any;
}

async function call(route: string, init: RequestInit = {}): Promise<Reply> {
  const headers = new Headers(init.headers);
  // Every read is authenticated the way Seerr and Bazarr do it.
  if (!headers.has("x-api-key") && headers.get("authorization") === null) {
    headers.set("x-api-key", VALID_KEY);
  }
  const response = await fetch(`${base}${route}`, { ...init, headers });
  return { status: response.status, data: (await response.json()) };
}

/**
 * Rows whose subject ids spell the identity the wanted domains produce.
 *
 * TV is `${seriesKey}:${coordinates}` and the movie domain's subject id is the
 * provider id, so `tvdb:81189:s01e01` and `tmdb:603` are what a provider-backed
 * placement would record. The base fixture deliberately carries neither, so the
 * no-identity branch is exercised by the existing tests.
 */
function identifiedRows(): LibraryEntry[] {
  return [
    {
      id: 5,
      recordedAt: "2026-12-04T21:04:00.000Z",
      decidedAt: "2026-12-04T21:03:30.000Z",
      decisionId: 15,
      origin: "import" as const,
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tvdb:81189:s01e01",
      subjectName: "Breaking Bad",
      path: "/library/Breaking Bad/Season 01/Breaking Bad - S01E01.mkv",
      sizeBytes: 1000,
      placedHow: "link",
      quality: null,
      components: null,
      revision: null,
      updatedAt: null,
    },
    {
      id: 6,
      recordedAt: "2026-12-04T21:05:00.000Z",
      decidedAt: "2026-12-04T21:04:30.000Z",
      decisionId: 16,
      origin: "import" as const,
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tvdb:81189:s01e02",
      subjectName: "Breaking Bad",
      path: "/library/Breaking Bad/Season 01/Breaking Bad - S01E02.mkv",
      sizeBytes: 2000,
      placedHow: "link",
      quality: null,
      components: null,
      revision: null,
      updatedAt: null,
    },
    {
      id: 7,
      recordedAt: "2026-12-04T21:06:00.000Z",
      decidedAt: "2026-12-04T21:05:30.000Z",
      decisionId: 17,
      origin: "import" as const,
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tvdb:81189:s02e01",
      subjectName: "Breaking Bad",
      path: "/library/Breaking Bad/Season 02/Breaking Bad - S02E01.mkv",
      sizeBytes: 4000,
      placedHow: "link",
      quality: null,
      components: null,
      revision: null,
      updatedAt: null,
    },
    {
      id: 8,
      recordedAt: "2026-12-04T21:07:00.000Z",
      decidedAt: "2026-12-04T21:06:30.000Z",
      decisionId: 18,
      origin: "import" as const,
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      subjectName: "The Matrix",
      path: "/library/The Matrix (1999)/The Matrix.mkv",
      sizeBytes: 8192,
      placedHow: "link",
      quality: null,
      components: null,
      revision: null,
      updatedAt: null,
    },
    {
      id: 9,
      recordedAt: "2026-12-04T21:08:00.000Z",
      decidedAt: "2026-12-04T21:07:30.000Z",
      decisionId: 19,
      origin: "import" as const,
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      subjectName: "The Matrix",
      path: "/library/The Matrix (1999)/The Matrix - 4K.mkv",
      sizeBytes: 1000,
      placedHow: "link",
      quality: null,
      components: null,
      revision: null,
      updatedAt: null,
    },
  ];
}

async function withRows<T>(extra: readonly LibraryEntry[], run: () => Promise<T>): Promise<T> {
  ROWS.push(...extra);
  try {
    return await run();
  } finally {
    ROWS.splice(ROWS.length - extra.length, extra.length);
  }
}

test("the api key is required when auth is on, and both locations are accepted", async () => {
  const missing = await fetch(`${base}/api/v3/system/status`);
  assert.equal(missing.status, 401);

  const wrong = await fetch(`${base}/api/v3/system/status`, {
    headers: { "x-api-key": WRONG_KEY },
  });
  assert.equal(wrong.status, 401);

  const query = await fetch(`${base}/api/v3/system/status?apikey=${VALID_KEY}`);
  assert.equal(query.status, 200);

  const bearer = await fetch(`${base}/api/v3/system/status`, {
    headers: { authorization: `Bearer ${VALID_KEY}` },
  });
  assert.equal(bearer.status, 200);

  const ok = await call("/api/v3/system/status");
  assert.equal(ok.status, 200);
  assert.equal(ok.data.appName, "Freebootarr");
  // A 4.x major is the one that keeps Seerr's `<= 3` language-profile branch
  // out of the Add-Server handshake.
  assert.ok(Number.parseInt(String(ok.data.version).split(".")[0] ?? "", 10) >= 4);
  assert.equal(ok.data.authentication, "external");
  assert.equal(ok.data.migrationVersion, core.userVersion());
});

test("the refusal body never names the key that was presented", async () => {
  const response = await fetch(`${base}/api/v3/health`, { headers: { "x-api-key": WRONG_KEY } });
  const text = await response.text();
  assert.equal(response.status, 401);
  assert.equal(text.includes(WRONG_KEY), false);
  assert.equal(text.includes("apikey"), false);
});

test("a real TokenStore is the authority behind the guard", async () => {
  const store = new core.TokenStore();
  const issued = store.create({ name: "bazarr", scopes: ["read", "write"] }, "test");
  const previous = activeDeps;
  activeDeps = {
    ...previous,
    auth: authModule.createAuth({ authority: store, enabled: true, logger: silentLogger() }),
  };
  try {
    const accepted = await fetch(`${base}/api/v3/system/status`, {
      headers: { "x-api-key": issued.secret },
    });
    assert.equal(accepted.status, 200);

    const refused = await fetch(`${base}/api/v3/system/status`, {
      headers: { "x-api-key": WRONG_KEY },
    });
    assert.equal(refused.status, 401);
  } finally {
    activeDeps = previous;
  }
});

test("auth off means no key is required", async () => {
  const previous = activeDeps;
  activeDeps = {
    ...previous,
    auth: authModule.createAuth({
      authority: tokenAuthority(),
      enabled: false,
      logger: silentLogger(),
    }),
  };
  try {
    const response = await fetch(`${base}/api/v3/system/status`);
    assert.equal(response.status, 200);
  } finally {
    activeDeps = previous;
  }
});

test("health is an array, and a pending schema is a warning", async () => {
  const clean = await call("/api/v3/health");
  assert.equal(clean.status, 200);
  assert.deepEqual(clean.data, []);

  system = { ...baseline, schema: 11, pending: true };
  try {
    const pending = await call("/api/v3/health");
    assert.equal(pending.status, 200);
    assert.equal(pending.data.length, 1);
    assert.equal(pending.data[0].type, "warning");
  } finally {
    system = baseline;
  }
});

test("quality profiles are the media policies, with fixed ids", async () => {
  const { status, data } = await call("/api/v3/qualityprofile");
  assert.equal(status, 200);
  assert.deepEqual(
    data.map((profile: { id: number }) => profile.id),
    [1, 2, 3],
  );
  assert.equal(data[0].name.startsWith("tv:"), true);
  assert.deepEqual(data[0].items, []);
});

test("root folders are honestly empty when import.library_root is unset", async () => {
  core.resetSetting("import.library_root", "compat-test");
  const { status, data } = await call("/api/v3/rootfolder");
  assert.equal(status, 200);
  assert.deepEqual(data, []);
});

test("Seerr's Add-Server handshake answers every call with the shape it reads", async () => {
  core.writeSettings([{ key: "import.library_root", value: stateDir }], "compat-test");
  try {
    const status = await call(`/api/v3/system/status?apikey=${VALID_KEY}`);
    assert.equal(status.status, 200);
    assert.equal(status.data.appName, "Freebootarr");
    assert.equal(status.data.isNetCore, true);
    const major = Number.parseInt(String(status.data.version).split(".")[0] ?? "", 10);
    assert.ok(major >= 4, `reported version ${String(status.data.version)} has major ${major}`);

    const profiles = await call(`/api/v3/qualityProfile?apikey=${VALID_KEY}`);
    assert.equal(profiles.status, 200);
    assert.deepEqual(
      profiles.data.map((profile: { id: number }) => profile.id),
      [1, 2, 3],
    );
    assert.equal(typeof profiles.data[0].name, "string");

    const roots = await call(`/api/v3/rootfolder?apikey=${VALID_KEY}`);
    assert.equal(roots.status, 200);
    assert.equal(roots.data.length, 1);
    assert.equal(roots.data[0].path, stateDir);
    assert.equal(roots.data[0].accessible, true);
    assert.deepEqual(roots.data[0].unmappedFolders, []);
    assert.equal(typeof roots.data[0].freeSpace, "number");
    assert.equal(typeof roots.data[0].totalSpace, "number");

    const tags = await call(`/api/v3/tag?apikey=${VALID_KEY}`);
    assert.equal(tags.status, 200);
    assert.deepEqual(tags.data, []);
    assert.equal(Array.isArray(tags.data), true);
  } finally {
    core.resetSetting("import.library_root", "compat-test");
  }
});

test("a controller name resolves in any casing, and the lowercase spelling still answers", async () => {
  const lower = await call("/api/v3/qualityprofile");
  const camel = await call("/api/v3/qualityProfile");
  assert.equal(camel.status, 200);
  assert.deepEqual(camel.data, lower.data);

  const foldersLower = await call("/api/v3/rootfolder");
  const foldersCamel = await call("/api/v3/ROOTFOLDER");
  assert.equal(foldersCamel.status, 200, JSON.stringify(foldersCamel.data));
  assert.deepEqual(foldersCamel.data, foldersLower.data);

  const statusUpper = await call("/api/v3/System/Status");
  assert.equal(statusUpper.status, 200);
  assert.equal(statusUpper.data.appName, "Freebootarr");

  const tagUpper = await call("/api/v3/TAG");
  assert.equal(tagUpper.status, 200);
  assert.deepEqual(tagUpper.data, []);
});

test("the unversioned status Bazarr probes answers the same document", async () => {
  const versioned = await call("/api/v3/system/status");
  const unversioned = await call("/api/system/status");
  assert.equal(unversioned.status, 200);
  assert.equal(unversioned.data.version, versioned.data.version);
  assert.equal(unversioned.data.appName, versioned.data.appName);
  const major = Number.parseInt(String(unversioned.data.version).split(".")[0] ?? "", 10);
  assert.ok(major >= 4);
});

test("series lists only TV rows and addresses one by id", async () => {
  const list = await call("/api/v3/series");
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.data.map((series: { id: number }) => series.id),
    [1, 2],
  );
  assert.equal(list.data[0].qualityProfileId, 1);
  assert.equal(list.data[0].hasFile, true);

  const one = await call("/api/v3/series/1");
  assert.equal(one.status, 200);
  assert.equal(one.data.title, "The Show");

  // A movie id is not a series, and saying so is cheaper than a wrong answer.
  assert.equal((await call("/api/v3/series/3")).status, 404);
  assert.equal((await call("/api/v3/series/999")).status, 404);
  assert.equal((await call("/api/v3/series/abc")).status, 400);
});

test("movies list only movie rows", async () => {
  const list = await call("/api/v3/movie");
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.data.map((movie: { id: number }) => movie.id),
    [3],
  );
  assert.equal(list.data[0].qualityProfileId, 2);
  assert.equal((await call("/api/v3/movie/3")).status, 200);
  assert.equal((await call("/api/v3/movie/1")).status, 404);
});

test("an identified series is one resource with tvdbId, seasons and a stable id", async () => {
  await withRows(identifiedRows(), async () => {
    const filtered = await call("/api/v3/series?tvdbId=81189");
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data.length, 1);
    const series = filtered.data[0];
    // The group is addressable by its smallest row id, which is what the list
    // handed out and what /series/:id resolves.
    assert.equal(series.id, 5);
    assert.equal(series.tvdbId, 81189);
    assert.equal(series.hasExternalId, true);
    assert.equal(series.statistics.episodeFileCount, 3);
    assert.equal(series.statistics.seasonCount, 2);
    assert.deepEqual(
      series.seasons.map((season: { seasonNumber: number }) => season.seasonNumber),
      [1, 2],
    );
    assert.equal(series.seasons[0].statistics.episodeFileCount, 2);
    assert.equal(series.seasons[0].statistics.episodeCount, 2);
    assert.equal(series.seasons[1].statistics.episodeFileCount, 1);

    const one = await call("/api/v3/series/5");
    assert.equal(one.status, 200);
    assert.equal(one.data.tvdbId, 81189);
    assert.equal(one.data.seasons.length, 2);

    const bySeriesId = await call("/api/v3/series?seriesId=5");
    assert.equal(bySeriesId.status, 200);
    assert.equal(bySeriesId.data.length, 1);

    // A filter miss is an empty list, never the library: Seerr reads a 200
    // with no match as proof of absence.
    const miss = await call("/api/v3/series?tvdbId=424242");
    assert.equal(miss.status, 200);
    assert.deepEqual(miss.data, []);
    assert.equal((await call("/api/v3/series?tvdbId=nope")).status, 400);

    // A row with no identity stays its own resource and says so.
    const all = await call("/api/v3/series");
    const plain = all.data.find((row: { id: number }) => row.id === 1);
    assert.equal(plain.tvdbId, null);
    assert.equal(plain.hasExternalId, false);
    assert.deepEqual(plain.seasons, []);
  });
});

test("movies project tmdbId, collapse editions and honour the tmdbId filter", async () => {
  await withRows(identifiedRows(), async () => {
    const filtered = await call("/api/v3/movie?tmdbId=603");
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data.length, 1);
    const movie = filtered.data[0];
    assert.equal(movie.id, 8);
    assert.equal(movie.tmdbId, 603);
    assert.equal(movie.hasFile, true);
    assert.equal(movie.hasExternalId, true);
    assert.equal(movie.sizeOnDisk, 8192 + 1000);

    const miss = await call("/api/v3/movie?tmdbId=1");
    assert.equal(miss.status, 200);
    assert.deepEqual(miss.data, []);

    const byMovieId = await call("/api/v3/movie?movieId=8");
    assert.equal(byMovieId.data.length, 1);
    assert.equal(byMovieId.data[0].tmdbId, 603);

    // A slug-shaped subject is not an id and must not be projected as one.
    const all = await call("/api/v3/movie");
    const slug = all.data.find((row: { id: number }) => row.id === 3);
    assert.equal(slug.tmdbId, null);
    assert.equal(slug.hasExternalId, false);
  });
});

test("RefreshMonitoredDownloads and MoviesSearch are accepted, and an unknown target is a 400", async () => {
  await withRows(identifiedRows(), async () => {
    const refresh = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "RefreshMonitoredDownloads" }),
    });
    assert.equal(refresh.status, 201);
    assert.equal(refresh.data.name, "RefreshMonitoredDownloads");
    assert.equal(typeof refresh.data.status, "string");

    const movies = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MoviesSearch", movieIds: [8] }),
    });
    assert.equal(movies.status, 201);
    assert.deepEqual(movies.data.body.movieIds, [8]);
    assert.equal(ranBodies.at(-1)?.movieIds instanceof Array, true);

    const series = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MissingEpisodeSearch", seriesId: 5 }),
    });
    assert.equal(series.status, 201);
    assert.equal(series.data.body.seriesId, 5);

    const unknownMovie = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MoviesSearch", movieIds: [999] }),
    });
    assert.equal(unknownMovie.status, 400);
    assert.match(unknownMovie.data.error.message, /no movie with id 999/u);
    assert.equal(audited.targets.at(-1), "MoviesSearch:movieIds 999");

    // A movie id is not a series target.
    const wrongKind = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MissingEpisodeSearch", seriesId: 3 }),
    });
    assert.equal(wrongKind.status, 400);

    const unknownSeries = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MissingEpisodeSearch", seriesId: 999 }),
    });
    assert.equal(unknownSeries.status, 400);
    assert.match(unknownSeries.data.error.message, /no series with id 999/u);

    // The two names are in the accepted vocabulary the refusal message quotes.
    const unknown = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "NotACommand" }),
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.data.error.message, /RefreshMonitoredDownloads/u);
    assert.match(unknown.data.error.message, /MoviesSearch/u);
  });
});

test("the default command plan completes a live-queue refresh and scopes the searches it can", () => {
  assert.equal(compat.commandPlan("RefreshMonitoredDownloads").runs, "noop");
  assert.equal(compat.commandPlan("MoviesSearch").runs, "wanted");
  assert.equal(compat.commandPlan("MoviesSearch").domainId, "movie.feature");
  assert.equal(compat.commandPlan("MissingEpisodeSearch").domainId, "tv.episode");
  assert.equal(compat.commandPlan("RescanSeries").runs, "none");
});

test("a create writes a monitored title a GET reads back, while tag still refuses", async () => {
  const series = await call("/api/v3/series", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tvdbId: 81190,
      title: "Better Call Saul",
      qualityProfileId: 1,
      rootFolderPath: "/library",
      monitored: true,
    }),
  });
  assert.equal(series.status, 201, JSON.stringify(series.data));
  assert.ok(series.data.id >= 1_000_000_000, "compat ids are in their own positive range");
  assert.equal(series.data.monitored, true);
  assert.equal(series.data.tvdbId, 81190);
  assert.equal(series.data.hasFile, false);

  const readSeries = await call(`/api/v3/series/${series.data.id}`);
  assert.equal(readSeries.status, 200);
  assert.equal(readSeries.data.title, "Better Call Saul");

  const movie = await call("/api/v3/movie", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tmdbId: 604,
      title: "The Matrix Reloaded",
      qualityProfileId: 2,
      rootFolderPath: "/library",
      monitored: true,
    }),
  });
  assert.equal(movie.status, 201, JSON.stringify(movie.data));
  assert.equal(movie.data.tmdbId, 604);
  assert.equal(movie.data.monitored, true);
  assert.equal((await call(`/api/v3/movie/${movie.data.id}`)).status, 200);

  // A create that still has no persistent model refuses rather than inventing
  // an id: tag stays unsupported.
  const tag = await call("/api/v3/tag", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ label: "1-alice" }),
  });
  assert.ok(tag.status >= 400 && tag.status < 500, `/api/v3/tag answered ${tag.status}`);
});

test("episodes expand from placements and episode monitoring persists", async () => {
  await withRows(identifiedRows(), async () => {
    const list = await call("/api/v3/episode?seriesId=5");
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.deepEqual(
      list.data.map((episode: { seasonNumber: number; episodeNumber: number }) => [
        episode.seasonNumber,
        episode.episodeNumber,
      ]),
      [
        [1, 1],
        [1, 2],
        [2, 1],
      ],
    );
    assert.equal(list.data[0].seriesId, 5);
    assert.equal(list.data[0].hasFile, true);
    assert.equal(list.data[0].episodeFileId, 5);

    const first = list.data[0];
    const other = list.data[1];
    const updated = await call("/api/v3/episode/monitor", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ episodeIds: [first.id, other.id], monitored: false }),
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.data));
    assert.deepEqual(
      updated.data.map((episode: { id: number; monitored: boolean }) => [episode.id, episode.monitored]),
      [
        [first.id, false],
        [other.id, false],
      ],
    );
    const reread = await call(`/api/v3/episode/${first.id}`);
    assert.equal(reread.status, 200);
    assert.equal(reread.data.monitored, false);

    const bad = await call("/api/v3/episode/monitor", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ episodeIds: [999999], monitored: true }),
    });
    assert.equal(bad.status, 404);
  });
});

test("the queue pages with page, pageSize and totalRecords", async () => {
  const first = await call("/api/v3/queue");
  assert.equal(first.status, 200);
  assert.equal(first.data.page, 1);
  assert.equal(first.data.pageSize, 10);
  assert.equal(first.data.totalRecords, 3);
  assert.equal(first.data.records.length, 3);
  assert.equal(first.data.sortKey, null);
  assert.equal(first.data.records[2].trackedDownloadStatus, "error");
  assert.equal(first.data.records[2].errorMessage, "the client refused the torrent");
  assert.equal(first.data.records[2].sizeleft, null);

  const second = await call("/api/v3/queue?page=2&pageSize=2");
  assert.equal(second.data.page, 2);
  assert.equal(second.data.pageSize, 2);
  assert.equal(second.data.totalRecords, 3);
  assert.equal(second.data.records.length, 1);
  assert.equal(second.data.records[0].id, "grab-3");

  const past = await call("/api/v3/queue?page=9&pageSize=2");
  assert.equal(past.data.totalRecords, 3);
  assert.deepEqual(past.data.records, []);

  assert.equal((await call("/api/v3/queue?page=0")).status, 400);
  assert.equal((await call("/api/v3/queue?pageSize=nope")).status, 400);
});

test("history pages over decisions and keeps the v3 event numbers", async () => {
  const first = await call("/api/v3/history?page=1&pageSize=2");
  assert.equal(first.status, 200);
  assert.equal(first.data.totalRecords, 3);
  assert.equal(first.data.records.length, 2);
  assert.deepEqual(
    first.data.records.map((record: { eventType: number }) => record.eventType),
    [1, 4],
  );

  const last = await call("/api/v3/history?page=2&pageSize=2");
  assert.equal(last.data.records.length, 1);
  assert.equal(last.data.records[0].eventType, 3);
});

test("the release route requires one subject and echoes no download link", async () => {
  assert.equal((await call("/api/v3/release")).status, 400);
  assert.equal((await call("/api/v3/release?seriesId=1&movieId=3")).status, 400);
  assert.equal((await call("/api/v3/release?seriesId=999")).status, 404);
  assert.equal((await call("/api/v3/release?seriesId=3")).status, 404);

  const searched: unknown[] = [];
  const fake: Indexer = {
    id: "site-a",
    name: "Site A",
    protocol: "torrent",
    privacy: "public",
    capabilities: async () => ({
      modes: { search: true, tv: true, movie: true, music: false },
      parameters: ["q"],
      limits: { max: 100, default: 50 },
      categories: [5000],
    }),
    search: async (request) => {
      searched.push(request);
      return [
        {
          id: "abc",
          title: "The Show S01E01 1080p WEB-DL",
          sizeBytes: 4096,
          publishedAt: "2026-12-01T00:00:00.000Z",
          categories: [5000],
          indexerCategories: ["5040"],
          downloadUrl: "https://indexer.example/download?apikey=SECRET",
          infoUrl: "https://indexer.example/details/abc",
          guid: "abc",
          protocol: "torrent",
          seeders: 12,
          peers: 30,
          magnetUri: null,
          infoHash: "ABCDEF",
        },
      ];
    },
    resolve: async () => {
      throw new Error("the compat surface never resolves a link");
    },
    test: async () => undefined,
  };

  INDEXERS.push(fake);
  try {
    const { status, data } = await call("/api/v3/release?seriesId=1");
    assert.equal(status, 200);
    assert.equal(data.length, 1);
    assert.equal(data[0].title, "The Show S01E01 1080p WEB-DL");
    assert.equal(data[0].indexer, "Site A");
    assert.equal(data[0].mappedSeriesId, 1);
    assert.equal(data[0].downloadUrl, null);
    assert.equal(data[0].infoUrl, null);
    assert.equal(JSON.stringify(data).includes("SECRET"), false);

    // The search term is the subject we hold, not an id a tracker would not know.
    assert.equal(searched.length, 1);
    assert.equal((searched[0] as { kind: string }).kind, "tv");
    assert.equal((searched[0] as { query: string }).query, "The Show");

    // The composition passes a thunk so a site added after startup is visible
    // without rebuilding the deps. A static array is still accepted.
    const original = activeDeps.indexers;
    let reads = 0;
    try {
      (activeDeps as { indexers: unknown }).indexers = () => {
        reads += 1;
        return INDEXERS;
      };
      const thunked = await call("/api/v3/release?seriesId=1");
      assert.equal(thunked.status, 200);
      assert.equal(thunked.data.length, 1);
      assert.equal(reads, 1, "the thunk is read on the request, not at startup");
    } finally {
      (activeDeps as { indexers: unknown }).indexers = original;
    }
  } finally {
    INDEXERS.splice(0, INDEXERS.length);
  }
});

test("an unknown command is refused with 400 and recorded", async () => {
  ran.length = 0;
  const refusedBefore = audited.refused.length;
  const { status, data } = await call("/api/v3/command", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "RefreshMovie" }),
  });

  assert.equal(status, 400);
  assert.match(data.error.message, /unknown command/u);
  assert.equal(audited.refused.length, refusedBefore + 1);
  assert.equal(audited.refused.at(-1), "RefreshMovie");
  assert.deepEqual(ran, []);
});

test("an accepted command is terminal, listed and retrievable", async () => {
  ran.length = 0;
  const { status, data } = await call("/api/v3/command", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "RssSync" }),
  });

  assert.equal(status, 201);
  assert.equal(data.name, "RssSync");
  assert.equal(data.commandName, "RssSync");
  assert.equal(data.status, "completed");
  assert.equal(data.duration, "00:00:00");
  assert.deepEqual(ran, ["RssSync"]);
  assert.equal(audited.commands.at(-1), "RssSync");

  const one = await call(`/api/v3/command/${data.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.data.id, data.id);

  const list = await call("/api/v3/command");
  assert.equal(list.status, 200);
  assert.equal(list.data[0].id, data.id);

  assert.equal((await call("/api/v3/command/9999")).status, 404);
});

test("a command whose run throws is recorded as failed, not as a crashed request", async () => {
  const previous = activeDeps;
  activeDeps = {
    ...previous,
    run: async () => {
      throw new Error("the wanted registry refused");
    },
  };
  try {
    const { status, data } = await call("/api/v3/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MissingEpisodeSearch" }),
    });
    assert.equal(status, 201);
    assert.equal(data.status, "failed");
    assert.equal(data.exception, "the wanted registry refused");
  } finally {
    activeDeps = previous;
  }
});

test("a path this surface does not answer falls through instead of inventing a resource", async () => {
  const unsupported = await call("/api/v3/episodefile");
  assert.equal(unsupported.status, 404);
  assert.equal(unsupported.data.error.message, "not found");

  const foreign = await call("/api/library");
  assert.equal(foreign.status, 404);

  // The matrix is one call away, so a 404 is not a dead end.
  const index = await call("/api/v3");
  assert.equal(index.status, 200);
  assert.ok(index.data.supported >= 10);
  assert.ok(index.data.unsupported.length >= 5);
  assert.deepEqual(warned, []);
});

test("the queue route reads the store's reported query, never the whole ledger", async (t) => {
  class QueueOnlyStore extends core.MemoryGrabStore {
    queueReads = 0;

    override async listGrabs(): Promise<readonly GrabRecord[]> {
      return assert.fail("the queue route must not load every grab ever recorded");
    }

    override async listReported(): Promise<readonly GrabRecord[]> {
      this.queueReads += 1;
      // The reported set includes active and failed rows, never the ledger.
      return super.listReported();
    }
  }

  const queueOnly = new QueueOnlyStore();
  await queueOnly.saveGrab({
    id: "queue-only",
    releaseId: "queue-only-release",
    intentId: "",
    clientId: "qbittorrent",
    clientItemId: "item-queue-only",
    state: "downloading",
    attempts: 1,
    lastSeenAt: nowMs,
    createdAt: nowMs,
    endReason: null,
    decisionId: null,
  });

  const previous = activeDeps;
  activeDeps = { ...previous, downloads: { store: queueOnly } };
  t.after(() => {
    activeDeps = previous;
  });

  const reply = await call("/api/v3/queue");
  assert.equal(reply.status, 200, JSON.stringify(reply.data));
  assert.equal(queueOnly.queueReads, 1);
  assert.equal(reply.data.totalRecords, 1);
  assert.equal(reply.data.page, 1);
  assert.equal(reply.data.pageSize, 10);
  assert.equal(reply.data.records[0].id, "queue-only");
  assert.equal(reply.data.records[0].trackedDownloadState, "downloading");
});
