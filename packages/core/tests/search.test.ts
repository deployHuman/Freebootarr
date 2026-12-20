/**
 * Multi-indexer search: fan-out, dedupe, merge and the bounds around them.
 *
 * No network and no real waiting: fake indexers stand where adapters would,
 * and the clock is injected, so a deadline is a number a test advances rather
 * than a duration it sleeps through.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CONFIG,
  checkConfigValue,
  configDefaults,
} from "../src/config/index.js";
import {
  IndexerError,
  indexerCapabilities,
  release,
  TorznabIndexer,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerFetchLike,
  type IndexerSearchOptions,
  type Release,
  type SearchRequest,
} from "../src/indexers/index.js";
import { NOOP_LOGGER } from "../src/logs/root.js";
import type { Logger } from "../src/logs/logger.js";
import { searchAll, type SearchAllOptions, type SearchClock } from "../src/search/index.js";
import { at } from "./support-at.js";

const REQUEST: SearchRequest = { kind: "text", query: "show" };
const TITLE = "Show.S01E01.1080p.WEB-DL-GRP";
const HASH_UPPER = "AAAABBBBCCCCDDDDEEEEFFFF0000111122223333";
const HASH_LOWER = HASH_UPPER.toLowerCase();

function makeRelease(id: string, overrides: Partial<Release> = {}): Release {
  return release({
    id,
    title: TITLE,
    sizeBytes: 1_000,
    publishedAt: "2026-01-01T00:00:00.000Z",
    categories: [5000],
    indexerCategories: ["TV/HD"],
    downloadUrl: `https://indexer.invalid/dl/${id}`,
    infoUrl: null,
    guid: id,
    protocol: "torrent",
    seeders: 10,
    peers: null,
    magnetUri: null,
    infoHash: null,
    ...overrides,
  });
}

class FakeIndexer implements Indexer {
  readonly protocol = "torrent" as const;
  readonly privacy = "public" as const;
  /** Every signal the port was handed, so an abort can be observed. */
  readonly signals: (AbortSignal | undefined)[] = [];
  readonly id: string;
  readonly name: string;
  private readonly answer: () => Promise<readonly Release[]>;

  constructor(
    id: string,
    answer: () => Promise<readonly Release[]>,
    name: string = id.toUpperCase(),
  ) {
    this.id = id;
    this.answer = answer;
    this.name = name;
  }

  capabilities(): Promise<IndexerCapabilities> {
    return Promise.resolve(
      indexerCapabilities({
        modes: { search: true, tv: true, movie: true, music: true },
        parameters: ["q"],
        limits: { max: 100, default: 50 },
        categories: [2000, 5000],
      }),
    );
  }

  search(_request: SearchRequest, options?: IndexerSearchOptions): Promise<readonly Release[]> {
    this.signals.push(options?.signal);
    return this.answer();
  }

  resolve(): Promise<DownloadPayload> {
    return Promise.reject(new Error("the fake never resolves a link"));
  }

  test(): Promise<void> {
    return Promise.resolve();
  }
}

function serving(id: string, releases: readonly Release[]): FakeIndexer {
  return new FakeIndexer(id, () => Promise.resolve(releases));
}

/** Time stands still and nothing fires: enough for every test but the bounds. */
function frozenClock(): SearchClock {
  return { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined };
}

function options(overrides: Partial<SearchAllOptions> = {}): SearchAllOptions {
  return { logger: NOOP_LOGGER, clock: frozenClock(), ...overrides };
}

interface FakeTimer {
  readonly at: number;
  readonly callback: () => void;
}

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, FakeTimer>();

  return {
    now: () => now,
    setTimeout(callback: () => void, ms: number): unknown {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle: unknown): void {
      timers.delete(handle as number);
    },
    advance(ms: number): void {
      now += ms;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0]);
      for (const [id, timer] of due) {
        timers.delete(id);
        timer.callback();
      }
    },
    pending: () => timers.size,
  };
}

interface RecordedLine {
  readonly level: string;
  readonly message: string;
  readonly context: Record<string, unknown> | undefined;
}

