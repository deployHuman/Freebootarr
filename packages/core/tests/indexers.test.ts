import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

import {
  CATEGORY_CATALOGUE,
  CATEGORY_TREE,
  checkIndexer,
  childText,
  expandCategories,
  fromNewznabCategories,
  IndexerError,
  localName,
  mapReleaseCategories,
  newznabIdFor,
  canonicalIdFor,
  parseXml,
  release,
  resetIndexerCapsCache,
  toNewznabCategories,
  TorznabIndexer,
  XML_MAX_DEPTH,
  type IndexerFetchLike,
  type Indexer,
  type Release,
  type SearchRequest,
} from "../src/indexers/index.js";
import { CONFIG } from "../src/config/index.js";
import { resetIndexerPacers } from "../src/http/index.js";

beforeEach(() => {
  // The pacer and the caps cache are process-wide by design; a test file is not
  // one process-wide provider, so each test starts from an empty map.
  resetIndexerPacers();
  resetIndexerCapsCache();
});

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="Fixture" url="https://fixture.test/"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams="q,offset"/>
    <tv-search available="yes" supportedParams="q,season,ep,offset"/>
    <movie-search available="yes" supportedParams="q,imdbid,year,offset"/>
    <music-search available="no" supportedParams="q,artist,album"/>
    <audio-search available="no" supportedParams="q"/>
  </searching>
  <categories>
    <category id="2000" name="Movies">
      <subcat id="2040" name="HD"/>
    </category>
    <category id="5000" name="TV">
      <subcat id="5040" name="HD"/>
      <subcat id="5030" name="SD"/>
    </category>
    <category id="3000" name="Audio">
      <subcat id="3010" name="MP3"/>
      <subcat id="3040" name="Lossless"/>
    </category>
    <category id="9999" name="Unmapped"/>
  </categories>
</caps>`;

/** A tracker whose TV mode takes season/ep but has no term and no paging. */
const CAPS_NO_Q = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="No Q" url="https://fixture.test/"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams=""/>
    <tv-search available="yes" supportedParams="season,ep"/>
    <movie-search available="yes" supportedParams="year"/>
    <music-search available="no" supportedParams=""/>
  </searching>
  <categories><category id="5000" name="TV"/></categories>
</caps>`;

/** A tracker that declares no offset parameter anywhere. */
const CAPS_NO_OFFSET = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="No Offset" url="https://fixture.test/"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams="q"/>
    <tv-search available="yes" supportedParams="q,season,ep"/>
    <movie-search available="yes" supportedParams="q"/>
    <music-search available="no" supportedParams=""/>
  </searching>
  <categories><category id="5000" name="TV"/></categories>
</caps>`;

/** A tracker that declares a search term but no season or episode slot. */
const CAPS_Q_ONLY = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server version="1.0" title="Q Only" url="https://fixture.test/"/>
  <limits max="100" default="50"/>
  <searching>
    <search available="yes" supportedParams="q"/>
    <tv-search available="yes" supportedParams="q"/>
    <movie-search available="yes" supportedParams="q"/>
    <music-search available="no" supportedParams=""/>
  </searching>
  <categories><category id="5000" name="TV"/></categories>
</caps>`;

const EMPTY_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel><title>Fixture</title></channel>
</rss>`;

const SEARCH_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Fixture</title>
    <item>
      <title>Fixture.Show.S02E05.1080p.WEB-DL</title>
      <guid isPermaLink="false">fixture-guid-1</guid>
      <pubDate>Tue, 02 Jan 2024 10:00:00 GMT</pubDate>
      <size>1234567890</size>
      <category>5040</category>
      <category>9999</category>
      <link>https://tracker.test/download/1</link>
      <comments>https://tracker.test/details/1</comments>
      <enclosure url="https://tracker.test/download/1.torrent" length="1234567890" type="application/x-bittorrent"/>
      <torznab:attr name="seeders" value="42"/>
      <torznab:attr name="peers" value="7"/>
      <torznab:attr name="infohash" value="AAAABBBBCCCCDDDDEEEEFFFF0000111122223333"/>
      <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:aaaabbbbccccddddeeeeffff0000111122223333"/>
    </item>
    <item>
      <title>Fixture.Show.S02E05.1080p.WEB-DL (repeated)</title>
      <guid isPermaLink="false">fixture-guid-1</guid>
      <pubDate>Tue, 02 Jan 2024 10:00:00 GMT</pubDate>
      <link>https://tracker.test/download/1</link>
    </item>
    <item>
      <title>Fixture.Without.Guid</title>
      <pubDate>not a date</pubDate>
      <enclosure url="https://tracker.test/download/2" length="not-a-number"/>
      <torznab:attr name="infohash" value="1111222233334444555566667777888899990000"/>
    </item>
    <item>
      <title>Fixture.Without.Guid.Mirror</title>
      <enclosure url="https://tracker.test/download/3"/>
      <torznab:attr name="infohash" value="1111222233334444555566667777888899990000"/>
    </item>
  </channel>
</rss>`;

