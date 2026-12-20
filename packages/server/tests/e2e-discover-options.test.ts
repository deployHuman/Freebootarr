/**
 * The Discover settings pickers' options route and the locale validators over
 * HTTP. The static vocabulary is always served; a configured TMDB provider
 * refreshes names/tags through its cache, and its outage falls back quietly.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { callJson, patchJson, settingValue, startE2eApp } from "./e2e-support.js";

function fakeTmdb(): { readonly fetch: typeof fetch; readonly paths: string[] } {
  const paths: string[] = [];
  const fetchImpl = (async (input: unknown): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url: string }).url,
    );
    paths.push(url.pathname);
    const body = url.pathname.endsWith("/configuration/countries")
      ? [{ iso_3166_1: "SE", english_name: "Sweden (TMDB)", native_name: "Sverige" }]
      : ["en-US", "sv-SE", "pt-BR"];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, paths };
}

test("discover options serve the built-in vocabularies without TMDB", async () => {
  const app = await startE2eApp({
    setup: () => ({ metadata: { providers: new Map(), unavailable: [] } }),
  });
  try {
    const response = await callJson(app, "/api/discover/options");
    assert.equal(response.status, 200);
    assert.equal(response.body.source, "builtin");
    assert.ok(response.body.regions.some((entry: any) => entry.code === "SE" && entry.name === "Sweden"));
    assert.ok(response.body.regions.some((entry: any) => entry.code === "XK"));
    assert.ok(response.body.languages.some((entry: any) => entry.code === "sv-SE"));
    assert.equal((await callJson(app, "/api/discover/options", { method: "POST" })).status, 405);
  } finally {
    await app.close();
  }
});

test("discover options refresh from TMDB through the provider cache", async () => {
  const tmdb = fakeTmdb();
  const app = await startE2eApp({
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            core.TMDB_PROVIDER_ID,
            new core.TmdbProvider({
              apiKey: "test-api-key-0123456789",
              fetch: tmdb.fetch,
              requestIntervalMs: 0,
            }),
          ],
        ]),
      },
    }),
  });
  try {
    const response = await callJson(app, "/api/discover/options");
    assert.equal(response.status, 200);
    assert.equal(response.body.source, "tmdb");
    assert.ok(
      response.body.regions.some((entry: any) => entry.code === "SE" && entry.name === "Sweden (TMDB)"),
    );
    assert.ok(response.body.regions.some((entry: any) => entry.code === "AX"));
    assert.ok(response.body.languages.some((entry: any) => entry.code === "pt-BR"));
    const before = tmdb.paths.length;
    await callJson(app, "/api/discover/options");
    assert.equal(tmdb.paths.length, before, "the second request is served from the provider cache");
  } finally {
    await app.close();
  }
});

test("discover region and language writes validate while the settings page reads them", async () => {
  const app = await startE2eApp();
  try {
    const read = await callJson(app, "/api/settings");
    assert.equal(read.status, 200);
    const region = read.body.settings.find((entry: any) => entry.key === "discover.region");
    const language = read.body.settings.find((entry: any) => entry.key === "discover.language");
    assert.equal(region.kind, "region");
    assert.equal(region.group, "discover");
    assert.equal(language.kind, "language");
    assert.equal(language.group, "tmdb");

    const invalid = await patchJson(app, "/api/settings", {
      updates: [
        { key: "discover.region", value: "Sweden" },
        { key: "discover.language", value: "swedish" },
      ],
    });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.body.error.details.some((entry: any) => entry.path === "discover.region"));
    assert.ok(invalid.body.error.details.some((entry: any) => entry.path === "discover.language"));

    const valid = await patchJson(app, "/api/settings", {
      updates: [
        { key: "discover.region", value: "SE" },
        { key: "discover.language", value: "sv-SE" },
      ],
    });
    assert.equal(valid.status, 200, JSON.stringify(valid.body));
    const saved = await callJson(app, "/api/settings");
    assert.equal(settingValue(saved.body, "discover.region"), "SE");
    assert.equal(settingValue(saved.body, "discover.language"), "sv-SE");

    const fractional = await patchJson(app, "/api/settings", {
      updates: [{ key: "discover.shelf_size", value: 20.5 }],
    });
    assert.equal(fractional.status, 400);
  } finally {
    await app.close();
  }
});
