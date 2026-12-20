/**
 * The capability snapshot outlives the process.
 *
 * Each test runs against the real `indexer_caps` table in a temporary state
 * directory, because the point of the group is the SQL round trip: a second
 * `CapsCache` instance is the closest thing a test has to a restart.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closeDb, db } from "../src/db.js";
import { migrate } from "../src/migrations.js";
import {
  CapsCache,
  capsCacheKey,
  indexerCapsCache,
  resetIndexerCapsCache,
  type IndexerCapsDocument,
} from "../src/indexers/caps-cache.js";
import { indexerCapabilities } from "../src/indexers/types.js";
import { SqlCapsStore } from "../src/persist/caps.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-caps-persist-"));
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
  new SqlCapsStore().clear();
});

const KEY = capsCacheKey("fixture", "https://tracker.test/api");

function capsDocument(ids: readonly number[]): IndexerCapsDocument {
  return {
    capabilities: indexerCapabilities({
      modes: { search: true, tv: true, movie: false, music: false },
      parameters: ["q", "season"],
      limits: { max: 100, default: 50 },
      categories: ids,
      pagination: "offset",
    }),
    declared: new Set(ids),
  };
}

interface CapsRow {
  indexer_id: string;
  endpoint: string;
  document_json: string;
  fetched_at: number;
  last_error: string | null;
}

function rowFor(key: string): CapsRow | undefined {
  return db()
    .prepare(
      "SELECT indexer_id, endpoint, document_json, fetched_at, last_error " +
        "FROM indexer_caps WHERE cache_key = ?",
    )
    .get(key) as CapsRow | undefined;
}

function rowCount(): number {
  const row = db().prepare("SELECT COUNT(*) AS count FROM indexer_caps").get() as {
    count: number;
  };
  return Number(row.count);
}

test("an empty cache serves a stored document as stale without loading", async () => {
  const writer = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  await writer.refresh(KEY, { now: 1_000, load: async () => capsDocument([2000, 5000]) });

  const reader = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  let loads = 0;
  const read = await reader.get(KEY, {
    now: 2_000,
    ttlMs: 60_000,
    load: async () => {
      loads += 1;
      throw new Error("a stored document must answer before the network");
    },
  });

  assert.equal(loads, 0, "a cold miss over a stored document must not call load()");
  assert.equal(read.stale, true, "the previous process's answer is never fresh");
  assert.equal(read.fetchedAt, 1_000, "the timestamp is the one the document was fetched at");
  assert.match(read.lastError ?? "", /restored from the previous process/);
  assert.deepEqual([...read.value.declared].sort((a, b) => a - b), [2000, 5000]);

  const again = await reader.get(KEY, {
    now: 3_000,
    ttlMs: 60_000,
    load: async () => {
      loads += 1;
      throw new Error("a restored document stays stale until a load succeeds");
    },
  });
  assert.equal(loads, 0, "a restored entry is still a cold entry");
  assert.equal(again.stale, true, "a restored document is never reported as fresh");
});

test("a successful load writes the row and a second instance reads it back", async () => {
  const first = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  const read = await first.get(KEY, {
    now: 1_000,
    ttlMs: 60_000,
    load: async () => capsDocument([5000, 2000, 2040]),
  });
  assert.equal(read.stale, false);

  const row = rowFor(KEY);
  assert.ok(row, "a successful load must write a row");
  assert.equal(row.indexer_id, "fixture");
  assert.equal(row.endpoint, "https://tracker.test/api");
  assert.equal(row.fetched_at, 1_000);
  assert.equal(row.last_error, null);
  assert.ok(
    Array.isArray((JSON.parse(row.document_json) as { declared: unknown }).declared),
    "the declared set is serialized as an array",
  );

  const second = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  const restored = await second.get(KEY, {
    now: 2_000,
    ttlMs: 60_000,
    load: async () => {
      throw new Error("must not load");
    },
  });

  assert.equal(restored.stale, true);
  assert.equal(restored.fetchedAt, 1_000);
  assert.deepEqual([...restored.value.declared].sort((a, b) => a - b), [2000, 2040, 5000]);
  assert.ok(restored.value.declared instanceof Set, "declared is rebuilt as a Set");
  assert.deepEqual(restored.value.capabilities.categories, [2000, 2040, 5000]);
  assert.equal(restored.value.capabilities.pagination, "offset");
});

test("a failing refresh still serves the stored document and reports the new error", async () => {
  const writer = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  await writer.refresh(KEY, { now: 1_000, load: async () => capsDocument([5000]) });

  const cache = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  const restored = await cache.get(KEY, {
    now: 2_000,
    ttlMs: 60_000,
    load: async () => {
      throw new Error("must not load");
    },
  });
  assert.equal(restored.stale, true);

  const failed = await cache.get(KEY, {
    now: 3_000,
    ttlMs: 0,
    load: async () => {
      throw new Error("caps endpoint answered 503");
    },
  });

  assert.equal(failed.stale, true);
  assert.equal(failed.fetchedAt, 1_000, "a failed refresh does not move the good timestamp");
  assert.match(failed.lastError ?? "", /answered 503/);
  assert.deepEqual([...failed.value.declared], [5000]);
});

test("a corrupt document is discarded, load() runs and the snapshot is replaced", async () => {
  db()
    .prepare(
      "INSERT INTO indexer_caps " +
        "(cache_key, indexer_id, endpoint, document_json, fetched_at_ms, last_error) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      KEY,
      "fixture",
      "https://tracker.test/api",
      JSON.stringify({ capabilities: { modes: "not-an-object" }, declared: [5000] }),
      1_000,
      null,
    );

  const cache = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  let loads = 0;
  const read = await cache.get(KEY, {
    now: 5_000,
    ttlMs: 60_000,
    load: async () => {
      loads += 1;
      return capsDocument([2000, 5000]);
    },
  });

  assert.equal(loads, 1, "an unreadable row must not suppress the real fetch");
  assert.equal(read.stale, false);
  assert.deepEqual([...read.value.declared].sort((a, b) => a - b), [2000, 5000]);

  const row = rowFor(KEY);
  assert.ok(row);
  assert.equal(row.fetched_at, 5_000, "the good load replaces the corrupt row");
  const stored = new SqlCapsStore().read(KEY);
  assert.ok(stored !== null, "the good load is stored");
  assert.deepEqual([...stored.value.declared].sort((a, b) => a - b), [2000, 5000]);
});

test("a successful refresh replaces the row and moves fetchedAt forward", async () => {
  const cache = new CapsCache<IndexerCapsDocument>(new SqlCapsStore());
  await cache.refresh(KEY, { now: 1_000, load: async () => capsDocument([5000]) });
  await cache.refresh(KEY, { now: 9_000, load: async () => capsDocument([2000, 5000]) });

  assert.equal(rowCount(), 1, "the upsert keeps one row per cache key");
  const row = rowFor(KEY);
  assert.ok(row);
  assert.equal(row.fetched_at, 9_000);

  const stored = new SqlCapsStore().read(KEY);
  assert.ok(stored);
  assert.equal(stored.fetchedAt, 9_000);
  assert.deepEqual([...stored.value.declared].sort((a, b) => a - b), [2000, 5000]);
});

test("the process cache persists by default and reset clears memory and the table", async () => {
  const cache = indexerCapsCache();
  const read = await cache.refresh(KEY, {
    now: 7_000,
    load: async () => capsDocument([2040]),
  });
  assert.equal(read.stale, false);
  assert.equal(rowCount(), 1, "the default cache is wired to the SQL store");

  resetIndexerCapsCache();
  assert.equal(rowCount(), 0, "reset drops the durable row as well as the memory entry");

  let loads = 0;
  const again = await cache.get(KEY, {
    now: 8_000,
    ttlMs: 60_000,
    load: async () => {
      loads += 1;
      return capsDocument([2040]);
    },
  });
  assert.equal(loads, 1, "after reset the cache is cold and must load again");
  assert.equal(again.stale, false);
});