const ATOM_FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <title>Fixture</title>
  <entry>
    <title>Atom.Release</title>
    <id>atom-1</id>
    <updated>2024-03-01T12:00:00Z</updated>
    <link rel="enclosure" href="https://tracker.test/atom.torrent" length="99" type="application/x-bittorrent"/>
    <link rel="alternate" href="https://tracker.test/atom"/>
    <category term="TV"/>
    <torznab:attr name="seeders" value="3"/>
    <torznab:attr name="infohash" value="ABCDEF0000000000000000000000000000000000"/>
  </entry>
</feed>`;

const HTML_PAGE = "<!doctype html><html><body><h1>not a torrent</h1></body></html>";

const NZB = `<?xml version="1.0" encoding="UTF-8"?>
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">
  <file subject="fixture">
    <segments><segment bytes="1" number="1">fixture@example</segment></segments>
  </file>
</nzb>`;

const TORRENT = "d8:announce27:http://tracker.test/announcee";

interface RouteResult {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

type Route = RouteResult | ((url: URL) => RouteResult);

interface FixtureServer {
  base: string;
  requests: URL[];
  close: () => Promise<void>;
}

async function startFixture(routes: Record<string, Route>): Promise<FixtureServer> {
  const requests: URL[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.test");
    requests.push(url);
    const key = Object.keys(routes)
      .filter(
        (candidate) =>
          url.pathname === candidate || url.pathname.startsWith(`${candidate}/`),
      )
      .sort((left, right) => right.length - left.length)[0];
    const entry = key === undefined ? undefined : routes[key];
    const result = typeof entry === "function" ? entry(url) : entry;
    if (result === undefined) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end(`no fixture for ${url.pathname}`);
      return;
    }
    response.writeHead(result.status ?? 200, {
      "content-type": "application/xml",
      ...result.headers,
    });
    response.end(result.body ?? "");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no fixture port");

  return {
    base: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function capsRoute(url: URL): RouteResult {
  return { body: url.searchParams.get("t") === "caps" ? CAPS : EMPTY_RSS };
}

function sampleRelease(overrides: Partial<Release> = {}): Release {
  return release({
    id: "sample",
    title: "Sample",
    sizeBytes: null,
    publishedAt: null,
    categories: [],
    indexerCategories: [],
    downloadUrl: "https://tracker.test/sample",
    infoUrl: null,
    guid: "sample",
    protocol: "torrent",
    seeders: null,
    peers: null,
    magnetUri: null,
    infoHash: null,
    ...overrides,
  });
}

function fakePaceClock() {
  let time = 0;
  const sleeps: number[] = [];
  return {
    now: (): number => time,
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms);
      time += ms;
    },
    sleeps,
  };
}

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("the condition was never reached");
}

test("caps parse into modes, limits and canonical categories", async (t) => {
  const fixture = await startFixture({ "/api": capsRoute });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    apiKey: "secret",
    privacy: "private",
  });

  const caps = await indexer.capabilities();
  assert.deepEqual(caps.modes, { search: true, tv: true, movie: true, music: false });
  assert.deepEqual(caps.limits, { max: 100, default: 50 });
  assert.deepEqual(caps.categories, [100, 111, 200, 210, 211, 300, 310, 311]);
  assert.ok(caps.parameters.includes("season"), "tv parameters are declared");
  assert.ok(caps.parameters.includes("imdbid"), "movie parameters are declared");
  assert.ok(!caps.parameters.includes("artist"), "an unavailable mode contributes nothing");

  await indexer.capabilities();
  const capsRequests = fixture.requests.filter((url) => url.searchParams.get("t") === "caps");
  assert.equal(capsRequests.length, 1, "a fresh snapshot must be reused");
  assert.equal(capsRequests[0]?.searchParams.get("apikey"), "secret");

  await indexer.test();
  assert.equal(
    fixture.requests.filter((url) => url.searchParams.get("t") === "caps").length,
    2,
    "test() bypasses the cache",
  );
});

test("the capabilities snapshot expires with the injected clock", async (t) => {
  let now = 1_000;
  const fixture = await startFixture({ "/api": capsRoute });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "public",
    now: () => now,
    capabilitiesTtlMs: 1_000,
  });

  await indexer.capabilities();
  now += 999;
  await indexer.capabilities();
  assert.equal(fixture.requests.length, 1, "inside the ttl the snapshot is reused");

  now += 2;
  await indexer.capabilities();
  assert.equal(fixture.requests.length, 2, "past the ttl the caps document is fetched again");
});

test("two searches through one indexer never overlap and honour the interval", async () => {
  const clock = fakePaceClock();
  const starts: number[] = [];
  const gates: Array<() => void> = [];
  let active = 0;
  let maxActive = 0;

  const fetch: IndexerFetchLike = async (input) => {
    const url = new URL(input);
    if (url.searchParams.get("t") === "caps") {
      return new Response(CAPS, {
        status: 200,
        headers: { "content-type": "application/xml" },
      });
    }
    starts.push(clock.now());
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise<void>((resolve) => gates.push(resolve));
    active -= 1;
    return new Response(EMPTY_RSS, {
      status: 200,
      headers: { "content-type": "application/xml" },
    });
  };

  const indexer = new TorznabIndexer({
    requestIntervalMs: 5_000,
    id: "paced",
    name: "Paced",
    url: "http://paced.test/api",
    privacy: "private",
    fetch,
    now: clock.now,
    sleep: clock.sleep,
    capabilitiesTtlMs: 60_000,
  });

  await indexer.capabilities();
  const first = indexer.search({ kind: "text", query: "one" });
  const second = indexer.search({ kind: "text", query: "two" });

  await until(() => gates.length === 1);
  assert.equal(active, 1, "the second search has not started while the first is in flight");
  assert.deepEqual(starts, [5_000], "the first request waits one interval after the caps call");

  gates[0]?.();
  await until(() => gates.length === 2);
  assert.equal(maxActive, 1, "two requests to one indexer never overlap");
  assert.deepEqual(starts, [5_000, 10_000], "the second starts one interval after the first");

  gates[1]?.();
  await Promise.all([first, second]);
});

test("two indexers are not serialised against each other", async () => {
  const clock = fakePaceClock();
  const starts: Record<string, number> = {};
  const gates: Array<() => void> = [];
  let active = 0;
  let maxActive = 0;

  const fetch: IndexerFetchLike = async (input) => {
    const url = new URL(input);
    if (url.searchParams.get("t") === "caps") {
      return new Response(CAPS, {
        status: 200,
        headers: { "content-type": "application/xml" },
      });
    }
    starts[url.hostname] = clock.now();
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise<void>((resolve) => gates.push(resolve));
    active -= 1;
    return new Response(EMPTY_RSS, {
      status: 200,
      headers: { "content-type": "application/xml" },
    });
  };

  const make = (id: string): TorznabIndexer =>
    new TorznabIndexer({
      requestIntervalMs: 4_000,
      id,
      name: id,
      url: `http://${id}.test/api`,
      privacy: "private",
      fetch,
      now: clock.now,
      sleep: clock.sleep,
      capabilitiesTtlMs: 60_000,
    });

  const alpha = make("alpha");
  const beta = make("beta");
  await Promise.all([alpha.capabilities(), beta.capabilities()]);

  const first = alpha.search({ kind: "text", query: "alpha" });
  const second = beta.search({ kind: "text", query: "beta" });

  await until(() => gates.length === 2);
  assert.equal(maxActive, 2, "a blocked tracker does not hold a different tracker's queue");
  assert.deepEqual(starts, { "alpha.test": 4_000, "beta.test": 4_000 });

  for (const gate of gates) gate();
  await Promise.all([first, second]);
});

