/**
 * The parser and metadata surfaces over HTTP.
 *
 * The parser is pure and needs no seam: the route is driven with two names that
 * are awkward on purpose (a long TV release and a bracketed anime name) and the
 * answer is read back as the fields the parser publishes, not as a status.
 * A name the parser cannot identify is a 200 with `ok: false` — the caller
 * asked a valid question — while a missing name is the 400 that says the caller
 * made a mistake.
 *
 * The metadata routes take `MetadataDeps`, and `AppOptions.metadata` is that
 * seam. So this file has two halves. The first injects an empty configuration
 * and pins the honest answers for it — an empty provider list, an absent
 * `unavailable` list, and the 503 that says nothing is configured. A default
 * install is no longer that shape: MusicBrainz is built from a defaulted
 * contact, and that half is pinned by `e2e-metadata-settings.test.ts`. The
 * second starts a second app with a fake provider and drives a *configured*
 * provider's search and lookup.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const TV_NAME = "The.Show.S02E03.1080p.WEB-DL.DDP5.1.H.264-GROUP";
const ANIME_NAME = "[SubsPlease] Sousou no Frieren - 12 (1080p) [ABCD1234]";

let app: E2eApp;

before(async () => {
  // An empty injected configuration, not an empty environment: the default
  // resolver always builds MusicBrainz, so "nothing configured" is only
  // reachable through the seam.
  app = await startE2eApp({
    setup: () => ({ metadata: { providers: new Map() } }),
  });
});

after(async () => {
  await app.close();
});

test("GET parses an awkward TV name and publishes its fields", async () => {
  const parsed = await callJson(app, `/api/parse?name=${encodeURIComponent(TV_NAME)}`);
  assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
  assert.equal(parsed.body.ok, true);
  assert.equal(parsed.body.input.name, TV_NAME);

  const release = parsed.body.release;
  assert.equal(release.title, "The Show");
  assert.deepEqual(release.seasons, [2]);
  assert.deepEqual(release.episodes, [3]);
  assert.equal(release.quality.resolution.value, "1080p");
  assert.equal(release.quality.source.value, "web");
  assert.equal(release.group.name, "GROUP");
  assert.equal(release.parse.grammar, "episode-season");
  assert.equal(release.parse.match, "S02E03");
  assert.equal(typeof parsed.body.confidence, "number");
});

test("POST parses a bracketed anime name and merges directory context", async () => {
  const anime = await postJson(app, "/api/parse", { name: ANIME_NAME });
  assert.equal(anime.status, 200, JSON.stringify(anime.body));
  assert.equal(anime.body.ok, true);
  assert.equal(anime.body.release.title, "Sousou no Frieren");
  assert.equal(anime.body.release.absolute, 12);
  assert.deepEqual(anime.body.release.seasons, []);
  assert.deepEqual(anime.body.release.episodes, []);
  assert.equal(anime.body.release.group.name, "SubsPlease");
  assert.equal(anime.body.release.group.source, "bracket");
  assert.equal(anime.body.release.parse.grammar, "anime-absolute");

  // A bare technical name beside a season folder is the case that turns an
  // unparseable file into a placeable episode; the level proves the merge.
  const contextual = await postJson(app, "/api/parse", {
    name: "1080p",
    directory: "Some.Show.S02.1080p.WEB-DL",
  });
  assert.equal(contextual.status, 200, JSON.stringify(contextual.body));
  assert.equal(contextual.body.ok, true);
  assert.equal(contextual.body.release.title, "Some Show");
  assert.deepEqual(contextual.body.release.seasons, [2]);
  assert.equal(contextual.body.release.flags.seasonPack, true);
  assert.equal(contextual.body.release.quality.source.value, "web");
  assert.equal(contextual.body.release.quality.resolution.value, "1080p");
  assert.equal(contextual.body.release.parse.level, "directory+file");
});

test("an unparseable name is an answer, a missing name is a 400, and the verb is bounded", async () => {
  const refused = await callJson(app, "/api/parse?name=1080p");
  assert.equal(refused.status, 200, JSON.stringify(refused.body));
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.reason, "no-grammar");
  assert.equal(typeof refused.body.detail, "string");

  const missing = await callJson(app, "/api/parse");
  assert.equal(missing.status, 400, JSON.stringify(missing.body));
  assert.match(String(missing.body.error.message), /name/);

  const emptyPost = await postJson(app, "/api/parse", {});
  assert.equal(emptyPost.status, 400, JSON.stringify(emptyPost.body));
  assert.match(String(emptyPost.body.error.message), /name/);

  const notAnObject = await callJson(app, "/api/parse", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify("just a name"),
  });
  assert.equal(notAnObject.status, 400, JSON.stringify(notAnObject.body));
  assert.match(String(notAnObject.body.error.message), /JSON object/);

  const invalidJson = await callJson(app, "/api/parse", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  assert.equal(invalidJson.status, 400, JSON.stringify(invalidJson.body));
  assert.match(String(invalidJson.body.error.message), /valid JSON/);

  const wrongMethod = await callJson(app, "/api/parse", { method: "PUT" });
  assert.equal(wrongMethod.status, 405, JSON.stringify(wrongMethod.body));
  assert.equal(wrongMethod.headers.get("allow"), "GET, POST");
});

test("an injected empty configuration reports no providers and no absences", async () => {
  const providers = await callJson(app, "/api/metadata");
  assert.equal(providers.status, 200, JSON.stringify(providers.body));
  assert.deepEqual(providers.body.providers, []);
  // `undefined` is the injected-dependency answer: the caller supplied the
  // whole configuration, so nothing is named as missing behind its back.
  assert.equal(providers.body.unavailable, undefined);
});

test("every route for an absent provider answers 503 with the reason", async () => {
  const search = await callJson(
    app,
    "/api/metadata/musicbrainz/search?kind=artist&artist=Bj%C3%B6rk",
  );
  assert.equal(search.status, 503, JSON.stringify(search.body));
  assert.match(String(search.body.error.message), /metadata provider musicbrainz is not available/);
  assert.match(String(search.body.error.message), /no provider is configured for it/);

  const entity = await callJson(app, "/api/metadata/tmdb/entity?kind=movie&id=550");
  assert.equal(entity.status, 503, JSON.stringify(entity.body));
  assert.match(String(entity.body.error.message), /metadata provider tmdb is not available/);
  assert.match(String(entity.body.error.message), /no provider is configured for it/);

  const aliases = await callJson(
    app,
    "/api/metadata/unknown/aliases?kind=artist&id=e2e-mbid",
  );
  assert.equal(aliases.status, 503, JSON.stringify(aliases.body));
  assert.match(String(aliases.body.error.message), /no provider is configured for it/);

  const wrongMethod = await callJson(app, "/api/metadata", { method: "POST" });
  assert.equal(wrongMethod.status, 405, JSON.stringify(wrongMethod.body));
  assert.equal(wrongMethod.headers.get("allow"), "GET");

  const wrongProviderMethod = await callJson(
    app,
    "/api/metadata/musicbrainz/search?kind=artist&artist=x",
    { method: "PUT" },
  );
  assert.equal(wrongProviderMethod.status, 405, JSON.stringify(wrongProviderMethod.body));
  assert.equal(wrongProviderMethod.headers.get("allow"), "GET");
});

/**
 * A configured provider, driven through the app rather than called directly.
 *
 * The two apps exist because `startE2eApp` sets the state directory once per
 * call: the fake provider needs its own database, and the first app's provider
 * list must stay empty so the missing-credential assertions keep meaning what
 * they say.
 */
