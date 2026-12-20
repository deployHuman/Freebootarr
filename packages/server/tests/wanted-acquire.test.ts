import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-wanted-acquire-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type Jobs = typeof import("../src/jobs.js");
let core: Core;
let jobs: Jobs;
let server: http.Server;
let base: string;

const NOW = "2026-12-16T12:00:00.000Z";

function releaseFixture(index: number, title: string, categories: number[] = [300, 311]) {
  const hash = `${index}`.repeat(40).slice(0, 40);
  const release = {
    id: `rel-${index}`,
    title,
    sizeBytes: 250_000_000,
    publishedAt: NOW,
    categories,
    indexerCategories: [],
    downloadUrl: `magnet:?xt=urn:btih:${hash}`,
    infoUrl: null,
    guid: `guid-${index}`,
    protocol: "torrent" as const,
    seeders: 12,
    peers: 20,
    magnetUri: `magnet:?xt=urn:btih:${hash}`,
    infoHash: hash,
  };
  return {
    id: `site-1:guid-${index}`,
    key: { tier: "guid" as const, value: `site-1:guid-${index}` },
    release,
    origin: { indexerId: "site-1", release },
    sources: [
      {
        indexerId: "site-1",
        indexerName: "Site One",
        guid: release.guid,
        seeders: release.seeders,
        sizeBytes: release.sizeBytes,
        publishedAt: release.publishedAt,
      },
    ],
    indexerCount: 1,
  };
}

function context(emitted: { type: string; payload: Record<string, unknown> }[]) {
  return {
    now: Date.parse(NOW),
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: (type: string, payload: Record<string, unknown>) => emitted.push({ type, payload }),
  } as unknown as import("@freebootarr/core").JobContext;
}

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  jobs = await import("../src/jobs.js");
  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

async function post(route: string, body: unknown): Promise<{ status: number; data: any }> {
  const response = await fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

test("the wanted-acquire job searches, sends a grab and moves the item to grabbed", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-job") });
  const added = store.add(
    {
      domainId: "music.release",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "deezer:500",
      subjectName: "The Band — Blue Album",
      state: "wanted",
      reason: null,
      runId: null,
    },
    "test",
  );
  const grabStore = new core.MemoryGrabStore();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const grabs: string[] = [];
  const handler = jobs.createWantedAcquireHandler({
    wantedStore: store,
    acquisition: {
      store: grabStore,
      service: new core.ProviderService({ logger: core.NOOP_LOGGER }),
      clients: [],
    },
    now: () => NOW,
    search: async () => ({ candidates: [releaseFixture(1, "The Band - Blue Album [FLAC]")] }),
    grab: async (input) => {
      grabs.push(input.candidate.origin.release.title);
      return { grabId: "grab-job-1", state: "sent", clientId: "memory-client" };
    },
  });
  const summary = (await handler(context(emitted))) as import("@freebootarr/core").WantedAcquireReport;
  assert.equal(summary.wired, true);
  assert.equal(summary.totals.grabbed, 1);
  assert.equal(grabs.length, 1);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
  assert.equal(core.selectWantedAcquireAttempts({ wantedId: added.item.id })[0]?.grab_id, "grab-job-1");
  assert.equal(emitted.some((event) => event.type === "wanted.acquire.grabbed"), true);
});