test("a failed caps refresh serves the previous snapshot and marks it stale", async (t) => {
  let now = 1_000;
  let fail = false;
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps"
        ? fail
          ? { status: 503, body: "" }
          : { body: CAPS }
        : { body: EMPTY_RSS },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "stale-fixture",
    name: "Stale Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
    now: () => now,
    capabilitiesTtlMs: 5_000,
    retries: 0,
  });

  const first = await indexer.capabilitiesStatus();
  assert.ok(first !== undefined);
  assert.equal(first.stale, false);
  assert.equal(first.fetchedAt, 1_000);
  assert.equal(first.lastError, null);

  now += 5_001;
  fail = true;
  const status = await indexer.capabilitiesStatus();
  assert.ok(status !== undefined);
  assert.equal(status.stale, true, "a failed refresh is a stale snapshot, not an empty one");
  assert.match(status.lastError ?? "", /answered 503/);
  assert.equal(status.fetchedAt, 1_000, "the last known good timestamp does not move");
  assert.deepEqual(status.capabilities.modes, first.capabilities.modes);
  assert.deepEqual(await indexer.capabilities(), first.capabilities);
});

test("a caps document without q produces a request without q", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS_NO_Q } : { body: EMPTY_RSS },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "no-q",
    name: "No Q",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  const caps = await indexer.capabilities();
  assert.deepEqual(caps.parametersByMode?.tv, ["ep", "season"]);
  assert.equal(caps.pagination, "none");

  await indexer.search({ kind: "tv", season: 2, episode: 5 });

  const tvsearch = fixture.requests.find((url) => url.searchParams.get("t") === "tvsearch");
  assert.ok(tvsearch, "a season request is still a valid tvsearch");
  assert.equal(tvsearch.searchParams.get("q"), null, "the undeclared q is not sent");
  assert.equal(tvsearch.searchParams.get("season"), "2");
  assert.equal(tvsearch.searchParams.get("ep"), "5");
  assert.equal(tvsearch.searchParams.get("offset"), null);
});