function recordingLogger(): { logger: Logger; lines: RecordedLine[] } {
  const lines: RecordedLine[] = [];
  const record =
    (level: string) =>
    (message: string, context?: Record<string, unknown>): void => {
      lines.push({ level, message, context });
    };

  const logger: Logger = {
    module: "test.search",
    trace: record("trace"),
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    fatal: record("fatal"),
    child: () => logger,
    logError: (_error, message, context) => {
      lines.push({ level: "error", message, context });
    },
  };

  return { logger, lines };
}

function deferredAnswer(): {
  promise: Promise<readonly Release[]>;
  settle: (releases: readonly Release[]) => void;
} {
  let settle: (releases: readonly Release[]) => void = () => undefined;
  const promise = new Promise<readonly Release[]>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await tick();
  }
  throw new Error("the condition was never reached");
}

/** A caps document whose only search mode is text with a term. */
const SEARCH_CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="Slow" url="http://slow.test/"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams="q"/>
    <tv-search available="no" supportedParams="q"/>
    <movie-search available="no" supportedParams="q"/>
    <music-search available="no" supportedParams="q"/>
  </searching>
  <categories><category id="5000" name="TV"/></categories>
</caps>`;

test("an indexer that answers with an unbounded list cannot hang the merge", async () => {
  // No info-hash, so every one of these is parsed for the fingerprint tier: the
  // shape that turned one search into minutes of title parsing on a real
  // deployment.
  const flood = Array.from({ length: 30_000 }, (_, index) =>
    makeRelease(`flood-${index}`, { guid: `flood-${index}`, infoHash: null }),
  );

  const started = Date.now();
  const result = await searchAll([serving("flood", flood)], REQUEST, {
    ...options(),
    maxReleasesPerIndexer: 100,
  });
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 5_000, `the merge stays bounded (took ${elapsed} ms)`);
  const outcome = result.outcomes[0];
  assert.equal(outcome?.releaseCount, 30_000, "the outcome reports what the site actually sent");
  assert.equal(outcome?.droppedCount, 29_900, "and how much of it never reached the merge");
  // These share a title and a size, so the fingerprint tier collapses them into
  // one candidate offering a hundred sources — which is exactly why the merge
  // parses every release it is given.
  assert.equal(result.candidates[0]?.indexerCount, 100);
});

test("one torrent from three indexers is one candidate with three sources", async () => {
  const shared = makeRelease("one", {
    guid: "guid-one",
    infoHash: HASH_UPPER,
    seeders: 4,
  });
  const again = makeRelease("two", {
    guid: "guid-two",
    infoHash: `${HASH_LOWER} `,
    seeders: 11,
  });
  const third = makeRelease("three", {
    guid: "guid-three",
    infoHash: HASH_LOWER,
    seeders: 7,
  });

  const result = await searchAll(
    [
      serving("alpha", [shared, makeRelease("alpha-other", { infoHash: "1".repeat(40) })]),
      serving("beta", [again]),
      serving("gamma", [third]),
      serving("delta", [makeRelease("delta-other", { infoHash: "2".repeat(40) })]),
      serving("epsilon", [makeRelease("epsilon-other", { infoHash: "3".repeat(40) })]),
    ],
    REQUEST,
    options(),
  );

  assert.equal(result.candidates.length, 4);
  const merged = result.candidates.find((candidate) => candidate.indexerCount === 3);
  assert.ok(merged, "the shared torrent must be one candidate with three sources");
  assert.equal(merged.key.tier, "info-hash");
  assert.equal(merged.key.value, HASH_LOWER);
  assert.deepEqual(
    merged.sources.map((source) => source.indexerId),
    ["alpha", "beta", "gamma"],
  );
  assert.equal(
    merged.sources.find((source) => source.indexerId === "beta")?.seeders,
    11,
  );
  assert.equal(merged.origin.indexerId, "beta", "the most-seeded copy is the origin");
  assert.equal(merged.release.seeders, 11);
  assert.equal(merged.release.id, "beta:guid-two");
  assert.equal(result.outcomes.length, 5);
  assert.ok(result.outcomes.every((outcome) => outcome.status === "ok"));
});

test("an indexer that throws is reported while the rest return", async () => {
  const result = await searchAll(
    [
      serving("alpha", [makeRelease("a-1")]),
      new FakeIndexer("broken", () =>
        Promise.reject(new IndexerError("unavailable", "site is down")),
      ),
    ],
    REQUEST,
    options(),
  );

  assert.deepEqual(
    result.candidates.map((candidate) => candidate.id),
    ["alpha:a-1"],
  );
  const broken = result.outcomes.find((outcome) => outcome.indexerId === "broken");
  assert.ok(broken);
  assert.equal(broken.status, "failed");
  assert.equal(broken.errorKind, "unavailable");
  assert.equal(broken.releaseCount, 0);
  assert.match(broken.error ?? "", /site is down/);
});

test("a mode the indexer declares unsupported is a refusal, not an error", async () => {
  const result = await searchAll(
    [
      serving("alpha", [makeRelease("a-1")]),
      new FakeIndexer("no-music", () =>
        Promise.reject(new IndexerError("unsupported", "mode music is not available")),
      ),
    ],
    REQUEST,
    options(),
  );

  const refused = result.outcomes.find((outcome) => outcome.indexerId === "no-music");
  assert.ok(refused);
  assert.equal(refused.status, "refused");
  assert.equal(refused.errorKind, "unsupported");
  assert.equal(result.candidates.length, 1);
});

test("one slow indexer is dropped at its own timeout and does not fail the call", async () => {
  const clock = fakeClock();
  const pending = searchAll(
    [
      new FakeIndexer(
        "slow",
        () => new Promise<readonly Release[]>(() => undefined),
      ),
      serving("fast", [makeRelease("f-1")]),
    ],
    REQUEST,
    options({ clock, perIndexerTimeoutMs: 50, deadlineMs: 1_000 }),
  );

  // Let the fast answer land first, as it would in real time.
  await tick();
  clock.advance(50);
  const result = await pending;

  assert.equal(result.deadlineExceeded, false);
  assert.equal(result.candidates.length, 1);
  const slow = result.outcomes.find((outcome) => outcome.indexerId === "slow");
  assert.ok(slow);
  assert.equal(slow.status, "timeout");
  assert.match(slow.error ?? "", /no answer within 50 ms/);
  assert.equal(clock.pending(), 0, "no timer may outlive the call");
});

test("the deadline bounds the whole call and leaves no timer behind", async () => {
  const clock = fakeClock();
  const pending = searchAll(
    [
      new FakeIndexer(
        "slow",
        () => new Promise<readonly Release[]>(() => undefined),
      ),
    ],
    REQUEST,
    options({ clock, perIndexerTimeoutMs: 5_000, deadlineMs: 100 }),
  );

  assert.equal(clock.pending(), 2, "the deadline and the per-indexer timer");
  clock.advance(100);
  const result = await pending;

  assert.equal(clock.now(), 100, "the call ends at the deadline, not at the indexer timeout");
  assert.equal(result.deadlineExceeded, true);
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(
    result.outcomes.map((outcome) => outcome.status),
    ["timeout"],
  );
  assert.equal(clock.pending(), 0);
});

test("the deadline also reports indexers it never reached", async () => {
  const clock = fakeClock();
  const pending = searchAll(
    [
      new FakeIndexer(
        "slow",
        () => new Promise<readonly Release[]>(() => undefined),
      ),
      serving("never-started", [makeRelease("n-1")]),
    ],
    REQUEST,
    options({ clock, concurrency: 1, perIndexerTimeoutMs: 5_000, deadlineMs: 100 }),
  );

  clock.advance(100);
  const result = await pending;

  assert.equal(result.deadlineExceeded, true);
  assert.deepEqual(
    result.outcomes.map((outcome) => [outcome.indexerId, outcome.status]),
    [
      ["never-started", "timeout"],
      ["slow", "timeout"],
    ],
  );
  assert.match(
    result.outcomes.find((outcome) => outcome.indexerId === "never-started")?.error ?? "",
    /before this indexer was queried/,
  );
});

test("completion order does not change the result array", async () => {
  const left = makeRelease("l-1", { guid: "l-1", infoHash: HASH_LOWER, seeders: 3 });
  const right = makeRelease("r-1", { guid: "r-1", infoHash: HASH_LOWER, seeders: 8 });
  const solo = makeRelease("s-1", { infoHash: "4".repeat(40) });

  const once = async (first: "left" | "right"): Promise<string> => {
    const a = deferredAnswer();
    const b = deferredAnswer();
    const pending = searchAll(
      [
        new FakeIndexer("alpha", () => a.promise, "Alpha"),
        new FakeIndexer("beta", () => b.promise, "Beta"),
        serving("gamma", [solo]),
      ],
      REQUEST,
      options(),
    );

    if (first === "left") {
      a.settle([left]);
      await tick();
      b.settle([right]);
    } else {
      b.settle([right]);
      await tick();
      a.settle([left]);
    }

    return JSON.stringify(await pending);
  };

  assert.equal(await once("left"), await once("right"));
});

test("a torrent and a usenet release of the same title and size stay two candidates", async () => {
  const torrent = makeRelease("t-1", { protocol: "torrent" });
  const usenet = makeRelease("u-1", { protocol: "usenet", seeders: null });

  const result = await searchAll(
    [serving("alpha", [torrent]), serving("beta", [usenet])],
    REQUEST,
    options(),
  );

  assert.equal(result.candidates.length, 2);
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.key.tier),
    ["fingerprint", "fingerprint"],
  );
  assert.notEqual(at(result.candidates, 0).key.value, at(result.candidates, 1).key.value);
});

test("a fingerprint match with a different size is not merged", async () => {
  const small = makeRelease("small", { sizeBytes: 1_000 });
  const large = makeRelease("large", { sizeBytes: 2_000 });

  const result = await searchAll(
    [serving("alpha", [small]), serving("beta", [large])],
    REQUEST,
    options(),
  );

  assert.equal(result.candidates.length, 2);
});

test("a guid is not a cross-indexer identity", async () => {
  const obfuscated = "aHR0cHM6Ly9leGFtcGxlLmNvbS9vYmZ1c2NhdGVk";
  const one = makeRelease("one", { title: obfuscated, guid: "shared-guid" });
  const two = makeRelease("two", { title: obfuscated, guid: "shared-guid" });

  const result = await searchAll(
    [serving("alpha", [one]), serving("beta", [two])],
    REQUEST,
    options(),
  );

  assert.equal(result.candidates.length, 2);
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.key.tier),
    ["guid", "guid"],
  );
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.key.value),
    ["alpha:shared-guid", "beta:shared-guid"],
  );
});

test("the merge keeps the most-seeded copy, the earliest date and a known size", async () => {
  const early = makeRelease("early", {
    guid: "early",
    infoHash: HASH_LOWER,
    sizeBytes: 1_234,
    publishedAt: "2026-01-02T00:00:00.000Z",
    seeders: 5,
  });
  const popular = makeRelease("popular", {
    guid: "popular",
    infoHash: HASH_LOWER,
    sizeBytes: null,
    publishedAt: "2026-01-05T00:00:00.000Z",
    seeders: 20,
  });

  const result = await searchAll(
    [serving("alpha", [early]), serving("beta", [popular])],
    REQUEST,
    options(),
  );

  assert.equal(result.candidates.length, 1);
  const candidate = at(result.candidates, 0);
  assert.equal(candidate.origin.indexerId, "beta");
  assert.equal(candidate.release.downloadUrl, "https://indexer.invalid/dl/popular");
  assert.equal(candidate.release.seeders, 20);
  assert.equal(candidate.release.sizeBytes, 1_234, "a known size beats an unknown one");
  assert.equal(candidate.release.publishedAt, "2026-01-02T00:00:00.000Z");
  assert.equal(candidate.origin.release.downloadUrl, "https://indexer.invalid/dl/popular");
});

test("a failed indexer logs its reason and one summary, never one per release", async () => {
  const recorder = recordingLogger();
  await searchAll(
    [
      serving("alpha", [makeRelease("a-1"), makeRelease("a-2", { sizeBytes: 2_000 })]),
      new FakeIndexer("broken", () =>
        Promise.reject(new IndexerError("auth", "apikey rejected")),
      ),
    ],
    REQUEST,
    options({ logger: recorder.logger }),
  );

  assert.equal(recorder.lines.length, 3, "one failure line plus one summary per indexer");
  const failed = recorder.lines[0];
  assert.equal(failed?.message, "indexer search failed");
  assert.equal(failed?.context?.indexerId, "broken");
  assert.equal(failed?.context?.kind, "auth");
  assert.deepEqual(
    recorder.lines.slice(1).map((line) => line.context?.indexer),
    ["alpha", "broken"],
  );
  assert.equal(recorder.lines[1]?.context?.releases, 2);
  assert.equal(recorder.lines[2]?.context?.errorKind, "auth");
  assert.equal(
    JSON.stringify(recorder.lines).includes(TITLE),
    false,
    "a release title is not a log event",
  );
});

test("no indexers is an empty answer, not a failure", async () => {
  const result = await searchAll([], REQUEST, options());
  assert.deepEqual(result, { candidates: [], outcomes: [], deadlineExceeded: false });
});

test("a duplicated indexer id is refused before any request", async () => {
  await assert.rejects(
    searchAll([serving("same", []), serving("same", [])], REQUEST, options()),
    /appears twice/,
  );
});

test("the bounds live in config, with a settings key and a range each", () => {
  const defaults = configDefaults();
  assert.equal(defaults["search.concurrency"], CONFIG.search.concurrency.default);
  assert.equal(
    defaults["search.per_indexer_timeout_ms"],
    CONFIG.search.perIndexerTimeoutMs.default,
  );
  assert.equal(defaults["search.deadline_ms"], CONFIG.search.deadlineMs.default);

  for (const key of ["search.concurrency", "search.per_indexer_timeout_ms", "search.deadline_ms"]) {
    assert.equal(checkConfigValue(key, 0).ok, false, `${key} must reject zero`);
    assert.equal(checkConfigValue(key, -1).ok, false, `${key} must reject a negative`);
  }
  assert.equal(
    checkConfigValue("search.concurrency", CONFIG.search.concurrency.default).ok,
    true,
  );
});

test("a timed-out indexer is told its search was abandoned", async () => {
  const clock = fakeClock();
  const slow = new FakeIndexer("slow", () => new Promise<readonly Release[]>(() => undefined));
  const pending = searchAll(
    [slow, serving("fast", [makeRelease("f-1")])],
    REQUEST,
    options({ clock, perIndexerTimeoutMs: 50, deadlineMs: 1_000 }),
  );

  await tick();
  clock.advance(50);
  const result = await pending;

  assert.equal(slow.signals.length, 1);
  assert.equal(slow.signals[0]?.aborted, true, "the port's optional signal is aborted");
  assert.equal(
    result.outcomes.find((outcome) => outcome.indexerId === "slow")?.status,
    "timeout",
    "the outcome is still the timeout shape, not a new failure",
  );
});

test("the timed-out adapter's transport signal is aborted, so the socket is released", async () => {
  const clock = fakeClock();
  const signals: AbortSignal[] = [];
  const fake: IndexerFetchLike = (input, init) => {
    const url = new URL(input);
    if (url.searchParams.get("t") === "caps") {
      return Promise.resolve(
        new Response(SEARCH_CAPS, { status: 200, headers: { "content-type": "application/xml" } }),
      );
    }
    const signal = init?.signal;
    if (signal === undefined || signal === null) {
      throw new Error("the adapter sent no signal to the transport");
    }
    signals.push(signal);
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () =>
        reject(new DOMException("the caller stopped waiting", "AbortError")),
      );
    });
  };
  const torznab = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "torznab-slow",
    name: "Torznab Slow",
    url: "http://slow.test/api",
    privacy: "public",
    fetch: fake,
  });

  const pending = searchAll(
    [torznab, serving("fast", [makeRelease("f-1")])],
    REQUEST,
    options({ clock, perIndexerTimeoutMs: 50, deadlineMs: 1_000 }),
  );

  // The caps fetch settles first; wait until the search itself is in flight.
  await until(() => signals.length > 0);
  clock.advance(50);
  const result = await pending;

  assert.equal(signals.length, 1, "the search really reached the transport");
  assert.equal(signals[0]?.aborted, true, "the losing adapter's request was aborted");
  const slow = result.outcomes.find((outcome) => outcome.indexerId === "torznab-slow");
  assert.ok(slow);
  assert.equal(slow.status, "timeout");
  assert.match(slow.error ?? "", /no answer within 50 ms/);
  assert.equal(result.candidates.length, 1);
  assert.equal(clock.pending(), 0, "no timer may outlive the call");
});