test("the wanted-acquire job searches and grabs a movie wanted item", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-movie-job") });
  const added = store.add(
    {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:1137888",
      subjectName: "The Man with the Bag (2026)",
      state: "wanted",
      reason: null,
      runId: null,
    },
    "test",
  );
  const grabStore = new core.MemoryGrabStore();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const requests: import("@freebootarr/core").SearchRequest[] = [];
  const grabs: string[] = [];
  const handler = jobs.createWantedAcquireHandler({
    wantedStore: store,
    acquisition: {
      store: grabStore,
      service: new core.ProviderService({ logger: core.NOOP_LOGGER }),
      clients: [],
    },
    now: () => NOW,
    search: async (request) => {
      requests.push(request);
      return {
        candidates: [
          releaseFixture(
            40,
            "The Man with the Bag 2026 2160p AMZN WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX",
            [112],
          ),
        ],
      };
    },
    grab: async (input) => {
      grabs.push(input.candidate.origin.release.title);
      return { grabId: "grab-movie-job-1", state: "sent", clientId: "memory-client" };
    },
  });
  const summary = (await handler(context(emitted))) as import("@freebootarr/core").WantedAcquireReport;
  assert.equal(summary.wired, true);
  assert.equal(summary.totals.grabbed, 1);
  assert.equal(requests[0]?.kind, "movie");
  assert.equal(requests[0]?.kind === "movie" ? requests[0].year : undefined, 2026);
  assert.equal(requests[0]?.kind === "movie" ? requests[0].tmdbId : undefined, "1137888");
  assert.equal(grabs.length, 1);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
  const attempts = core.selectWantedAcquireAttempts({ wantedId: added.item.id });
  assert.equal(attempts[0]?.media_type, "movie");
  assert.equal(attempts[0]?.outcome, "grabbed");
  assert.equal(emitted.some((event) => event.type === "wanted.acquire.grabbed"), true);
});

test("the wanted-acquire job searches by season and grabs a tv season pack", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-tv-job") });
  const added = store.add(
    {
      domainId: "tv.episode",
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tmdb:1399:s01",
      subjectName: "The Show S01",
      state: "wanted",
      reason: null,
      runId: null,
    },
    "test",
  );
  const grabStore = new core.MemoryGrabStore();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const requests: import("@freebootarr/core").SearchRequest[] = [];
  const grabs: string[] = [];
  const handler = jobs.createWantedAcquireHandler({
    wantedStore: store,
    acquisition: {
      store: grabStore,
      service: new core.ProviderService({ logger: core.NOOP_LOGGER }),
      clients: [],
    },
    now: () => NOW,
    search: async (request) => {
      requests.push(request);
      return {
        candidates: [
          releaseFixture(41, "The.Show.S01.1080p.WEB-DL.H264-GRP", [211]),
          releaseFixture(42, "The.Show.S01E01.1080p.WEB-DL.H264-GRP", [211]),
        ],
      };
    },
    grab: async (input) => {
      grabs.push(input.candidate.origin.release.title);
      return { grabId: "grab-tv-job-1", state: "sent", clientId: "memory-client" };
    },
  });
  const summary = (await handler(context(emitted))) as import("@freebootarr/core").WantedAcquireReport;
  assert.equal(summary.wired, true);
  assert.equal(summary.totals.grabbed, 1);
  assert.equal(requests[0]?.kind, "tv");
  assert.equal(requests[0]?.kind === "tv" ? requests[0].query : undefined, "The Show");
  assert.equal(requests[0]?.kind === "tv" ? requests[0].season : undefined, 1);
  assert.equal(requests[0]?.kind === "tv" ? requests[0].episode : undefined, undefined);
  assert.deepEqual(grabs, ["The.Show.S01.1080p.WEB-DL.H264-GRP"]);
  assert.equal(store.get(added.item.id)?.state, "grabbed");
  const attempts = core.selectWantedAcquireAttempts({ wantedId: added.item.id });
  assert.equal(attempts[0]?.media_type, "tv");
  assert.equal(attempts[0]?.outcome, "grabbed");
  assert.equal(emitted.some((event) => event.type === "wanted.acquire.grabbed"), true);
});

