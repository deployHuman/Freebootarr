/**
 * Bounded-behaviour tests: what a cache is allowed to keep, how much of a
 * response is allowed to become objects, and how long one provider may park
 * the queue.
 *
 * Each case is written against a small local server rather than a mock of the
 * transport, because the bound is only real if it survives the parsing step
 * that turns bytes into rows.
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { RETRY_AFTER_CEILING_MS } from "../src/http/index.js";
import { SerialThrottle, type ThrottleClock } from "../src/http/throttle.js";
import { MusicBrainzProvider, type MusicBrainzOptions } from "../src/metadata/index.js";

const FIXED_NOW = Date.UTC(2026, 11, 4, 19, 0, 0);

interface FakeProvider {
  readonly baseUrl: string;
  readonly requests: URL[];
  close(): Promise<void>;
}

/** Loopback only: the test never leaves the machine. */
async function startFakeProvider(respond: (url: URL) => unknown): Promise<FakeProvider> {
  const requests: URL[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push(url);
    let body: string;
    try {
      body = JSON.stringify(respond(url));
    } catch (error) {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: String(error) }));
      return;
    }
    response.statusCode = 200;
    response.setHeader("content-type", "application/json");
    response.end(body);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the fake provider did not bind a port");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}/ws/2`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function buildProvider(
  baseUrl: string,
  overrides: Partial<MusicBrainzOptions> = {},
): MusicBrainzProvider {
  return new MusicBrainzProvider({
    userAgent: "Freebootarr-test/0.1",
    baseUrl,
    throttle: { intervalMs: 0 },
    now: () => FIXED_NOW,
    ...overrides,
  });
}

function artistPayload(id: string, filler: number): Record<string, unknown> {
  return {
    id,
    name: `Artist ${id}`,
    // `disambiguation` is carried into the flattened view, so the size is real
    // work the cache is holding, not a field that parsing throws away.
    disambiguation: "x".repeat(filler),
    aliases: [],
  };
}

test("a search keeps only the rows the caller asked for", async (t) => {
  const provider = await startFakeProvider(() => ({
    artists: Array.from({ length: 5_000 }, (_value, index) => ({
      id: `artist-${index}`,
      name: `Artist ${index}`,
      score: 50,
    })),
  }));
  t.after(() => provider.close());

  const musicbrainz = buildProvider(provider.baseUrl);
  const candidates = await musicbrainz.search("artist", { title: "Artist", limit: 3 });

  assert.equal(provider.requests.length, 1);
  assert.equal(provider.requests[0]?.searchParams.get("limit"), "3");
  assert.equal(candidates.length, 3, "a provider cannot turn one answer into 5000 objects");
  assert.deepEqual(
    candidates.map((candidate) => candidate.providerId),
    ["artist-0", "artist-1", "artist-2"],
  );
});

test("a provider that answers fewer rows than asked is not padded", async (t) => {
  const provider = await startFakeProvider(() => ({
    artists: [{ id: "only-one", name: "Only One", score: 90 }],
  }));
  t.after(() => provider.close());

  const musicbrainz = buildProvider(provider.baseUrl);
  const candidates = await musicbrainz.search("artist", { title: "Only", limit: 10 });
  assert.equal(candidates.length, 1);
});

test("the payload cache evicts its oldest entry when the byte budget is reached", async (t) => {
  const provider = await startFakeProvider((url) => {
    const id = url.pathname.split("/").at(-1) ?? "unknown";
    return artistPayload(id, 4_000);
  });
  t.after(() => provider.close());

  const musicbrainz = buildProvider(provider.baseUrl, { cacheMaxBytes: 9_000 });
  const lookup = (id: string) =>
    musicbrainz.lookup({ provider: "musicbrainz", providerId: id, kind: "artist" });

  await lookup("artist-a");
  await lookup("artist-b");
  await lookup("artist-c");
  assert.equal(provider.requests.length, 3, "three lookups are three requests");

  await lookup("artist-c");
  assert.equal(provider.requests.length, 3, "the newest entry is still a hit");

  await lookup("artist-a");
  assert.equal(
    provider.requests.length,
    4,
    "the byte budget evicted artist-a even though the entry count allowed it",
  );
});

test("a payload larger than the whole budget is served but never kept", async (t) => {
  const provider = await startFakeProvider((url) => {
    const id = url.pathname.split("/").at(-1) ?? "unknown";
    return artistPayload(id, 8_000);
  });
  t.after(() => provider.close());

  const musicbrainz = buildProvider(provider.baseUrl, { cacheMaxBytes: 1_000 });
  const subject = { provider: "musicbrainz", providerId: "artist-huge", kind: "artist" } as const;

  await musicbrainz.lookup(subject);
  await musicbrainz.lookup(subject);

  assert.equal(
    provider.requests.length,
    2,
    "an over-budget payload must not be held: it would evict everything for one entry",
  );
});

class RecordingClock implements ThrottleClock {
  private current = 0;
  readonly sleeps: number[] = [];

  now(): number {
    return this.current;
  }

  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.current += Math.max(0, ms);
  }
}

test("a provider's Retry-After cannot park the queue beyond the ceiling", async () => {
  const clock = new RecordingClock();
  const throttle = new SerialThrottle({ intervalMs: 0, clock });

  throttle.defer(365 * 24 * 60 * 60 * 1_000);
  const startedAt = await throttle.run(async () => clock.now());

  assert.ok(
    startedAt <= RETRY_AFTER_CEILING_MS,
    `the queue started after ${startedAt} ms; the ceiling is ${RETRY_AFTER_CEILING_MS} ms`,
  );
  assert.ok(clock.sleeps.length > 0, "the defer must still be obeyed, only shortened");
  assert.ok(
    clock.sleeps.every((ms) => ms <= RETRY_AFTER_CEILING_MS),
    "no single wait may exceed the ceiling",
  );
});

test("a defer inside the ceiling is obeyed to the millisecond", async () => {
  const clock = new RecordingClock();
  const throttle = new SerialThrottle({ intervalMs: 0, clock });

  throttle.defer(2_000);
  const startedAt = await throttle.run(async () => clock.now());
  assert.equal(startedAt, 2_000);
});
