/**
 * Source-aware radio catalogue routes and the radio settings write they feed.
 *
 * The registry is faked at the HTTP module boundary so the spec proves query
 * parsing, refusals and persistence without touching Sveriges Radio or a
 * Radio Browser mirror.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  patchJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

interface SeenQuery {
  readonly source: string;
  readonly query: unknown;
}

let app: E2eApp;
let fail = false;
const seen: SeenQuery[] = [];

const SR_P3 = {
  ref: "sr:164",
  source: "sr",
  id: "164",
  name: "P3",
  country: "SE",
  language: "sv",
  type: "Rikskanal",
  tags: [],
  homepage: "https://sverigesradio.se/p3",
};

const RB_ONE = {
  ref: "radio-browser:abc-def",
  source: "radio-browser",
  id: "abc-def",
  name: "Global FM",
  country: "SE",
  language: "sv",
  type: "MP3 128 kbps",
  tags: ["rock"],
  homepage: "",
};

before(async () => {
  app = await startE2eApp({
    app: {
      radio: {
        sources: () => [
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
        ],
        listStations: async (sourceId, query) => {
          if (fail) throw new Error("provider down");
          if (sourceId === "missing") throw new RangeError("unknown radio source: missing");
          seen.push({ source: sourceId, query });
          return sourceId === "sr" ? [SR_P3] : [RB_ONE];
        },
        resolveStations: async (refs) => ({
          stations: new Map(
            [SR_P3, RB_ONE]
              .filter((station) => refs.includes(station.ref))
              .map((station) => [station.ref, station]),
          ),
          failures: refs.includes("bad")
            ? [{ ref: "bad", source: "", message: "not a source-qualified station reference" }]
            : [],
        }),
      },
    },
  });
});

after(async () => {
  await app.close();
});

test("GET /api/radio/sources lists each source's capabilities", async () => {
  const response = await callJson(app, "/api/radio/sources");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.sources, [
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

test("GET /api/radio/stations validates and forwards the picker query", async () => {
  seen.length = 0;
  const response = await callJson(
    app,
    "/api/radio/stations?source=sr&country=se&language=sv&q=P&limit=5",
  );
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body, { source: "sr", stations: [SR_P3] });
  assert.deepEqual(seen, [
    { source: "sr", query: { country: "SE", language: "sv", search: "P", limit: 5 } },
  ]);

  const missing = await callJson(app, "/api/radio/stations");
  assert.equal(missing.status, 400);
  const badCountry = await callJson(app, "/api/radio/stations?source=sr&country=SWE");
  assert.equal(badCountry.status, 400);
  const badLanguage = await callJson(app, "/api/radio/stations?source=sr&language=!!");
  assert.equal(badLanguage.status, 400);
  const unknown = await callJson(app, "/api/radio/stations?source=missing");
  assert.equal(unknown.status, 400);
});

test("GET /api/radio/stations clamps the limit and reports provider refusals", async () => {
  seen.length = 0;
  const clamped = await callJson(app, "/api/radio/stations?source=radio-browser&limit=9999");
  assert.equal(clamped.status, 200);
  assert.equal((seen[0]?.query as { limit: number }).limit, 100);

  fail = true;
  try {
    const failed = await callJson(app, "/api/radio/stations?source=radio-browser");
    assert.equal(failed.status, 503);
    assert.match(failed.body.error.message, /unavailable/);
  } finally {
    fail = false;
  }
});

test("GET /api/radio/resolve returns known stations and per-ref failures", async () => {
  const response = await callJson(
    app,
    "/api/radio/resolve?refs=sr:164,radio-browser:abc-def,bad",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(
    response.body.stations.map((station: { ref: string }) => station.ref),
    ["sr:164", "radio-browser:abc-def"],
  );
  assert.equal(response.body.failures.length, 1);

  const missing = await callJson(app, "/api/radio/resolve");
  assert.equal(missing.status, 400);
});

test("the picker's source-qualified station settings persist", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "radio.stations", value: ["sr:164", "radio-browser:abc-def"] },
      {
        key: "radio.station_labels",
        value: { "sr:164": "P3", "radio-browser:abc-def": "Global FM" },
      },
      { key: "radio.country", value: "SE" },
      { key: "radio.language", value: "sv" },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));

  const read = await callJson(app, "/api/settings");
  assert.equal(read.status, 200);
  assert.deepEqual(settingValue(read.body, "radio.stations"), [
    "sr:164",
    "radio-browser:abc-def",
  ]);
  assert.deepEqual(settingValue(read.body, "radio.station_labels"), {
    "sr:164": "P3",
    "radio-browser:abc-def": "Global FM",
  });
  assert.equal(settingValue(read.body, "radio.country"), "SE");
  assert.equal(settingValue(read.body, "radio.language"), "sv");
});