test("an indexer that declares no offset never receives one", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS_NO_OFFSET } : { body: EMPTY_RSS },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "no-offset",
    name: "No Offset",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  const caps = await indexer.capabilities();
  assert.equal(caps.pagination, "none");

  await indexer.search({ kind: "tv", query: "Show", season: 1, offset: 0 });
  const first = fixture.requests.find((url) => url.searchParams.get("t") === "tvsearch");
  assert.ok(first !== undefined);
  assert.equal(first.searchParams.get("offset"), null);

  const empty = await indexer.search({
    kind: "tv",
    query: "Show",
    season: 1,
    offset: 100,
  });
  assert.deepEqual(empty, [], "page two of a tracker without paging is empty, not page one");
  assert.equal(
    fixture.requests.filter((url) => url.searchParams.get("t") === "tvsearch").length,
    1,
    "the ignored offset costs no request",
  );
});

test("a search that needs an undeclared parameter is refused with its name", async (t) => {
  const fixture = await startFixture({
    "/noq": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS_NO_Q } : { body: EMPTY_RSS },
    "/qonly": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS_Q_ONLY } : { body: EMPTY_RSS },
  });
  t.after(() => fixture.close());

  const noQ = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "refusal-no-q",
    name: "No Q",
    url: `${fixture.base}/noq`,
    privacy: "private",
  });
  await assert.rejects(
    noQ.search({ kind: "text", query: "anything" }),
    (error: unknown) =>
      IndexerError.is(error) &&
      error.kind === "unsupported" &&
      /does not declare the q parameter/.test(error.message),
  );

  const qOnly = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "refusal-q-only",
    name: "Q Only",
    url: `${fixture.base}/qonly`,
    privacy: "private",
  });
  await assert.rejects(
    qOnly.search({ kind: "tv", query: "Show", season: 2 }),
    (error: unknown) =>
      IndexerError.is(error) &&
      error.kind === "unsupported" &&
      /does not declare the season parameter/.test(error.message),
  );

  assert.equal(
    fixture.requests.filter(
      (url) => url.searchParams.get("t") === "search" || url.searchParams.get("t") === "tvsearch",
    ).length,
    0,
    "a refusal happens before any feed request",
  );
});

test("a tvsearch builds the standard query and clamps the limit", async (t) => {
  const fixture = await startFixture({ "/api": capsRoute });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    apiKey: "secret",
    privacy: "private",
  });

  await indexer.search({
    kind: "tv",
    query: "The Show",
    season: 2,
    episode: 5,
    categories: [200],
    limit: 10,
    offset: 20,
  });

  const tvsearch = fixture.requests.find((url) => url.searchParams.get("t") === "tvsearch");
  assert.ok(tvsearch, "a tvsearch request must be issued");
  assert.equal(tvsearch.searchParams.get("q"), "The Show");
  assert.equal(tvsearch.searchParams.get("season"), "2");
  assert.equal(tvsearch.searchParams.get("ep"), "5");
  assert.equal(tvsearch.searchParams.get("cat"), "5000,5030,5040");
  assert.equal(tvsearch.searchParams.get("limit"), "10");
  assert.equal(tvsearch.searchParams.get("offset"), "20");
  assert.equal(tvsearch.searchParams.get("apikey"), "secret");

  await indexer.search({ kind: "text", query: "anything" });
  const search = fixture.requests.find((url) => url.searchParams.get("t") === "search");
  assert.equal(search?.searchParams.get("limit"), "50", "the declared default limit is sent");

  const unmapped = await indexer.search({
    kind: "text",
    query: "anything",
    categories: [999],
  });
  assert.deepEqual(unmapped, []);
  assert.equal(
    fixture.requests.filter((url) => url.searchParams.get("t") === "search").length,
    1,
    "an unmappable category filter must not degrade into an unfiltered search",
  );
});

test("an injected fetch replaces the network and the protocol flows into releases", async () => {
  const calls: string[] = [];
  const fake: IndexerFetchLike = async (input) => {
    calls.push(input);
    const url = new URL(input);
    return new Response(url.searchParams.get("t") === "caps" ? CAPS : SEARCH_RSS, {
      status: 200,
      headers: { "content-type": "application/xml" },
    });
  };

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "offline",
    name: "Offline",
    url: "http://offline.test/api",
    privacy: "semi-private",
    protocol: "usenet",
    fetch: fake,
  });

  const caps = await indexer.capabilities();
  assert.equal(caps.modes.search, true);

  const releases = await indexer.search({ kind: "text", query: "offline" });
  assert.equal(releases.length, 2);
  assert.equal(releases[0]?.protocol, "usenet");
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.startsWith("http://offline.test/api")));
});

