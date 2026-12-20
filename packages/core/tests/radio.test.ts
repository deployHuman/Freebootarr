import assert from "node:assert/strict";
import { test } from "node:test";

import { HttpError } from "../src/http/index.js";
import {
  accumulateRadio,
  countRadioPlays,
  createDefaultRadioRegistry,
  createRadioBrowserSource,
  createSverigesRadioSource,
  formatRadioStationRef,
  parseRadioStationRef,
  RadioRegistry,
  type RadioCataloguePort,
  type RadioEvidencePort,
  type RadioPlay,
  type RadioSource,
  type RadioStation,
  type RadioStationQuery,
} from "../src/radio/index.js";
import { at } from "./support-at.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function failure(status: number): Response {
  return new Response("provider failure", { status });
}

function fakeHttp(handler: (url: URL) => Response | Promise<Response>) {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    calls.push(url.toString());
    return handler(url);
  };
  return { calls, fetch: fetchImpl };
}

test("station refs are source-qualified and round-trip", () => {
  assert.equal(formatRadioStationRef("sr", "164"), "sr:164");
  assert.equal(formatRadioStationRef("radio-browser", "abc-def"), "radio-browser:abc-def");
  assert.deepEqual(parseRadioStationRef("sr:164"), { source: "sr", id: "164" });
  assert.deepEqual(parseRadioStationRef("radio-browser:abc-def"), {
    source: "radio-browser",
    id: "abc-def",
  });
  for (const bad of ["164", ":164", "sr:", "SR:164", "sr:bad id", "sr:164:2"]) {
    assert.equal(parseRadioStationRef(bad), null, `${bad} must be refused`);
  }
});

test("countRadioPlays normalises artist names and accumulateRadio ages by station", () => {
  const plays: RadioPlay[] = [
    { artist: "Beyoncé", playedAt: "" },
    { artist: "BEYONCÉ", playedAt: "" },
    { artist: "  ", playedAt: "" },
  ];
  assert.deepEqual([...countRadioPlays(plays)], [["beyonce", 2]]);

  const history = {
    radio: {
      "sr:164": { beyonce: { "2026-12-04": 1, "2026-12-03": 1, "2026-12-01": 100 } },
      "sr:2576": { "ac dc": { "2026-12-04": 9 } },
      "sr:999": { removed: { "2026-12-04": 50 } },
    },
  };
  const result = accumulateRadio(
    history,
    "2026-12-05",
    3,
    new Map([
      ["sr:164", new Map([["Beyoncé", 2]])],
      ["sr:2576", new Map([["AC/DC", 3]])],
    ]),
  );
  assert.equal(result.combined.get("beyonce"), 4);
  assert.equal(result.combined.get("ac dc"), 12);
  assert.equal(result.combined.has("removed"), false, "removed stations age out immediately");
  assert.equal(result.perStation.get("sr:164")?.get("beyonce"), 4);
  assert.equal(result.perStation.get("sr:2576")?.get("ac dc"), 12);
  assert.deepEqual(result.history.radio["sr:164"]?.beyonce, {
    "2026-12-05": 2,
    "2026-12-04": 1,
    "2026-12-03": 1,
  });
  assert.equal(history.radio["sr:164"].beyonce["2026-12-01"], 100, "input is not mutated");
});

test("Sveriges Radio lists channels, filters searches and resolves ids", async () => {
  const http = fakeHttp((url) => {
    if (url.searchParams.get("page") === "1") {
      return jsonResponse({
        channels: [
          { id: 164, name: "P3", channeltype: "Rikskanal", siteurl: "https://sr.test/p3" },
          { id: 164, name: "Duplicate" },
          { id: "bad", name: "Bad" },
          { id: 132, name: "P1", channeltype: "Rikskanal" },
        ],
        pagination: { page: 1, totalpages: 2 },
      });
    }
    return jsonResponse({
      channels: [{ id: 2576, name: "P3 Din gata", channeltype: "Fler kanaler" }],
      pagination: { page: 2, totalpages: 2 },
    });
  });
  const source = createSverigesRadioSource({ fetch: http.fetch, baseUrl: "https://sr.test/api/v2" });
  assert.ok(source.catalogue);
  assert.ok(source.evidence);

  const all = await source.catalogue.listStations({ country: "SE", limit: 10 });
  assert.deepEqual(
    all.map((station) => [station.ref, station.name, station.country, station.language]),
    [
      ["sr:164", "P3", "SE", "sv"],
      ["sr:132", "P1", "SE", "sv"],
      ["sr:2576", "P3 Din gata", "SE", "sv"],
    ],
  );
  assert.equal(at(all, 0).homepage, "https://sr.test/p3");
  assert.equal(http.calls.length, 2);

  const filtered = await source.catalogue.listStations({ search: "din gata", limit: 10 });
  assert.deepEqual(filtered.map((station) => station.ref), ["sr:2576"]);
  assert.deepEqual(await source.catalogue.listStations({ country: "US", limit: 10 }), []);

  const resolved = await source.catalogue.resolveStations(["164", "9999"]);
  assert.deepEqual([...resolved.keys()], ["sr:164"]);
});

