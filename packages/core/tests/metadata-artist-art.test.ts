/**
 * The portrait adapter: exact-name matching, safe URLs and a bounded cache.
 *
 * The interesting rules are pure, so most of this drives `parseArtistImages`
 * directly; the lookup cases prove one request is made per query and a failure
 * is an empty answer rather than an error the picker has to carry.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ArtistArtLookup,
  parseArtistImages,
  type ArtistArtOptions,
} from "../src/metadata/index.js";

function picture(name: string, url: string, extra: Record<string, unknown> = {}) {
  return { name, picture_medium: url, ...extra };
}

const CDN = "https://cdn-images.dzcdn.net/images/artist/abc/250x250-000000-80-0-0.jpg";

test("an exact name maps to its picture and a repeated name with two faces is dropped", () => {
  const images = parseArtistImages({
    data: [
      picture("Linkin Park", CDN),
      picture("Linkin Park", "https://cdn-images.dzcdn.net/images/artist/other/250x250-000000-80-0-0.jpg"),
      picture("Opeth", "https://cdn-images.dzcdn.net/images/artist/opeth/250x250-000000-80-0-0.jpg"),
      picture("Opeth", "https://cdn-images.dzcdn.net/images/artist/opeth/250x250-000000-80-0-0.jpg"),
    ],
  });
  assert.deepEqual(images, [
    { name: "Opeth", url: "https://cdn-images.dzcdn.net/images/artist/opeth/250x250-000000-80-0-0.jpg" },
  ]);
});

test("only an https URL on the image CDN is allowed into an img src", () => {
  const images = parseArtistImages({
    data: [
      picture("Plain HTTP", "http://cdn-images.dzcdn.net/images/artist/a.jpg"),
      picture("Another Host", "https://evil.example/images/a.jpg"),
      picture("Subdomain", "https://evil.cdn-images.dzcdn.net/a.jpg"),
      picture("Legacy CDN", "https://e-cdns-images.dzcdn.net/images/artist/a.jpg"),
    ],
  });
  assert.deepEqual(images, [
    { name: "Legacy CDN", url: "https://e-cdns-images.dzcdn.net/images/artist/a.jpg" },
  ]);
});

test("a malformed answer is an empty list, not a parse error", () => {
  assert.deepEqual(parseArtistImages(null), []);
  assert.deepEqual(parseArtistImages({ data: "nope" }), []);
  assert.deepEqual(parseArtistImages({ data: [null, 3, { name: 5 }] }), []);
});

function fakeFetch(body: unknown, calls: URL[]): typeof globalThis.fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

function build(calls: URL[], body: unknown, options: ArtistArtOptions = {}): ArtistArtLookup {
  return new ArtistArtLookup({
    baseUrl: "https://api.deezer.example",
    fetch: fakeFetch(body, calls),
    intervalMs: 0,
    ...options,
  });
}

test("one query is one request and the second read is cached", async () => {
  const calls: URL[] = [];
  const art = build(calls, { data: [picture("Linkin Park", CDN)] });

  const first = await art.images(" Linkin Park ");
  const second = await art.images("linkin park");

  assert.deepEqual(first, [{ name: "Linkin Park", url: CDN }]);
  assert.deepEqual(second, first, "the cache key folds case and trims");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.pathname, "/search/artist");
  assert.equal(calls[0]?.searchParams.get("q"), "Linkin Park");
});

test("a provider failure answers an empty list and is not cached", async () => {
  let attempts = 0;
  const art = new ArtistArtLookup({
    baseUrl: "https://api.deezer.example",
    intervalMs: 0,
    fetch: (async () => {
      attempts += 1;
      // A 404 is not retried by the shared client, so the count is exactly one
      // attempt per call and the assertion stays about the cache.
      return new Response("missing", { status: 404 });
    }),
  });

  assert.deepEqual(await art.images("Opeth"), []);
  assert.deepEqual(await art.images("Opeth"), []);
  assert.equal(attempts, 2, "a failure is retried, not remembered for a day");
});

test("an empty query is answered without a request", async () => {
  const calls: URL[] = [];
  const art = build(calls, { data: [] });
  assert.deepEqual(await art.images("   "), []);
  assert.equal(calls.length, 0);
});