test("an item with an active grab is skipped without searching again", async () => {
  const store = new core.WantedStore({ directory: path.join(stateDir, "wanted-active") });
  const added = store.add(
    {
      domainId: "music.release",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "deezer:501",
      subjectName: "The Band — Blue Album",
      state: "wanted",
      reason: null,
      runId: null,
    },
    "test",
  );
  const decisions = core.recordDecisions([
    {
      at: NOW,
      mediaType: "music",
      subjectKind: "release",
      subjectId: "deezer:501",
      subjectName: "The Band — Blue Album",
      action: "grab",
      outcome: "approved",
    },
  ]);
  const decision = decisions[0];
  assert.ok(decision !== undefined);
  const grabStore = new core.MemoryGrabStore();
  await grabStore.saveGrab({
    id: "grab-active",
    releaseId: "release-active",
    intentId: "intent-active",
    clientId: "memory-client",
    clientItemId: "item-1",
    state: "downloading",
    attempts: 1,
    lastSeenAt: Date.parse(NOW),
    createdAt: Date.parse(NOW),
    endReason: null,
    decisionId: decision.id,
  });
  let searched = 0;
  const handler = jobs.createWantedAcquireHandler({
    wantedStore: store,
    acquisition: {
      store: grabStore,
      service: new core.ProviderService({ logger: core.NOOP_LOGGER }),
      clients: [],
    },
    now: () => NOW,
    search: async () => {
      searched += 1;
      return { candidates: [] };
    },
    grab: async () => ({ grabId: "unused", state: "sent", clientId: null }),
  });
  const summary = (await handler(context([]))) as import("@freebootarr/core").WantedAcquireReport;
  assert.equal(summary.totals.skipped, 1);
  assert.equal(searched, 0);
  assert.equal(store.get(added.item.id)?.state, "wanted");
});

test("a wanted item can be created with best quality and switched later", async () => {
  const added = await post("/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:777001",
    subjectName: "Best Override Film (2026)",
    quality: "best",
  });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal(added.data.item.quality, "best");
  const id = added.data.item.id as string;

  const invalidCreate = await post("/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:777002",
    subjectName: "Invalid Quality Film (2026)",
    quality: "ultra",
  });
  assert.equal(invalidCreate.status, 400);

  const cleared = await post(`/api/wanted/${id}/quality`, { quality: "default" });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.item.quality ?? null, null);

  const set = await post(`/api/wanted/${id}/quality`, { quality: "best" });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(set.data.item.quality, "best");

  const bad = await post(`/api/wanted/${id}/quality`, { quality: "ultra" });
  assert.equal(bad.status, 400);

  const missing = await post("/api/wanted/wanted-missing/quality", { quality: "best" });
  assert.equal(missing.status, 404);
});

test("single-item acquire route defaults to preview, needs confirm and 404s unknown ids", async () => {
  const added = await post("/api/wanted", {
    domainId: "music.release",
    subjectId: "deezer:600",
    subjectName: "The Band — Blue Album",
  });
  assert.equal(added.status, 201);
  const id = added.data.item.id as string;

  const missing = await post("/api/wanted/wanted-missing/acquire", {});
  assert.equal(missing.status, 404);

  const unconfirmed = await post(`/api/wanted/${id}/acquire`, { dryRun: false });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.data.error.details.code, "confirm-required");

  const preview = await post(`/api/wanted/${id}/acquire`, {});
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.report.dryRun, true);
  assert.equal(preview.data.report.items[0].outcome, "preview");
  assert.equal(preview.data.report.totals.grabbed, 0);

  const apply = await post(`/api/wanted/${id}/acquire`, { dryRun: false, confirm: true });
  assert.equal(apply.status, 200, JSON.stringify(apply.data));
  assert.equal(apply.data.report.dryRun, false);
  assert.equal(apply.data.report.items[0].outcome, "no_match");

  const movie = await post("/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:1137888",
    subjectName: "The Man with the Bag (2026)",
  });
  assert.equal(movie.status, 201, JSON.stringify(movie.data));
  const moviePreview = await post(`/api/wanted/${movie.data.item.id}/acquire`, {});
  assert.equal(moviePreview.status, 200, JSON.stringify(moviePreview.data));
  assert.equal(moviePreview.data.report.items[0].outcome, "preview");
  assert.equal(moviePreview.data.report.items[0].reason, "no search results");
});