test("a configured provider answers search and lookup over HTTP", async () => {
  const seen: unknown[] = [];
  const fake = {
    id: "fake",
    async search(kind: string, query: unknown) {
      seen.push({ kind, query });
      return [
        {
          provider: "fake",
          providerId: "fake-1",
          kind,
          name: "Fixture Album",
          sortName: "Fixture Album",
          disambiguation: null,
          score: 100,
          confidence: 1,
          artist: "Fixture Artist",
          date: null,
          primaryType: "Album",
          secondaryTypes: [],
          matchedAlias: null,
        },
      ];
    },
    async lookup(subject: unknown) {
      seen.push({ lookup: subject });
      return { provider: "fake", providerId: "fake-1", name: "Fixture Album" };
    },
    async aliases() {
      return [];
    },
  };

  const withProvider = await startE2eApp({
    env: { FREEBOOTARR_CONTACT_URL: "", FREEBOOTARR_TMDB_API_KEY: "" },
    app: { metadata: { providers: new Map([["fake", fake as never]]) } },
  });
  try {
    const found = await callJson(
      withProvider,
      "/api/metadata/fake/search?kind=release-group&title=Fixture&limit=5",
    );
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.equal(found.body.provider, "fake");
    assert.equal(found.body.candidates.length, 1);
    assert.equal(found.body.candidates[0].providerId, "fake-1");
    assert.deepEqual(seen[0], {
      kind: "release-group",
      query: { title: "Fixture", limit: 5 },
    });

    const entity = await callJson(withProvider, "/api/metadata/fake/entity?kind=release-group&id=fake-1");
    assert.equal(entity.status, 200, JSON.stringify(entity.body));
    assert.equal(entity.body.provider, "fake");

    // The provider list is the seam's own proof: the same app that answers from
    // the fake must also name it.
    const listed = await callJson(withProvider, "/api/metadata");
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.providers, ["fake"]);
  } finally {
    await withProvider.close();
  }
});