test("the port's optional signal reaches the transport, and an abort is unavailable", async () => {
  const controller = new AbortController();
  // A holder object, not a `let`: the assignment happens inside the fetch fake,
  // which the compiler cannot prove runs, so it narrows a plain variable to its
  // initial `null` and then calls the optional chain unreachable.
  const seen: { signal: AbortSignal | null } = { signal: null };
  const fake: IndexerFetchLike = (input, init) => {
    const url = new URL(input);
    if (url.searchParams.get("t") === "caps") {
      return Promise.resolve(
        new Response(CAPS, { status: 200, headers: { "content-type": "application/xml" } }),
      );
    }
    seen.signal = init?.signal ?? null;
    return new Promise<Response>((_resolve, reject) => {
      seen.signal?.addEventListener("abort", () =>
        reject(new DOMException("the caller stopped waiting", "AbortError")),
      );
    });
  };
  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "abortable",
    name: "Abortable",
    url: "http://abortable.test/api",
    privacy: "public",
    fetch: fake,
  });

  const pending = indexer.search({ kind: "text", query: "abort" }, { signal: controller.signal });
  await until(() => seen.signal !== null);
  assert.equal(seen.signal?.aborted, false);
  controller.abort();

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof IndexerError);
    assert.equal(error.kind, "unavailable", "an abort is the failure shape a timeout already has");
    return true;
  });
  assert.equal(seen.signal?.aborted, true, "the caller's signal was combined into the transport's");
});

test("a full endpoint URL may carry its own apikey", async (t) => {
  const fixture = await startFixture({ "/api": capsRoute });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "embedded",
    name: "Embedded",
    url: `${fixture.base}/api?apikey=embedded-key`,
    privacy: "private",
  });

  await indexer.search({ kind: "text", query: "anything" });
  const search = fixture.requests.find((url) => url.searchParams.get("t") === "search");
  assert.equal(search?.searchParams.get("apikey"), "embedded-key");
});

test("items parse into releases with provenance, seeders and a magnet, de-duplicated by id", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS } : { body: SEARCH_RSS },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  const releases = await indexer.search({ kind: "text", query: "fixture" });
  assert.equal(releases.length, 2, "a repeated guid is one release");

  const [first, second] = releases;
  assert.ok(first !== undefined && second !== undefined);
  assert.equal(first.id, "fixture-guid-1");
  assert.equal(first.title, "Fixture.Show.S02E05.1080p.WEB-DL");
  assert.equal(first.sizeBytes, 1_234_567_890);
  assert.equal(first.publishedAt, "2024-01-02T10:00:00.000Z");
  assert.deepEqual(first.categories, [211]);
  assert.deepEqual(first.indexerCategories, ["5040", "9999"]);
  assert.equal(first.downloadUrl, "https://tracker.test/download/1.torrent");
  assert.equal(first.infoUrl, "https://tracker.test/details/1");
  assert.equal(first.guid, "fixture-guid-1");
  assert.equal(first.protocol, "torrent");
  assert.equal(first.seeders, 42);
  assert.equal(first.peers, 7);
  assert.equal(first.infoHash, "aaaabbbbccccddddeeeeffff0000111122223333");
  assert.equal(
    first.magnetUri,
    "magnet:?xt=urn:btih:aaaabbbbccccddddeeeeffff0000111122223333",
  );

  assert.equal(second.id, "1111222233334444555566667777888899990000");
  assert.equal(second.guid, "1111222233334444555566667777888899990000", "the infohash stands in for a guid");
  assert.equal(second.sizeBytes, null, "an unparseable length is absence, not zero");
  assert.equal(second.publishedAt, null, "an unparseable date is absence, not now");
  assert.deepEqual(second.categories, []);
  assert.deepEqual(second.indexerCategories, []);
  assert.equal(second.seeders, null);
});

test("atom entries parse into the same release shape", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS } : { body: ATOM_FEED },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  const releases = await indexer.search({ kind: "text", query: "atom" });
  assert.equal(releases.length, 1);
  const entry = releases[0];
  assert.ok(entry !== undefined);
  assert.equal(entry.id, "atom-1");
  assert.equal(entry.title, "Atom.Release");
  assert.equal(entry.publishedAt, "2024-03-01T12:00:00.000Z");
  assert.equal(entry.sizeBytes, 99);
  assert.equal(entry.downloadUrl, "https://tracker.test/atom.torrent");
  assert.equal(entry.infoUrl, "https://tracker.test/atom");
  assert.equal(entry.seeders, 3);
  assert.equal(entry.infoHash, "abcdef0000000000000000000000000000000000");
});

