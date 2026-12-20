import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

/**
 * The block store needs a database, so this file opens one the same way the other
 * persistence specs do: a temporary state directory and the process connection.
 * A fresh directory per test keeps the rows independent without a reset call.
 */
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-blocks-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

const { CONFIG } = await import("../src/config/index.js");
const { blockReasonFor, defaultBlockMs } = await import("../src/persist/provider-blocks.js");
const { attributeRefusal, providerQueueFor, resetProviderQueues } = await import(
  "../src/provider-pacing.js"
);
const { listProviderBlocks, readProviderBlock, recordProviderBlock } = await import(
  "../src/persist/provider-blocks.js"
);

// The real runner: a temporary state directory and the process connection, the
// same way the decisions spec gets one.
const migrations = await import("../src/migrations.js");
migrations.migrate();

test("a block is readable until its instant, and absent after it", () => {
  const now = 1_000_000;
  recordProviderBlock({
    providerId: "musicbrainz",
    until: now + 60_000,
    reason: "throttled",
    status: 503,
    retryAfterMs: 60_000,
    now,
  });

  const inForce = readProviderBlock("musicbrainz", now + 1);
  assert.ok(inForce !== null, "a block in the future is in force");
  assert.equal(inForce.reason, "throttled");
  assert.equal(inForce.retryAfterMs, 60_000);

  assert.equal(
    readProviderBlock("musicbrainz", now + 60_001),
    null,
    "an expired block reads as absent rather than being deleted by a read",
  );
});

test("a second, shorter block cannot shorten the wait the first one earned", () => {
  const now = 2_000_000;
  recordProviderBlock({ providerId: "short", until: now + 600_000, reason: "blocked", status: 403, now });
  recordProviderBlock({ providerId: "short", until: now + 1_000, reason: "throttled", status: 429, now });

  const block = readProviderBlock("short", now + 1);
  assert.ok(block !== null);
  assert.equal(block.until, now + 600_000, "the longer instant wins");
  assert.equal(block.reason, "blocked", "the reason travels with the instant that won");
});

test("a later, longer block replaces the reason with its own", () => {
  const now = 3_000_000;
  recordProviderBlock({ providerId: "longer", until: now + 1_000, reason: "degraded", status: 500, now });
  recordProviderBlock({ providerId: "longer", until: now + 900_000, reason: "blocked", status: 403, now });

  const block = readProviderBlock("longer", now + 2);
  assert.ok(block !== null);
  assert.equal(block.reason, "blocked");
  assert.equal(block.until, now + 900_000);
});

test("the three shapes of refusal are told apart, because they need different answers", () => {
  // A header is an instruction: we asked too often and were told how long.
  assert.equal(blockReasonFor({ kind: "rate-limited", status: 429, retryAfterMs: 60_000 }), "throttled");
  assert.equal(blockReasonFor({ kind: "unavailable", status: 503, retryAfterMs: 30_000 }), "throttled");

  // A 5xx with no header is an outage: our own backoff, and not our fault.
  assert.equal(blockReasonFor({ kind: "unavailable", status: 503, retryAfterMs: null }), "degraded");
  assert.equal(blockReasonFor({ kind: "unavailable", status: 502, retryAfterMs: null }), "degraded");

  // An outright refusal is the shape of an address ban: retrying lengthens it.
  assert.equal(blockReasonFor({ kind: "unavailable", status: 403, retryAfterMs: null }), "blocked");
  assert.equal(blockReasonFor({ kind: "rate-limited", status: 429, retryAfterMs: null }), "blocked");

  // A wait cannot fix a credential problem or a missing entity.
  assert.equal(blockReasonFor({ kind: "auth", status: 401, retryAfterMs: null }), null);
  assert.equal(blockReasonFor({ kind: "missing", status: 404, retryAfterMs: null }), null);
  assert.equal(blockReasonFor({ kind: "unsupported", status: 400, retryAfterMs: null }), null);
});

test("a block without a header lasts our own backoff, not a day", () => {
  assert.equal(defaultBlockMs("degraded"), CONFIG.provider.degradedBlockMs.default);
  assert.equal(defaultBlockMs("blocked"), CONFIG.provider.blockedBlockMs.default);
  assert.ok(
    defaultBlockMs("blocked") > defaultBlockMs("degraded"),
    "an outright refusal is left alone longer than an outage",
  );
});

test("attribution records the block and returns it, and nothing for a 'missing'", () => {
  const now = 4_000_000;
  const block = attributeRefusal(
    "attributed",
    { kind: "unavailable", status: 503, retryAfterMs: 45_000 },
    now,
  );
  assert.ok(block !== null);
  assert.equal(block.reason, "throttled");
  assert.equal(block.until, now + 45_000, "the provider's own number is used when it sent one");

  assert.equal(
    attributeRefusal("attributed", { kind: "missing", status: 404, retryAfterMs: null }, now),
    null,
    "a 404 is a fact, not a block",
  );
});

test("the listing only shows blocks still in force", () => {
  const now = 5_000_000;
  recordProviderBlock({ providerId: "listed-yes", until: now + 60_000, reason: "throttled", now });
  recordProviderBlock({ providerId: "listed-no", until: now - 60_000, reason: "throttled", now });

  const live = listProviderBlocks(now).map((block) => block.providerId);
  assert.ok(live.includes("listed-yes"));
  assert.equal(live.includes("listed-no"), false);
});

test("one queue per host, shared by every caller that reaches it", () => {
  resetProviderQueues();
  const first = providerQueueFor("https://musicbrainz.org/ws/2", { intervalMs: 2_000 });
  const second = providerQueueFor("https://musicbrainz.org/ws/2/genres", { intervalMs: 9_000 });

  assert.equal(first, second, "the same host is the same queue, whichever path was named");
  assert.equal(second.interval, 2_000, "the first caller's pace is the host's pace");

  const other = providerQueueFor("https://example.invalid/ws/2", { intervalMs: 500 });
  assert.notEqual(other, first, "a different host is a different queue");
  resetProviderQueues();
});
