/**
 * The artwork cache over HTTP.
 *
 * The provision that matters is offline: a poster is fetched once, and the same
 * URL answers from disk with the network gone. A second provision is honesty —
 * the metadata page's size and freshness are the same facts a person would see
 * on the volume, and a prune never removes art the catalog still references.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { callJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const artworkDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-artwork-e2e-"));
let app: E2eApp;
const realFetch = globalThis.fetch;
const imageHost = "https://image.tmdb.org/";

/** Intercept only the provider; the test's own calls to the app must go out. */
function stubProvider(respond: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(imageHost)) return respond(url);
    return realFetch(input, init);
  });
}

/** A 2×3 PNG header: enough for the cache's own validation. */
function pngBytes(tag = 0): Uint8Array {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(2, 16);
  bytes.writeUInt32BE(3, 20);
  bytes.writeUInt8(tag, 24);
  return bytes;
}

function writeRow(subjectId: string, posterPath: string): string {
  const catalogKey = app.core.catalogKeyOf("movie", "feature", subjectId);
  app.core.writeSubjectMetadata({
    catalogKey,
    mediaType: "movie",
    subjectKind: "feature",
    subjectId,
    name: `Film ${subjectId}`,
    sortName: null,
    year: 2026,
    overview: null,
    provider: "tmdb",
    providerId: subjectId,
    poster: { kind: "provider", provider: "tmdb", path: posterPath, size: "w342", source: "tmdb" },
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: { name: "tmdb" },
    state: "online",
    fetchedAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  });
  return catalogKey;
}

function posterUrl(catalogKey: string): string {
  return `${app.base}/api/artwork/${encodeURIComponent(catalogKey)}/poster`;
}

before(async () => {
  app = await startE2eApp({
    env: {
      FREEBOOTARR_ARTWORK_DIR: artworkDir,
      FREEBOOTARR_CONTACT_URL: "",
      FREEBOOTARR_TMDB_API_KEY: "",
    },
  });
  stubProvider((url) =>
    new Response(pngBytes(url.length % 200), {
      status: 200,
      headers: { "content-type": "image/png" },
    }),
  );
});

after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  fs.rmSync(artworkDir, { recursive: true, force: true });
});

test("a poster is fetched once, then served from disk with the network gone", async () => {
  const key = writeRow("101", "/film-101.jpg");

  const first = await realFetch(posterUrl(key));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "image/png");
  assert.equal((await first.arrayBuffer()).byteLength, 33);
  assert.match(first.headers.get("cache-control") ?? "", /immutable/);

  const metas = fs.readdirSync(path.join(artworkDir, "meta"));
  assert.equal(metas.length, 1, "one sidecar records where the image came from");

  // The provider is gone; the page still has its poster.
  stubProvider(() => {
    throw new Error("the network is down");
  });
  const second = await realFetch(posterUrl(key));
  assert.equal(second.status, 200);
  assert.equal((await second.arrayBuffer()).byteLength, 33);
  stubProvider((url) =>
    new Response(pngBytes(url.length % 200), {
      status: 200,
      headers: { "content-type": "image/png" },
    }),
  );
});

test("the cache page reports size, freshness, the volume's space and the switch", async () => {
  const response = await callJson(app, "/api/artwork/cache");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const cache = response.body.cache;
  assert.equal(cache.dir, artworkDir);
  assert.equal(cache.enabled, true);
  assert.equal(cache.writable, true);
  assert.ok(cache.images >= 1);
  assert.ok(cache.bytes > 0);
  assert.ok(cache.freeBytes > 0);
  assert.ok(cache.totalBytes > 0);
  assert.ok(cache.maxTotalBytes >= cache.bytes);
  assert.match(cache.newestFetchedAt, /^\d{4}-\d\d-\d\dT/);
});

test("a backfill previews, then fetches only what is missing", async () => {
  writeRow("102", "/film-102.jpg");

  const preview = await postJson(app, "/api/artwork/cache/fetch", { dryRun: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.requested, 1);
  assert.equal(preview.body.fetched, 0);

  const applied = await postJson(app, "/api/artwork/cache/fetch", { dryRun: false });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.fetched, 1);
  assert.equal(applied.body.failed, 0);
  assert.ok(applied.body.bytes > 0);
  assert.equal(fs.readdirSync(path.join(artworkDir, "meta")).length, 2, "one sidecar per title");

  const again = await postJson(app, "/api/artwork/cache/fetch", { dryRun: false });
  assert.equal(again.body.requested, 0, "a second run has nothing missing");
});

test("a prune previews and never removes artwork the catalog references", async () => {
  const preview = await postJson(app, "/api/artwork/cache/prune", {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.removed, 0);
  assert.ok(preview.body.keptReferenced >= 2);

  const applied = await postJson(app, "/api/artwork/cache/prune", { dryRun: false });
  assert.equal(applied.body.dryRun, false);
  assert.equal(applied.body.removed, 0);
  assert.equal(fs.readdirSync(path.join(artworkDir, "meta")).length >= 2, true);
});

test("a non-boolean dryRun is refused instead of applying", async () => {
  const fetch = await postJson(app, "/api/artwork/cache/fetch", { dryRun: "false" });
  assert.equal(fetch.status, 400, JSON.stringify(fetch.body));
  assert.match(fetch.body.error.message, /dryRun must be a boolean/);
  const prune = await postJson(app, "/api/artwork/cache/prune", { dryRun: 0 });
  assert.equal(prune.status, 400, JSON.stringify(prune.body));
  assert.match(prune.body.error.message, /dryRun must be a boolean/);
});

test("the artwork switch off keeps the provider redirect", async () => {
  writeRow("103", "/film-103.jpg");
  const off = await patchJson(app, "/api/settings", {
    updates: [{ key: "artwork.enabled", value: false, note: "test" }],
  });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  try {
    const key = app.core.catalogKeyOf("movie", "feature", "103");
    const response = await realFetch(posterUrl(key), { redirect: "manual" });
    assert.equal(response.status, 302, "a disabled cache is the old behaviour");
    assert.match(response.headers.get("location") ?? "", /^https:\/\/image\.tmdb\.org\//);
  } finally {
    const on = await patchJson(app, "/api/settings", {
      updates: [{ key: "artwork.enabled", value: true, note: "test" }],
    });
    assert.equal(on.status, 200);
  }
});
