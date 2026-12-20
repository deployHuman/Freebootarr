import assert from "node:assert/strict";
import test from "node:test";

import { CoverArtArchive } from "../src/metadata/cover-art.js";

const releaseId = "33333333-3333-3333-3333-333333333333";

test("a front-cover redirect is a positive answer and is cached", async () => {
  let calls = 0;
  const archive = new CoverArtArchive({
    intervalMs: 0,
    fetch: async () => {
      calls += 1;
      return new Response(null, {
        status: 307,
        headers: { location: "https://archive.example/front.jpg" },
      });
    },
  });
  assert.equal(await archive.hasFront(releaseId), true);
  assert.equal(await archive.hasFront(releaseId), true);
  assert.equal(calls, 1, "the answer is cached");
});

test("a missing front cover is absent, not an error", async () => {
  const archive = new CoverArtArchive({
    intervalMs: 0,
    fetch: async () => new Response(null, { status: 404 }),
  });
  assert.equal(await archive.hasFront(releaseId), false);
});

test("the answer cache is bounded and evicts the oldest entry", async () => {
  let calls = 0;
  const archive = new CoverArtArchive({
    intervalMs: 0,
    cacheMaxEntries: 2,
    fetch: async () => {
      calls += 1;
      return new Response(null, {
        status: 307,
        headers: { location: "https://archive.example/front.jpg" },
      });
    },
  });
  const id = (index: number): string =>
    `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`;

  assert.equal(await archive.hasFront(id(1)), true);
  assert.equal(await archive.hasFront(id(2)), true);
  assert.equal(calls, 2);

  // A third distinct id evicts the oldest; a bare map with a TTL would have
  // kept all three for the life of the process.
  assert.equal(await archive.hasFront(id(3)), true);
  assert.equal(calls, 3);
  assert.equal(await archive.hasFront(id(1)), true);
  assert.equal(calls, 4, "the evicted id is asked again");
  assert.equal(await archive.hasFront(id(3)), true);
  assert.equal(calls, 4, "the newest answer is still cached");
});

test("a malformed release id never reaches the network", async () => {
  let calls = 0;
  const archive = new CoverArtArchive({
    intervalMs: 0,
    fetch: async () => {
      calls += 1;
      return new Response(null, { status: 307 });
    },
  });
  assert.equal(await archive.hasFront("not-a-release"), false);
  assert.equal(calls, 0);
});