test("Sveriges Radio evidence parses playlist stamps and keeps the requested window", async () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const nowMs = now.getTime();
  const http = fakeHttp(() =>
    jsonResponse({
      song: [
        { artist: "Beyoncé", starttimeutc: `/Date(${nowMs - 2 * 3_600_000})/` },
        { artist: "Beyoncé", starttimeutc: String(nowMs - 3 * 3_600_000) },
        { artist: "AC/DC", starttimeutc: `/Date(${nowMs - 48 * 3_600_000})/` },
        { artist: "Sigur Rós" },
        { artist: "   " },
      ],
    }),
  );
  const source = createSverigesRadioSource({ fetch: http.fetch, baseUrl: "https://sr.test/api/v2" });
  assert.ok(source.evidence);
  const ref = parseRadioStationRef("sr:164");
  assert.ok(ref);
  const plays = await source.evidence.fetchPlays(ref, { hours: 24, now });
  assert.deepEqual(plays.map((play) => play.artist), ["Beyoncé", "Beyoncé", "Sigur Rós"]);
  assert.equal(plays.filter((play) => play.playedAt.length > 0).length, 2);
  const url = new URL(at(http.calls, 0));
  assert.equal(url.pathname, "/api/v2/playlists/getplaylistbychannelid");
  assert.equal(url.searchParams.get("id"), "164");
  assert.equal(url.searchParams.get("size"), "100");
  assert.equal(url.searchParams.get("format"), "json");
});

test("Radio Browser queries the directory, widens a language filter and resolves UUIDs", async () => {
  const http = fakeHttp((url) => {
    if (url.pathname === "/json/stations/search") {
      if (url.searchParams.get("languagecodes") === "en") {
        return jsonResponse([]);
      }
      return jsonResponse([
        {
          stationuuid: "abc-def",
          name: "  Test FM  ",
          countrycode: "se",
          languagecodes: "sv,eng",
          tags: "rock, pop",
          codec: "MP3",
          bitrate: 128,
          homepage: "https://test.fm",
        },
        { stationuuid: "", name: "Bad" },
      ]);
    }
    if (url.pathname === "/json/stations/byuuid") {
      return jsonResponse([{ stationuuid: "abc-def", name: "Test FM" }]);
    }
    return failure(404);
  });
  const source = createRadioBrowserSource({
    fetch: http.fetch,
    mirrors: ["https://rb.test"],
  });
  assert.ok(source.catalogue);
  assert.equal(source.evidence, undefined);

  const stations = await source.catalogue.listStations({
    country: "se",
    language: "sv-SE",
    search: "test",
    limit: 5,
  });
  assert.equal(stations.length, 1);
  assert.deepEqual(stations[0], {
    ref: "radio-browser:abc-def",
    source: "radio-browser",
    id: "abc-def",
    name: "Test FM",
    country: "SE",
    language: "sv",
    type: "MP3 128 kbps",
    tags: ["rock", "pop"],
    homepage: "https://test.fm",
  });
  const first = new URL(at(http.calls, 0));
  assert.equal(first.searchParams.get("countrycode"), "SE");
  assert.equal(first.searchParams.get("languagecodes"), "sv");
  assert.equal(first.searchParams.get("name"), "test");
  assert.equal(first.searchParams.get("hidebroken"), "true");
  assert.equal(first.searchParams.get("order"), "votes");
  assert.equal(first.searchParams.get("limit"), "5");

  http.calls.length = 0;
  const widened = await source.catalogue.listStations({
    country: "SE",
    language: "en",
    limit: 5,
  });
  assert.equal(widened[0]?.name, "Test FM");
  assert.equal(http.calls.length, 2);
  assert.equal(new URL(at(http.calls, 1)).searchParams.has("languagecodes"), false);

  const resolved = await source.catalogue.resolveStations(["abc-def", "missing"]);
  assert.deepEqual([...resolved.keys()], ["radio-browser:abc-def"]);
});

test("Radio Browser tries the next mirror and refuses a malformed station list", async () => {
  const http = fakeHttp((url) => {
    if (url.hostname === "down.test") return failure(503);
    return jsonResponse([{ stationuuid: "abc-def", name: "Test FM" }]);
  });
  const source = createRadioBrowserSource({
    fetch: http.fetch,
    mirrors: ["https://down.test", "https://up.test"],
  });
  assert.ok(source.catalogue);
  const stations = await source.catalogue.listStations({ limit: 1 });
  assert.equal(stations[0]?.ref, "radio-browser:abc-def");
  assert.ok(http.calls.some((call) => call.includes("down.test")));
  assert.ok(http.calls.some((call) => call.includes("up.test")));

  const malformed = createRadioBrowserSource({
    fetch: fakeHttp(() => jsonResponse({ stations: [] })).fetch,
    mirrors: ["https://bad.test"],
  });
  assert.ok(malformed.catalogue);
  await assert.rejects(
    malformed.catalogue.listStations({ limit: 1 }),
    (error: unknown) => HttpError.is(error) && error.kind === "invalid-response",
  );
});

