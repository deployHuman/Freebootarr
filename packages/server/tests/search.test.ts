/**
 * The search dependency seam: adapters are built per request, but the
 * capabilities snapshot and the request pacer belong to the process.
 *
 * A stub registry and a fake transport, so the test pins the seam rather than a
 * tracker: two calls to `searchIndexers` must produce two adapters, one caps
 * fetch, and one pacer queue. A caps failure after the TTL keeps the last
 * known good document and says it is stale.
 */

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  CONFIG,
  resetIndexerCapsCache,
  resetIndexerPacers,
  type IndexerFetchLike,
  type ProviderService,
  type ProviderView,
} from "@freebootarr/core";

import { searchIndexers, type SearchIndexerOptions } from "../src/search-deps.js";
import { handleSearch } from "../src/search.js";

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="Fixture" url="https://fixture.test/"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams="q,offset"/>
    <tv-search available="yes" supportedParams="q,season,ep,offset"/>
    <movie-search available="yes" supportedParams="q,imdbid,year,offset"/>
    <music-search available="no" supportedParams=""/>
  </searching>
  <categories><category id="5000" name="TV"/></categories>
</caps>`;

const EMPTY_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Fixture</title></channel></rss>`;

beforeEach(() => {
  resetIndexerPacers();
  resetIndexerCapsCache();
});

interface Clock {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly advance: (ms: number) => void;
  readonly sleeps: readonly number[];
}

function fakeClock(): Clock {
  let time = 0;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    advance: (ms: number) => {
      time += ms;
    },
    get sleeps() {
      return sleeps;
    },
  };
}

function xml(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "application/xml" },
  });
}

function providerRow(id: string, baseUrl: string): ProviderView {
  return {
    id,
    kind: "site",
    implementation: "torznab",
    name: id,
    enabled: true,
    archived: false,
    settings: { baseUrl, privacy: "private", protocol: "torrent" },
    available: true,
    unavailableReason: null,
    secrets: {},
    hasSecrets: false,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    archivedAt: null,
  };
}

/** The two members `searchIndexers` uses, with the registry's own answers. */
function serviceOf(rows: readonly ProviderView[]): ProviderService {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    list: (filter: { kind?: string } = {}) =>
      rows.filter((row) => filter.kind === undefined || row.kind === filter.kind),
    store: {
      withSecrets: (id: string) => {
        const record = byId.get(id);
        return record === undefined ? null : { record, secrets: {} };
      },
    },
  } as unknown as ProviderService;
}

interface FetchRecorder {
  readonly fetch: IndexerFetchLike;
  readonly calls: URL[];
  failCaps: boolean;
  readonly feedStarts: number[];
  readonly clock: Clock;
}

function recorder(clock: Clock): FetchRecorder {
  const calls: URL[] = [];
  const feedStarts: number[] = [];
  const state: FetchRecorder = {
    clock,
    calls,
    feedStarts,
    failCaps: false,
    fetch: async (input) => {
      const url = new URL(input);
      calls.push(url);
      if (url.searchParams.get("t") === "caps") {
        return state.failCaps ? xml("", 503) : xml(CAPS);
      }
      feedStarts.push(clock.now());
      return xml(EMPTY_RSS);
    },
  };
  return state;
}

function optionsFor(state: FetchRecorder): SearchIndexerOptions {
  return {
    instantiate: {
      fetch: state.fetch,
      now: state.clock.now,
      sleep: state.clock.sleep,
      retries: 0,
    },
  };
}

function indexersOf(
  service: ProviderService,
  options: SearchIndexerOptions,
): ReturnType<typeof searchIndexers>["indexers"] {
  const source = searchIndexers(service, undefined, options);
  assert.deepEqual(source.unavailable, [], "the stub rows must be buildable");
  return source.indexers;
}

test("a rebuilt adapter reuses the caps snapshot, and a failed refresh is stale", async () => {
  const clock = fakeClock();
  const state = recorder(clock);
  const service = serviceOf([providerRow("tracker-one", "http://tracker.test/api")]);
  const options = optionsFor(state);

  const first = indexersOf(service, options)[0];
  assert.ok(first !== undefined);
  const caps = await first.capabilities();
  assert.deepEqual(caps.modes, { search: true, tv: true, movie: true, music: false });

  const second = indexersOf(service, options)[0];
  assert.ok(second !== undefined);
  assert.notEqual(second, first, "the route builds a fresh adapter per request");
  await second.search({ kind: "text", query: "one" });

  assert.equal(
    state.calls.filter((url) => url.searchParams.get("t") === "caps").length,
    1,
    "the second adapter reads the snapshot instead of paying for caps again",
  );
  assert.equal(
    state.calls.filter((url) => url.searchParams.get("t") === "search").length,
    1,
  );

  clock.advance(CONFIG.indexer.capabilitiesTtlMs.default + 1);
  state.failCaps = true;

  const third = indexersOf(service, options)[0];
  assert.ok(third !== undefined);
  const status = await third.capabilitiesStatus?.();
  assert.ok(status !== undefined);
  assert.equal(status.stale, true, "a caps outage keeps the last known good document");
  assert.match(status.lastError ?? "", /answered 503/);
  assert.deepEqual(status.capabilities.modes, caps.modes);
});

test("the pacer belongs to the process, not to the adapter", async () => {
  const clock = fakeClock();
  const state = recorder(clock);
  const service = serviceOf([providerRow("paced-tracker", "http://paced.test/api")]);
  const options = optionsFor(state);
  const interval = CONFIG.provider.requestIntervalMs.default;

  const first = indexersOf(service, options)[0];
  assert.ok(first !== undefined);
  await first.capabilities();
  await first.search({ kind: "text", query: "one" });

  const rebuilt = indexersOf(service, options)[0];
  assert.ok(rebuilt !== undefined);
  assert.notEqual(rebuilt, first);
  await rebuilt.search({ kind: "text", query: "two" });

  assert.deepEqual(
    state.feedStarts,
    [interval, interval * 2],
    "the rebuilt adapter joins the same queue instead of opening a second one",
  );
});

test("two indexers fan out without serialising each other", async () => {
  const clock = fakeClock();
  const state = recorder(clock);
  const service = serviceOf([
    providerRow("alpha", "http://alpha.test/api"),
    providerRow("beta", "http://beta.test/api"),
  ]);
  const options = optionsFor(state);
  const indexers = indexersOf(service, options);
  assert.equal(indexers.length, 2);

  const [alpha, beta] = indexers;
  assert.ok(alpha !== undefined && beta !== undefined);
  await Promise.all([alpha.capabilities(), beta.capabilities()]);

  const interval = CONFIG.provider.requestIntervalMs.default;
  await Promise.all([
    alpha.search({ kind: "text", query: "alpha" }),
    beta.search({ kind: "text", query: "beta" }),
  ]);

  assert.deepEqual(
    state.feedStarts,
    [interval, interval],
    "two trackers start together; neither waits for the other's interval",
  );
});

test("an unrelated request or invalid search does not resolve indexers", async () => {
  let resolutions = 0;
  const load = () => {
    resolutions += 1;
    return { indexers: [] };
  };
  const request = { method: "GET" } as IncomingMessage;
  const response = {} as ServerResponse;
  const unrelated = new URL("http://localhost/api/library");
  assert.equal(await handleSearch(request, response, unrelated, unrelated.pathname, "GET", load), false);
  const missingQuery = new URL("http://localhost/api/search");
  await assert.rejects(
    () => handleSearch(request, response, missingQuery, missingQuery.pathname, "GET", load),
    /q must be a non-empty string/,
  );
  assert.equal(resolutions, 0);
});
