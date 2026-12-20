/**
 * The persistent payload cache store, against the real table in a temporary
 * state directory. A second `PayloadCache` instance over the same store is the
 * closest thing a test has to a restarted process.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closeDb, db } from "../src/db.js";
import { migrate } from "../src/migrations.js";
import { PayloadCache } from "../src/metadata/cache.js";
import {
  forgetMetadataPayload,
  metadataPayloadCacheStats,
  metadataPayloadCacheStore,
  pruneMetadataPayloadCache,
  readMetadataPayload,
  writeMetadataPayload,
} from "../src/persist/metadata-payload-cache.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-payload-cache-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

before(() => {
  migrate();
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

beforeEach(() => {
  db().prepare("DELETE FROM metadata_payload_cache").run();
});

const ENTRY = {
  payload: { id: "release-1", title: "Album" },
  fetchedAtMs: 1_000,
  expiresAtMs: 61_000,
  bytes: 64,
};

test("a stored payload round-trips through the table", () => {
  writeMetadataPayload("musicbrainz", "release/release-1?inc=media", ENTRY);
  const read = readMetadataPayload("musicbrainz", "release/release-1?inc=media");
  assert.deepEqual(read, ENTRY);
  assert.equal(readMetadataPayload("musicbrainz", "missing"), null);
  assert.equal(readMetadataPayload("", "key"), null);

  forgetMetadataPayload("musicbrainz", "release/release-1?inc=media");
  assert.equal(readMetadataPayload("musicbrainz", "release/release-1?inc=media"), null);
});

test("a second cache instance serves the stored payload and stale keeps the fetch time", () => {
  let now = 10_000;
  const cache = (): PayloadCache =>
    new PayloadCache({
      ttlMs: 5_000,
      maxEntries: 50,
      maxBytes: 1_000_000,
      store: metadataPayloadCacheStore(),
      provider: "musicbrainz",
      staleMaxAgeMs: 60_000,
      now: () => now,
    });

  const writer = cache();
  writer.write("artist/a", ENTRY.payload, now);
  assert.equal(writer.read("artist/a")?.fetchedAtMs, now);

  const restarted = cache();
  const fresh = restarted.read("artist/a");
  assert.deepEqual(fresh?.payload, ENTRY.payload);
  assert.equal(fresh?.fetchedAtMs, 10_000);

  now += 5_001;
  assert.equal(restarted.read("artist/a"), null, "the ttl is still the ttl");
  const stale = restarted.readStale("artist/a");
  assert.equal(stale?.fetchedAtMs, 10_000, "stale keeps the original fetch time");

  now += 60_000;
  assert.equal(restarted.readStale("artist/a"), null, "stale-older-than-the-grace is not served");

  restarted.forget("artist/a");
  assert.equal(readMetadataPayload("musicbrainz", "artist/a"), null);
});

test("pruning drops rows past the stale age and evicts oldest-fetched over the ceilings", () => {
  writeMetadataPayload("musicbrainz", "a", { ...ENTRY, fetchedAtMs: 1_000, expiresAtMs: 2_000 });
  writeMetadataPayload("musicbrainz", "b", { ...ENTRY, fetchedAtMs: 5_000, expiresAtMs: 6_000 });
  writeMetadataPayload("musicbrainz", "c", { ...ENTRY, fetchedAtMs: 9_000, expiresAtMs: 10_000 });
  writeMetadataPayload("tmb", "other", { ...ENTRY, fetchedAtMs: 1_000, expiresAtMs: 2_000 });

  const removed = pruneMetadataPayloadCache("musicbrainz", {
    now: 20_000,
    maxEntries: 1,
    maxBytes: 1_000,
    staleMaxAgeMs: 100_000,
  });
  assert.equal(removed, 2, "the two oldest-fetched rows go, the provider's newest stays");
  assert.equal(readMetadataPayload("musicbrainz", "c")?.fetchedAtMs, 9_000);
  assert.equal(readMetadataPayload("tmb", "other")?.fetchedAtMs, 1_000, "another provider is untouched");

  const expired = pruneMetadataPayloadCache("musicbrainz", {
    now: 200_000,
    maxEntries: 10,
    maxBytes: 1_000,
    staleMaxAgeMs: 10_000,
  });
  assert.equal(expired, 1, "a row older than staleMaxAge is deleted even under the ceilings");
  assert.equal(readMetadataPayload("musicbrainz", "c"), null);
});

test("stats count rows, bytes and expired entries per provider", () => {
  writeMetadataPayload("musicbrainz", "fresh", { ...ENTRY, fetchedAtMs: 10_000, expiresAtMs: 20_000, bytes: 100 });
  writeMetadataPayload("musicbrainz", "old", { ...ENTRY, fetchedAtMs: 1_000, expiresAtMs: 2_000, bytes: 40 });
  writeMetadataPayload("tmdb", "m", { ...ENTRY, fetchedAtMs: 5_000, expiresAtMs: 50_000, bytes: 7 });

  const stats = metadataPayloadCacheStats(10_000);
  assert.deepEqual(
    stats.map((row) => row.provider),
    ["musicbrainz", "tmdb"],
  );
  const music = stats[0];
  assert.ok(music);
  assert.equal(music.entries, 2);
  assert.equal(music.bytes, 140);
  assert.equal(music.expired, 1);
  assert.equal(music.oldestFetchedAt, new Date(1_000).toISOString());
  assert.equal(music.newestFetchedAt, new Date(10_000).toISOString());
});

test("a store failure never fails the cache caller", () => {
  const cache = new PayloadCache({
    ttlMs: 5_000,
    maxEntries: 10,
    maxBytes: 1_000,
    provider: "musicbrainz",
    store: {
      read: () => {
        throw new Error("disk gone");
      },
      write: () => {
        throw new Error("disk gone");
      },
      forget: () => {
        throw new Error("disk gone");
      },
      prune: () => {
        throw new Error("disk gone");
      },
    },
    now: () => 1_000,
  });

  assert.equal(cache.read("k"), null);
  assert.equal(cache.write("k", { id: "x" }, 1_000).fetchedAtMs, 1_000);
  assert.equal(cache.read("k")?.fetchedAtMs, 1_000, "the memory level still serves the newly written entry");
  assert.doesNotThrow(() => cache.forget("k"));
});