test("every category the catalogue advertises has a canonical home", () => {
  // A live Torznab search returned software as ids 4000/4020 and a canonical
  // list of zero: the release existed but was unclassifiable, so no filter and
  // no policy could ever see it. The tree must cover the whole advertised set.
  assert.deepEqual(fromNewznabCategories([4000, 4020]), [600, 611]);
  assert.deepEqual(fromNewznabCategories([1000, 1080]), [500, 510]);
  assert.deepEqual(fromNewznabCategories([7000, 7020]), [400, 401]);
  assert.deepEqual(fromNewznabCategories([5000, 5040, 5070]), [200, 211, 214]);

  // A feed that says 8000 has classified the release as "other".
  assert.deepEqual(fromNewznabCategories([8000]), [900]);
  // An unlisted child still declares its family (8010 was seen live).
  assert.deepEqual(fromNewznabCategories([8010]), [900]);
  assert.deepEqual(fromNewznabCategories([4020, 4075]), [600, 611]);
  // A family we do not map is not forced into a neighbour.
  assert.deepEqual(fromNewznabCategories([6000, 6999]), []);

  // Provenance ids a proxy invents are still unmappable, and still not fatal.
  assert.deepEqual(fromNewznabCategories([2100000, 2101000]), []);
  assert.deepEqual(fromNewznabCategories([4000, 2101000, 4020]), [600, 611]);
});

test("category mapping is bidirectional and expands parents within the declared set", () => {
  assert.deepEqual(expandCategories([200]), [200, 210, 211, 212, 213, 214, 219]);
  assert.deepEqual(toNewznabCategories([200]), [5000, 5030, 5040, 5045, 5050, 5060, 5070]);
  assert.deepEqual(toNewznabCategories([200], [5000, 5030, 5040]), [5000, 5030, 5040]);
  assert.deepEqual(toNewznabCategories([211]), [5000, 5040], "a child offers its parent");
  assert.deepEqual(
    toNewznabCategories([211], [5000]),
    [5000],
    "a child maps up to the coarse category the indexer declares",
  );
  assert.deepEqual(toNewznabCategories([999]), []);
  assert.deepEqual(fromNewznabCategories([9999, 5040, 5040]), [211]);
  assert.deepEqual(mapReleaseCategories(["TV > HD", "9999", "5030", "5030"]), {
    categories: [210],
    indexerCategories: ["TV > HD", "9999", "5030"],
  });

  const wireIds = new Set(CATEGORY_TREE.map((node) => node.newznab));
  for (const node of CATEGORY_TREE) {
    assert.equal(newznabIdFor(node.id), node.newznab);
    assert.equal(canonicalIdFor(node.newznab), node.id);
    assert.equal(wireIds.has(node.id), false, "canonical ids never collide with wire ids");
  }
});

test("the category catalogue carries a unique label for every tree node and its media family", () => {
  assert.equal(CATEGORY_CATALOGUE.length, CATEGORY_TREE.length);
  assert.equal(new Set(CATEGORY_CATALOGUE.map((entry) => entry.id)).size, CATEGORY_TREE.length);
  const labels = CATEGORY_CATALOGUE.map((entry) => entry.label);
  assert.ok(labels.every((label) => label.trim().length > 0), "every category needs a label");
  assert.equal(new Set(labels).size, labels.length, "labels must stay unambiguous in a picker");

  const byId = new Map(CATEGORY_CATALOGUE.map((entry) => [entry.id, entry]));
  for (const node of CATEGORY_TREE) {
    const option = byId.get(node.id);
    assert.ok(option !== undefined);
    assert.equal(option.name, node.name);
    assert.equal(option.label, node.label);
    assert.equal(option.parent, node.parent);
  }

  assert.equal(byId.get(100)?.mediaType, "movie");
  assert.equal(byId.get(111)?.mediaType, "movie");
  assert.equal(byId.get(200)?.mediaType, "tv");
  assert.equal(byId.get(214)?.mediaType, "tv");
  assert.equal(byId.get(300)?.mediaType, "music");
  assert.equal(byId.get(311)?.mediaType, "music");
  assert.equal(byId.get(404)?.mediaType, null);
  assert.equal(byId.get(900)?.mediaType, null);
});

test("a 429 becomes rate-limited with the retry hint", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps"
        ? { body: CAPS }
        : { status: 429, headers: { "retry-after": "30" } },
    "/clock": {
      status: 429,
      headers: { "retry-after": new Date(2_000_000_000_000).toUTCString() },
    },
  });
  t.after(() => fixture.close());

  // The transport's own retry curve is asserted in http.test.ts; here the
  // question is the hint the adapter reports, so the retry pause is removed.
  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
    retries: 0,
  });
  await assert.rejects(
    indexer.search({ kind: "text", query: "fixture" }),
    (error: unknown) =>
      IndexerError.is(error) && error.kind === "rate-limited" && error.retryAfterMs === 30_000,
  );

  const clocked = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "clocked",
    name: "Clocked",
    url: `${fixture.base}/clock`,
    privacy: "private",
    now: () => 1_999_999_995_000,
    retries: 0,
  });
  await assert.rejects(
    clocked.resolve(`${fixture.base}/clock/file.torrent`),
    (error: unknown) =>
      IndexerError.is(error) && error.kind === "rate-limited" && error.retryAfterMs === 5_000,
  );
});

test("a 404 on resolve is gone, not unavailable", async (t) => {
  const fixture = await startFixture({ "/missing": { status: 404, body: "" } });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });
  await assert.rejects(
    indexer.resolve(`${fixture.base}/missing/release`),
    (error: unknown) => IndexerError.is(error) && error.kind === "gone",
  );
});