test("the registry caches catalogue reads, reports failures and skips directory-only evidence", async () => {
  let listed = 0;
  const catalogue: RadioCataloguePort = {
    listStations: async (query: RadioStationQuery) => {
      listed += 1;
      return [
        {
          ref: `fake:${query.limit}`,
          source: "fake",
          id: String(query.limit),
          name: "Fake",
          country: "SE",
          language: "sv",
          type: "",
          tags: [],
          homepage: "",
        },
      ];
    },
    resolveStations: async (ids) => {
      if (ids.includes("boom")) throw new Error("resolve failed");
      const map = new Map<string, RadioStation>();
      for (const id of ids) {
        map.set(`fake:${id}`, {
          ref: `fake:${id}`,
          source: "fake",
          id,
          name: `Fake ${id}`,
          country: "SE",
          language: "sv",
          type: "",
          tags: [],
          homepage: "",
        });
      }
      return map;
    },
  };
  const evidence: RadioEvidencePort = {
    fetchPlays: async (ref) => {
      if (ref.id === "broken") throw new Error("playlist failed");
      return [{ artist: "Beyoncé", playedAt: "" }];
    },
  };
  const directoryOnly: RadioSource = {
    id: "directory",
    label: "Directory",
    countries: [],
    catalogue: {
      listStations: async () => [],
      resolveStations: async () => new Map(),
    },
  };
  let now = 1_000;
  const registry = new RadioRegistry({
    sources: [
      {
        id: "fake",
        label: "Fake",
        countries: ["SE"],
        catalogue,
        evidence,
      },
      directoryOnly,
    ],
    cacheTtlMs: 100,
    clock: () => now,
  });

  assert.deepEqual(registry.listSources(), [
    { id: "fake", label: "Fake", countries: ["SE"], catalogue: true, evidence: true },
    { id: "directory", label: "Directory", countries: [], catalogue: true, evidence: false },
  ]);

  await registry.listStations("fake", { limit: 2 });
  await registry.listStations("fake", { limit: 2 });
  assert.equal(listed, 1, "the catalogue response is cached");
  now = 1_100;
  await registry.listStations("fake", { limit: 2 });
  assert.equal(listed, 2, "the cache expires at its TTL");

  const resolved = await registry.resolveStations(["fake:ok", "directory:x", "bad"]);
  assert.ok(resolved.stations.has("fake:ok"));
  assert.equal(resolved.stations.has("directory:x"), false);
  assert.equal(resolved.failures.length, 1);
  const failedResolve = await registry.resolveStations(["fake:boom"]);
  assert.equal(failedResolve.failures.length, 1);

  const result = await registry.fetchPlays(
    ["fake:ok", "fake:broken", "directory:x", "bad"],
    { hours: 24, now: new Date("2026-12-05T12:00:00Z") },
  );
  assert.equal(result.byStation.get("fake:ok")?.get("beyonce"), 1);
  assert.equal(result.byStation.get("fake:broken")?.size, 0);
  assert.equal(result.byStation.has("directory:x"), false);
  assert.equal(result.failures.length, 3);
});

test("the catalogue memo is bounded by its entry ceiling and byte budget", async () => {
  let listed = 0;
  const catalogue: RadioCataloguePort = {
    listStations: async (query) => {
      listed += 1;
      const id = query.search ?? "x";
      return [
        {
          ref: `fake:${id}`,
          source: "fake",
          id,
          name: id,
          country: "",
          language: "",
          type: "",
          tags: [],
          homepage: "",
        },
      ];
    },
    resolveStations: async () => new Map(),
  };
  const source: RadioSource = { id: "fake", label: "Fake", countries: [], catalogue };
  const registry = new RadioRegistry({
    sources: [source],
    cacheTtlMs: 10_000,
    cacheMaxEntries: 2,
    clock: () => 0,
  });

  await registry.listStations("fake", { search: "a", limit: 1 });
  await registry.listStations("fake", { search: "b", limit: 1 });
  await registry.listStations("fake", { search: "c", limit: 1 });
  await registry.listStations("fake", { search: "a", limit: 1 });
  assert.equal(listed, 4, "the oldest entry was evicted instead of kept for ever");

  const bytesBounded = new RadioRegistry({
    sources: [source],
    cacheTtlMs: 10_000,
    cacheMaxEntries: 10,
    cacheMaxBytes: 64,
    clock: () => 0,
  });
  const big = "z".repeat(128);
  await bytesBounded.listStations("fake", { search: big, limit: 1 });
  await bytesBounded.listStations("fake", { search: big, limit: 1 });
  assert.equal(listed, 6, "an entry over the byte budget is not retained");
});

test("the default registry exposes both built-in sources", () => {
  const registry = createDefaultRadioRegistry({
    fetch: fakeHttp(() => failure(500)).fetch,
    cacheTtlMs: 0,
    radioBrowserMirrors: ["https://rb.test"],
  });
  assert.deepEqual(registry.listSources(), [
    {
      id: "sr",
      label: "Sveriges Radio",
      countries: ["SE"],
      catalogue: true,
      evidence: true,
    },
    {
      id: "radio-browser",
      label: "Radio Browser",
      countries: [],
      catalogue: true,
      evidence: false,
    },
  ]);
});
