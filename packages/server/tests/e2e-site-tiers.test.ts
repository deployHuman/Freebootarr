/**
 * Per-media ordered site tiers through the real app.
 *
 * `media.<type>.indexers.tiers` is an ordered list of tiers; each tier is a
 * group of sites queried together. The spec proves the setting persists and
 * validates over HTTP, `/api/search` stops at the first tier that returns a
 * candidate and reports every site not asked, and the compat release route
 * follows the same tiers.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const STUB_ORIGIN = "https://site-tiers-stub.test";

const SITE_IDS = ["site-a", "site-b", "site-c"] as const;
const SITE_NAMES: Readonly<Record<(typeof SITE_IDS)[number], string>> = {
  "site-a": "Site A",
  "site-b": "Site B",
  "site-c": "Site C",
};

let app: E2eApp;
let requests: string[] = [];
const siteResults = new Map<string, readonly Record<string, unknown>[]>();
const realFetch = globalThis.fetch;

function row(site: string): Record<string, unknown> {
  return {
    name: `Routing Film ${site} 2026 1080p WEB-DL`,
    link: `/d/${site}-routing-film.torrent?token=fixture`,
    size: "700 MB",
    category: "movies",
  };
}

function definitionDocument(id: string, pathPrefix: string): Record<string, unknown> {
  return {
    version: 1,
    id,
    name: `Stub ${id}`,
    protocol: "torrent",
    privacy: "public",
    baseUrl: STUB_ORIGIN,
    capabilities: {
      modes: { search: true, movie: true, tv: true, music: true },
      defaultLimit: 10,
      maxLimit: 50,
      categories: [100, 200, 300],
    },
    request: {
      path: `${pathPrefix}/search?q={query}&limit={limit}&cat={categories}`,
    },
    categories: [
      { canonical: 100, site: "movies" },
      { canonical: 200, site: "tv" },
      { canonical: 300, site: "music" },
    ],
    rows: {
      at: "data.results",
      fields: {
        title: { path: "name" },
        downloadUrl: { path: "link" },
        size: { path: "size", transform: "size" },
      },
    },
  };
}

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(STUB_ORIGIN)) {
      requests.push(url);
      const path = new URL(url).pathname;
      const site = SITE_IDS.find((id) => path.startsWith(`/${id}/`));
      const results = site === undefined ? [] : (siteResults.get(site) ?? []);
      return new Response(JSON.stringify({ data: { results } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  };

  app = await startE2eApp({
    env: { FREEBOOTARR_CONTACT_URL: "", FREEBOOTARR_TMDB_API_KEY: "" },
  });
});

after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
});

async function storeSite(id: string): Promise<void> {
  const definition = await postJson(app, "/api/definitions", definitionDocument(`stub-${id}`, `/${id}`));
  assert.equal(definition.status, 201, JSON.stringify(definition.body));
  const created = await postJson(app, "/api/providers", {
    id,
    kind: "site",
    implementation: "definition",
    name: SITE_NAMES[id as (typeof SITE_IDS)[number]],
    settings: { definitionId: `stub-${id}` },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
}

async function setTiers(type: "movie" | "tv" | "music", tiers: readonly (readonly string[])[]): Promise<void> {
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: `media.${type}.indexers.tiers`, value: tiers.map((tier) => [...tier]) }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
}

function pathsOf(urls: readonly string[]): string[] {
  return urls.map((url) => new URL(url).pathname);
}

function hasPath(paths: readonly string[], site: string): boolean {
  return paths.some((path) => path.startsWith(`/${site}/`));
}

test("the tier list is published, persisted and validated per media type", async () => {
  const settings = await callJson(app, "/api/settings");
  assert.equal(settings.status, 200);
  const entries = settings.body.settings as {
    key: string;
    kind: string;
    itemKind: string | null;
    scope: string;
    group: string;
    default: unknown;
  }[];
  for (const type of ["music", "movie", "tv"] as const) {
    const entry = entries.find((candidate) => candidate.key === `media.${type}.indexers.tiers`);
    assert.ok(entry !== undefined, `missing media.${type}.indexers.tiers`);
    assert.equal(entry.kind, "tiers");
    assert.equal(entry.itemKind, null);
    assert.equal(entry.scope, type);
    assert.equal(entry.group, "media");
    assert.deepEqual(entry.default, []);
  }

  for (const value of [
    "site-a",
    ["site-a"],
    [[]],
    [[""]],
    [["site-a", "site-a"]],
    [["site-a"], ["site-a"]],
    [[42]],
  ]) {
    const refused = await patchJson(app, "/api/settings", {
      updates: [{ key: "media.movie.indexers.tiers", value }],
    });
    assert.equal(refused.status, 400, `${JSON.stringify(value)} should be refused`);
  }
  assert.deepEqual(settingValue((await callJson(app, "/api/settings")).body, "media.movie.indexers.tiers"), []);

  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.indexers.tiers", value: [["site-a"], ["site-b"]] }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  const after = await callJson(app, "/api/settings");
  assert.deepEqual(settingValue(after.body, "media.movie.indexers.tiers"), [
    ["site-a"],
    ["site-b"],
  ]);
  const entry = (after.body.settings as { key: string; isOverride: boolean }[]).find(
    (candidate) => candidate.key === "media.movie.indexers.tiers",
  );
  assert.equal(entry?.isOverride, true);

  await setTiers("movie", []);
});

test("tier one answering stops the walk and lower tiers and outside sites are reported", async () => {
  await storeSite("site-a");
  await storeSite("site-b");
  await storeSite("site-c");
  siteResults.set("site-a", [row("site-a")]);
  siteResults.set("site-b", [row("site-b")]);
  siteResults.set("site-c", [row("site-c")]);

  await setTiers("movie", [["site-a"], ["site-b"]]);
  try {
    requests = [];
    const response = await callJson(app, "/api/search?mode=movie&q=Routing%20Film");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.counts.indexers, 1);
    assert.equal(response.body.outcomes.length, 1);
    assert.equal(response.body.outcomes[0].indexerId, "site-a");
    assert.equal(response.body.outcomes[0].tier, 1);
    assert.deepEqual(response.body.routing, {
      mediaType: "movie",
      setting: "media.movie.indexers.tiers",
      configured: true,
      tiers: [
        {
          tier: 1,
          status: "answered",
          indexerIds: ["site-a"],
          candidateCount: 1,
          answeredByTier: 1,
        },
        {
          tier: 2,
          status: "not-reached",
          indexerIds: ["site-b"],
          candidateCount: 0,
          answeredByTier: 1,
        },
      ],
      unmatched: [],
      skipped: [
        {
          indexerId: "site-b",
          indexerName: "Site B",
          reason: "later-tier-not-reached",
          setting: "media.movie.indexers.tiers",
          tier: 2,
        },
        {
          indexerId: "site-c",
          indexerName: "Site C",
          reason: "not-in-tiers",
          setting: "media.movie.indexers.tiers",
          tier: null,
        },
      ],
    });

    const paths = pathsOf(requests);
    assert.equal(hasPath(paths, "site-a"), true);
    assert.equal(hasPath(paths, "site-b"), false);
    assert.equal(hasPath(paths, "site-c"), false);
  } finally {
    await setTiers("movie", []);
  }
});

test("an empty first tier falls through to the second tier", async () => {
  siteResults.set("site-a", []);
  siteResults.set("site-b", [row("site-b")]);
  siteResults.set("site-c", [row("site-c")]);
  await setTiers("movie", [["site-a"], ["site-b"]]);
  try {
    requests = [];
    const response = await callJson(app, "/api/search?mode=movie&q=Routing%20Film");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.counts.indexers, 2);
    assert.deepEqual(
      response.body.outcomes.map((outcome: { indexerId: string; tier: number; status: string; releaseCount: number }) => ({
        id: outcome.indexerId,
        tier: outcome.tier,
        status: outcome.status,
        releaseCount: outcome.releaseCount,
      })),
      [
        { id: "site-a", tier: 1, status: "ok", releaseCount: 0 },
        { id: "site-b", tier: 2, status: "ok", releaseCount: 1 },
      ],
    );
    assert.equal(response.body.routing.tiers[0].status, "empty");
    assert.deepEqual(response.body.routing.tiers[1], {
      tier: 2,
      status: "answered",
      indexerIds: ["site-b"],
      candidateCount: 1,
      answeredByTier: 2,
    });
    assert.deepEqual(
      response.body.routing.skipped.map((site: { indexerId: string; reason: string }) => [site.indexerId, site.reason]),
      [["site-c", "not-in-tiers"]],
    );
    assert.equal(response.body.candidates.length, 1);
    assert.equal(response.body.candidates[0].origin.indexerId, "site-b");
    const paths = pathsOf(requests);
    assert.equal(hasPath(paths, "site-a"), true);
    assert.equal(hasPath(paths, "site-b"), true);
    assert.equal(hasPath(paths, "site-c"), false);
  } finally {
    await setTiers("movie", []);
  }
});

test("a text search has one implicit tier and ignores configured media tiers", async () => {
  for (const id of SITE_IDS) siteResults.set(id, [row(id)]);
  await setTiers("movie", [["site-a"]]);
  try {
    requests = [];
    const response = await callJson(app, "/api/search?mode=text&q=Routing%20Film");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.routing.mediaType, null);
    assert.equal(response.body.routing.setting, null);
    assert.equal(response.body.routing.configured, false);
    assert.equal(response.body.routing.tiers.length, 1);
    assert.equal(response.body.routing.tiers[0].tier, 1);
    assert.equal(response.body.routing.tiers[0].indexerIds.length, 3);
    assert.equal(response.body.outcomes.length, 3);
    assert.ok(response.body.outcomes.every((outcome: { tier: number }) => outcome.tier === 1));
    const paths = pathsOf(requests);
    for (const id of SITE_IDS) assert.equal(hasPath(paths, id), true, `${id} should be asked for text`);
  } finally {
    await setTiers("movie", []);
  }
});

test("a tier list naming no enabled site explains the empty fan-out", async () => {
  await setTiers("movie", [["missing-site"]]);
  try {
    requests = [];
    const response = await callJson(app, "/api/search?mode=movie&q=Routing%20Film");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.counts.indexers, 0);
    assert.deepEqual(response.body.outcomes, []);
    assert.deepEqual(response.body.candidates, []);
    assert.deepEqual(response.body.routing.tiers, [
      {
        tier: 1,
        status: "empty",
        indexerIds: ["missing-site"],
        candidateCount: 0,
        answeredByTier: null,
      },
    ]);
    assert.deepEqual(response.body.routing.unmatched, ["missing-site"]);
    assert.deepEqual(
      response.body.routing.skipped.map((site: { indexerId: string; reason: string }) => [site.indexerId, site.reason]),
      [
        ["site-a", "not-in-tiers"],
        ["site-b", "not-in-tiers"],
        ["site-c", "not-in-tiers"],
      ],
    );
    assert.match(response.body.note, /search order for movie names no enabled site/);
    assert.equal(requests.length, 0);
  } finally {
    await setTiers("movie", []);
  }
});

test("the compat release search follows the same tiers", async () => {
  const decision = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:4242",
    subjectName: "Routing Film",
    action: "import",
    outcome: "approved",
  });
  assert.equal(decision.status, 201, JSON.stringify(decision.body));
  const placement = app.core.recordLibraryPlacements({
    decisionId: decision.body.decision.id as number,
    placements: [{ path: "/library/Routing Film/Routing Film.mkv", bytes: 123, how: "link" }],
  });
  const movieId = placement[0]?.entry.id;
  assert.ok(movieId !== undefined, "the decision placement wrote a library row");

  await setTiers("movie", [["site-a"], ["site-b"]]);
  try {
    siteResults.set("site-a", [row("site-a")]);
    siteResults.set("site-b", [row("site-b")]);
    requests = [];
    const routed = await callJson(app, `/api/v3/release?movieId=${movieId}`);
    assert.equal(routed.status, 200, JSON.stringify(routed.body));
    assert.equal(Array.isArray(routed.body), true);
    const paths = pathsOf(requests);
    assert.equal(hasPath(paths, "site-a"), true);
    assert.equal(hasPath(paths, "site-b"), false);

    siteResults.set("site-a", []);
    requests = [];
    const fellThrough = await callJson(app, `/api/v3/release?movieId=${movieId}`);
    assert.equal(fellThrough.status, 200, JSON.stringify(fellThrough.body));
    const fallbackPaths = pathsOf(requests);
    assert.equal(hasPath(fallbackPaths, "site-a"), true);
    assert.equal(hasPath(fallbackPaths, "site-b"), true);
    assert.equal(fellThrough.body.length, 1);
  } finally {
    await setTiers("movie", []);
  }
});