test("an HTML page returned instead of a payload is invalid-response", async (t) => {
  const fixture = await startFixture({
    "/html": { headers: { "content-type": "text/html" }, body: HTML_PAGE },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });
  await assert.rejects(
    indexer.resolve(`${fixture.base}/html/file.torrent`),
    (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
  );
});

test("resolve returns torrents, nzbs and magnets, and bounds redirects", async (t) => {
  const fixture = await startFixture({
    "/torrent": { headers: { "content-type": "application/x-bittorrent" }, body: TORRENT },
    "/nzb": { headers: { "content-type": "application/x-nzb" }, body: NZB },
    "/redirect/one": { status: 302, headers: { location: "/redirect/two" } },
    "/redirect/two": { status: 302, headers: { location: "/torrent" } },
    "/loop": { status: 302, headers: { location: "/loop" } },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "public",
  });

  const torrent = await indexer.resolve(`${fixture.base}/torrent`);
  assert.equal(torrent.kind, "torrent");
  assert.equal(Buffer.from(torrent.bytes).toString("latin1"), TORRENT);

  const nzb = await indexer.resolve(`${fixture.base}/nzb`);
  assert.equal(nzb.kind, "nzb");
  assert.ok(Buffer.from(nzb.bytes).toString("utf8").includes("<nzb"));

  const redirected = await indexer.resolve(`${fixture.base}/redirect/one`);
  assert.equal(redirected.kind, "torrent");

  const magnet = "magnet:?xt=urn:btih:aaaabbbbccccddddeeeeffff0000111122223333";
  const direct = await indexer.resolve(magnet);
  assert.deepEqual(direct, { kind: "magnet", uri: magnet });

  await assert.rejects(
    indexer.resolve(`${fixture.base}/loop`),
    (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
  );
  assert.equal(
    fixture.requests.filter((url) => url.pathname === "/loop").length,
    4,
    "the initial request plus three redirects",
  );
});

test("a movie search with no query is a recent-movies feed, not an error", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS } : { body: EMPTY_RSS },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "public",
  });

  const releases = await indexer.search({ kind: "movie" });
  assert.deepEqual(releases, []);

  const search = fixture.requests.find((url) => url.searchParams.get("t") === "movie");
  assert.ok(search !== undefined, "the movie feed was requested");
  assert.equal(search.searchParams.get("q"), null, "no empty q is sent");
});

test("a mode the caps document does not declare is unsupported before any search request", async (t) => {
  const fixture = await startFixture({ "/api": capsRoute });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "public",
  });

  await assert.rejects(
    indexer.search({ kind: "music", query: "artist - album" }),
    (error: unknown) => IndexerError.is(error) && error.kind === "unsupported",
  );
  assert.equal(
    fixture.requests.filter((url) => url.searchParams.get("t") === "music").length,
    0,
  );
});

test("an indexer error document maps to the closed error kinds", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps"
        ? { body: CAPS }
        : { body: '<error code="100" description="Incorrect user credentials"/>' },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  await assert.rejects(
    indexer.search({ kind: "text", query: "fixture" }),
    (error: unknown) =>
      IndexerError.is(error) &&
      error.kind === "auth" &&
      /Incorrect user credentials/.test(error.message),
  );
});

