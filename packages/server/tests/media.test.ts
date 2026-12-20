/**
 * The media scope report, mounted the way `app.ts` mounts it.
 *
 * The state is a stub, so every row is exact and none of the cases opens a
 * database, a settings store or the wanted file. What this file pins is the
 * derivation — one row per type in `MEDIA_TYPES` order, domains split by
 * their own `mediaType`, the three counts — and the route's edges: one verb,
 * one path, no per-type write.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MEDIA_TYPES, type MediaQualityGate, type MediaType } from "@freebootarr/core";
import type { MediaDeps, MediaDomain, MediaReport, MediaState } from "../src/media.js";

type MediaRoutes = typeof import("../src/media.js");

interface ErrorPayload {
  error: { message: string };
}

interface StateOptions {
  readonly enabled?: readonly MediaType[];
  readonly acquire?: Partial<Record<MediaType, boolean>>;
  readonly quality?: Partial<Record<MediaType, MediaQualityGate>>;
  readonly domains?: readonly MediaDomain[];
  readonly library?: Partial<Record<MediaType, number>>;
  readonly wanted?: Partial<Record<MediaType, number>>;
  readonly scopes?: readonly ("shared" | MediaType)[];
}

const DEFAULT_QUALITY: MediaQualityGate = {
  profile: "any",
  ceiling: "any",
  cutoff: "none",
  upgradeAllowed: true,
};

function stateFrom(options: StateOptions): MediaState {
  const enabled = new Set<MediaType>(options.enabled ?? ["music", "movie", "tv"]);
  return {
    enabled: (type) => enabled.has(type),
    enabledTypes: () => MEDIA_TYPES.filter((type) => enabled.has(type)),
    acquire: (type) => options.acquire?.[type] ?? true,
    quality: (type) => options.quality?.[type] ?? DEFAULT_QUALITY,
    domains: () => options.domains ?? [],
    libraryCount: (type) => options.library?.[type] ?? 0,
    wantedCount: (type) => options.wanted?.[type] ?? 0,
    settingScopes: () => options.scopes ?? [],
  };
}

function row(report: MediaReport, type: MediaType) {
  const found = report.media.find((candidate) => candidate.mediaType === type);
  assert.ok(found !== undefined, `the report is missing the ${type} row`);
  return found;
}

let routes: MediaRoutes;
let helpers: typeof import("../src/http.js");
let server: http.Server;
let base: string;
let deps: MediaDeps;

before(async () => {
  routes = await import("../src/media.js");
  helpers = await import("../src/http.js");

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void routes
      .handleMedia(request, response, url, url.pathname, request.method ?? "GET", deps)
      .then((handled) => {
        if (!handled) helpers.send(response, 404, { error: { message: "not ours" } });
      })
      .catch((error: unknown) => {
        if (error instanceof helpers.HttpError) {
          helpers.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        helpers.send(response, 500, { error: { message: "internal error" } });
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  deps = { state: stateFrom({}) };
});

async function request(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await fetch(`${base}${path}`, init);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

test("one row per media type, in MEDIA_TYPES order, with domains split by type", () => {
  const report = routes.mediaReport(
    stateFrom({
      domains: [
        { id: "music.release", mediaType: "music" },
        { id: "movie.feature", mediaType: "movie" },
        { id: "tv.episode", mediaType: "tv" },
      ],
      library: { music: 3, movie: 4, tv: 5 },
      wanted: { music: 2, movie: 0, tv: 1 },
      scopes: ["shared", "music", "music", "movie", "tv", "shared"],
    }),
  );

  assert.deepEqual(
    report.media.map((entry) => entry.mediaType),
    ["music", "movie", "tv"],
  );
  assert.deepEqual(row(report, "music"), {
    mediaType: "music",
    enabled: true,
    acquire: true,
    quality: DEFAULT_QUALITY,
    domains: ["music.release"],
    library: 3,
    wanted: 2,
    settings: 2,
  });
  assert.deepEqual(row(report, "movie").domains, ["movie.feature"]);
  assert.equal(row(report, "movie").library, 4);
  assert.deepEqual(row(report, "tv").domains, ["tv.episode"]);
  assert.equal(row(report, "tv").settings, 1);
  assert.deepEqual(report.enabled, ["music", "movie", "tv"]);
  assert.equal(report.count, 3);
});

test("a disabled type is still a row and still reports its counts", () => {
  const report = routes.mediaReport(
    stateFrom({
      enabled: ["music", "tv"],
      domains: [{ id: "movie.feature", mediaType: "movie" }],
      library: { movie: 7 },
      wanted: { movie: 3 },
      scopes: ["movie"],
    }),
  );

  const movie = row(report, "movie");
  assert.equal(movie.enabled, false);
  assert.equal(movie.library, 7, "the switch hides a page, it never deletes a row");
  assert.equal(movie.wanted, 3);
  assert.equal(movie.settings, 1);
  assert.deepEqual(movie.domains, ["movie.feature"]);
  // Count and order are unchanged: disabling a type does not remove it.
  assert.equal(report.count, 3);
  assert.deepEqual(report.enabled, ["music", "tv"]);
});

test("an empty registry and empty counts still produce three honest rows", () => {
  const report = routes.mediaReport(stateFrom({}));

  assert.equal(report.media.length, 3);
  for (const entry of report.media) {
    assert.deepEqual(entry.domains, []);
    assert.equal(entry.library, 0);
    assert.equal(entry.wanted, 0);
    assert.equal(entry.settings, 0);
  }
});

test("GET /api/media answers the injected report", async () => {
  deps = {
    state: stateFrom({
      enabled: ["tv"],
      domains: [{ id: "music.release", mediaType: "music" }],
      library: { music: 2 },
    }),
  };

  const answer = await request("/api/media");
  assert.equal(answer.status, 200);

  const body = answer.body as MediaReport;
  assert.equal(body.count, 3);
  assert.deepEqual(body.enabled, ["tv"]);
  assert.equal(row(body, "music").library, 2);
});

test("the route is GET only and names the verb it allows", async () => {
  const answer = await request("/api/media", { method: "POST" });

  assert.equal(answer.status, 405);
  assert.equal(answer.headers.get("allow"), "GET");
  assert.match((answer.body as ErrorPayload).error.message, /POST is not allowed/);
});

test("there is no per-type write route: PATCH /api/media/music is a 404", async () => {
  const answer = await request("/api/media/music", { method: "PATCH" });

  assert.equal(answer.status, 404);
  assert.equal((answer.body as ErrorPayload).error.message, "not found");
});

test("an unknown sub-route is a 404, and another module's path is not ours", async () => {
  const unknown = await request("/api/media/anything");
  assert.equal(unknown.status, 404);

  const foreign = await request("/api/settings");
  assert.equal(foreign.status, 404);
  assert.equal((foreign.body as ErrorPayload).error.message, "not ours");
});

test("the row reports acquisition off and the media type's quality gate", () => {
  const quality: MediaQualityGate = {
    profile: "1080p",
    ceiling: "2160p",
    cutoff: "2160p",
    upgradeAllowed: false,
  };
  const report = routes.mediaReport(
    stateFrom({
      acquire: { movie: false },
      quality: { movie: quality },
    }),
  );

  const movie = row(report, "movie");
  assert.equal(movie.acquire, false);
  assert.deepEqual(movie.quality, quality);
  assert.equal(row(report, "tv").acquire, true);
});