test("the xml reader accepts entities and CDATA but refuses malformed input", () => {
  const document = parseXml(
    '<root attr="a&amp;b"><child><![CDATA[x & <y>]]>tail</child><empty/></root>',
  );
  assert.equal(document.name, "root");
  assert.equal(document.attributes.attr, "a&b");
  assert.equal(childText(document, "child"), "x & <y>tail");
  assert.equal(localName("torznab:attr"), "attr");

  const malformed = [
    "<a><b></a>",
    "<a>",
    "<a></a><b></b>",
    '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>',
    "<a>&unknown;</a>",
    "<a attribute=unquoted></a>",
    "   ",
  ];
  for (const source of malformed) {
    assert.throws(
      () => parseXml(source),
      (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
      `expected ${JSON.stringify(source)} to be rejected`,
    );
  }

  assert.throws(
    () => parseXml("x".repeat(CONFIG.http.maxXmlBytes.default + 1)),
    (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
    "the byte cap is hard",
  );
  assert.throws(
    () => parseXml("<a>".repeat(XML_MAX_DEPTH + 1) + "</a>".repeat(XML_MAX_DEPTH + 1)),
    (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
    "the depth cap is hard",
  );
});

test("the xml reader's byte cap is the config's http.maxXmlBytes, not a copy beside it", () => {
  const cap = CONFIG.http.maxXmlBytes.default;
  // ASCII, so a string's length is its byte count.
  const body = (length: number) => `<a>${"x".repeat(length - "<a></a>".length)}</a>`;

  const justUnder = body(cap - 1);
  assert.equal(justUnder.length, cap - 1);
  assert.equal(parseXml(justUnder).name, "a", "one byte under the cap parses");

  const atCap = body(cap);
  assert.equal(atCap.length, cap);
  assert.equal(parseXml(atCap).name, "a", "the cap is a ceiling, so exactly the cap parses");

  assert.throws(
    () => parseXml(body(cap + 1)),
    (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
    "one byte over the cap is refused",
  );

  assert.throws(
    () => parseXml("<a>".repeat(XML_MAX_DEPTH + 2) + "</a>".repeat(XML_MAX_DEPTH + 2)),
    (error: unknown) => IndexerError.is(error) && error.kind === "invalid-response",
    "the depth cap still refuses",
  );
});

test("checkIndexer passes a conforming adapter and names a broken one's defects", async (t) => {
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS } : { body: SEARCH_RSS },
  });
  t.after(() => fixture.close());

  const conforming = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });
  assert.deepEqual(await checkIndexer(conforming), []);

  const broken: Indexer = {
    id: "",
    name: "",
    protocol: "gopher" as never,
    privacy: "secret" as never,
    async test(): Promise<void> {
      throw new Error("boom");
    },
    async capabilities() {
      return {
        modes: { search: true, tv: false, movie: false, music: false },
        parameters: [],
        limits: { max: 10, default: 10 },
        categories: [42],
        pagination: "none" as const,
      };
    },
    async search(_request: SearchRequest) {
      return [
        sampleRelease({ id: "same", guid: "same" }),
        sampleRelease({ id: "same", guid: "same" }),
        sampleRelease({ id: "relative", guid: "relative", downloadUrl: "relative/2" }),
      ];
    },
    async resolve() {
      throw new Error("unused");
    },
  };

  const violations = await checkIndexer(broken);
  const checks = violations.map((violation) => violation.check);
  for (const expected of [
    "id",
    "name",
    "protocol",
    "privacy",
    "test",
    "capabilities.categories",
    "search[1].id",
    "search[2].downloadUrl",
  ]) {
    assert.ok(checks.includes(expected), `expected ${expected} in ${checks.join(", ")}`);
  }
});

test("a download link that leaves the origin is refused unless allowlisted", async (t) => {
  const fixture = await startFixture({});
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  await assert.rejects(
    () => indexer.resolve("https://cdn.example.invalid/file.torrent"),
    (error: unknown) =>
      IndexerError.is(error) &&
      error.kind === "unsupported" &&
      /left the configured origin/.test(error.message),
  );

  // The same link resolves once the operator names the host, and nothing about
  // the allowlist loosens the payload validation.
  const torrent = Buffer.from("d8:announce4:http10:aaaaaaaaaae");
  let fetched = 0;
  const allowlisted = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
    downloadHosts: ["cdn.example.invalid"],
    fetch: async () => {
      fetched += 1;
      return new Response(torrent, {
        status: 200,
        headers: { "content-type": "application/x-bittorrent" },
      });
    },
  });

  const payload = await allowlisted.resolve("https://cdn.example.invalid/file.torrent");
  assert.equal(payload.kind, "torrent");
  assert.equal(fetched, 1);
});

test("a metadata address is refused even when the host is allowlisted", async (t) => {
  const fixture = await startFixture({});
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
    downloadHosts: ["169.254.169.254"],
  });

  await assert.rejects(
    () => indexer.resolve("http://169.254.169.254/latest/meta-data/"),
    (error: unknown) =>
      IndexerError.is(error) &&
      error.kind === "unsupported" &&
      /link-local or metadata host/.test(error.message),
  );
});

test("a capability request that redirects off-origin is refused", async (t) => {
  const fixture = await startFixture({
    "/api": {
      status: 302,
      headers: { location: "http://169.254.169.254/caps" },
      body: "",
    },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "fixture",
    name: "Fixture",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  await assert.rejects(
    () => indexer.capabilities(),
    (error: unknown) => IndexerError.is(error) && error.kind === "unsupported",
  );
});

test("a feed longer than the requested limit maps only the page that was asked for", async (t) => {
  const items = Array.from(
    { length: 5 },
    (_, index) =>
      `<item><title>Release.${index}</title><guid isPermaLink="false">limit-${index}</guid>` +
      `<link>https://tracker.test/download/${index}</link></item>`,
  ).join("");
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel><title>Fixture</title>${items}</channel>
</rss>`;
  const fixture = await startFixture({
    "/api": (url) =>
      url.searchParams.get("t") === "caps" ? { body: CAPS } : { body: rss },
  });
  t.after(() => fixture.close());

  const indexer = new TorznabIndexer({
    requestIntervalMs: 0,
    id: "bounded-feed",
    name: "Bounded Feed",
    url: `${fixture.base}/api`,
    privacy: "private",
  });

  const releases = await indexer.search({ kind: "text", query: "Release", limit: 2 });
  assert.deepEqual(
    releases.map((entry) => entry.title),
    ["Release.0", "Release.1"],
    "feed order is preserved and the tail past the limit is never mapped",
  );
});
