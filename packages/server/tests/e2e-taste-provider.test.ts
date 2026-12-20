/**
 * The taste routes with a provider that answers.
 *
 * `e2e-taste` pins the absent-provider behaviour; this file pins the three
 * places a configured provider matters: a pasted id is named on save, a
 * resolved id fills a legacy row's stored name, and a search hit carries the
 * identity facts a picker shows.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { ProviderError, type MetadataProvider, type ProviderEntity } from "@freebootarr/core";

import {
  callJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const SAVED = "27617f1f-2a7b-44df-b345-0aedde68d28a";
const LEGACY = "9acaf734-b380-4c48-954c-a2cf1d7990a9";
const OUTAGE = "11111111-2222-3333-4444-555555555555";
const DETAILS = "33333333-4444-5555-6666-777777777777";

/** The query and the id that make the fake behave like an unreachable host. */
const DOWN_QUERY = "unreachable";

let app: E2eApp;

function artistEntity(providerId: string): ProviderEntity {
  return {
    provider: "musicbrainz",
    id: providerId,
    kind: "artist",
    name: "Opeth",
    sortName: "Opeth",
    disambiguation: "Swedish progressive metal",
    providerIds: { musicbrainz: providerId },
    fetchedAt: "2026-12-12T00:00:00.000Z",
    score: null,
    confidence: null,
    raw: {},
    aliases: [],
    type: "Group",
    country: "SE",
    area: "Sweden",
    beginArea: "Stockholm",
    gender: null,
    lifeSpan: { begin: "1990", end: null, ended: false },
    tags: ["progressive metal", "progressive rock"],
    genres: ["progressive metal"],
  };
}

const provider: MetadataProvider = {
  id: "musicbrainz",
  async lookup(subject, includes) {
    if (subject.providerId === OUTAGE) {
      throw new ProviderError("unavailable", "MusicBrainz could not be reached for artist/lookup");
    }
    if (subject.providerId === DETAILS) assert.deepEqual(includes, ["genres", "tags", "url-rels"]);
    return artistEntity(subject.providerId);
  },
  async search(_kind, query) {
    if (query.title === DOWN_QUERY) {
      throw new ProviderError("unavailable", "MusicBrainz could not be reached for artist/search");
    }
    return [
      {
        provider: "musicbrainz",
        providerId: SAVED,
        kind: "artist",
        name: "Opeth",
        sortName: "Opeth",
        disambiguation: "Swedish progressive metal",
        score: 100,
        confidence: 1,
        artist: null,
        date: null,
        primaryType: "Group",
        secondaryTypes: [],
        matchedAlias: null,
        country: "SE",
        area: "Sweden",
        beginArea: "Stockholm",
        lifeSpan: { begin: "1990", end: null, ended: false },
        gender: null,
        tags: ["progressive metal"],
      },
    ];
  },
  async aliases() {
    return [];
  },
};

before(async () => {
  app = await startE2eApp({
    app: {
      taste: {
        providers: new Map([["musicbrainz", provider]]),
        artistArt: { id: "deezer", async images() { return []; } },
      },
    },
  });
});

after(async () => {
  await app.close();
});

test("a pasted id is named on save, so the stored list starts named", async () => {
  const saved = await postJson(app, "/api/taste/artists", { role: "seed", mbid: SAVED });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.artist.name, "Opeth");
  assert.equal(saved.body.artist.disambiguation, "Swedish progressive metal");

  const view = await callJson(app, "/api/taste");
  assert.equal(view.body.seedArtists[0].name, "Opeth");
  assert.equal(view.body.seedArtists[0].mbid, SAVED);
});

test("a search hit carries the identity facts and the profile link", async () => {
  const found = await callJson(app, "/api/taste/artists?q=opeth");
  assert.equal(found.status, 200);
  const [hit] = found.body.artists;
  assert.equal(hit.type, "Group");
  assert.equal(hit.country, "SE");
  assert.equal(hit.area, "Sweden");
  assert.equal(hit.beginArea, "Stockholm");
  assert.deepEqual(hit.lifeSpan, { begin: "1990", end: null, ended: false });
  assert.deepEqual(hit.tags, ["progressive metal"]);
  assert.equal(hit.profileUrl, `https://musicbrainz.org/artist/${SAVED}`);
});

test("exact artist details return genres and formation facts without saving the artist", async () => {
  const found = await callJson(app, `/api/taste/artists?mbid=${DETAILS}`);
  assert.equal(found.status, 200);
  assert.equal(found.body.artist.mbid, DETAILS);
  assert.deepEqual(found.body.artist.genres, ["progressive metal"]);
  assert.equal(found.body.artist.beginArea, "Stockholm");
  assert.equal(found.body.artist.lifeSpan.begin, "1990");
  assert.equal(app.core.findTasteArtist(DETAILS), undefined);
  assert.equal((await callJson(app, `/api/taste/artists?mbid=${DETAILS}&q=opeth`)).status, 400);
  assert.equal((await callJson(app, `/api/taste/artists?mbid=${OUTAGE}`)).status, 503);
});

test("a legacy nameless row is filled by the resolve that names it", async () => {
  const legacy = app.core.saveTasteArtist({ role: "blocked", mbid: LEGACY }, "test:resolve");
  assert.equal(legacy.ok, true);
  assert.equal(app.core.findTasteArtist(LEGACY)?.name, null);

  const resolved = await callJson(app, `/api/taste/artists?mbids=${LEGACY}`);
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.artists[0].name, "Opeth");

  // The route remembered what it learned: the next read needs no lookup.
  const view = await callJson(app, "/api/taste");
  assert.equal(view.body.blockedArtists[0].name, "Opeth");
  assert.equal(view.body.blockedArtists[0].disambiguation, "Swedish progressive metal");
});

test("an unreachable provider is a 503 with its reason, never an internal error", async () => {
  const failed = await callJson(app, `/api/taste/artists?q=${DOWN_QUERY}`);
  assert.equal(failed.status, 503, "an outage is an answer about the outside world");
  assert.match(failed.body.error.message, /could not be reached/);
  assert.equal(failed.body.error.details?.kind, "unavailable");
  assert.notEqual(failed.body.error.message, "internal error");

  // The page still works: the taste itself reads, and the paste path is open.
  const view = await callJson(app, "/api/taste");
  assert.equal(view.status, 200);
});

test("one id the provider cannot answer for does not blank the resolve", async () => {
  const resolved = await callJson(app, `/api/taste/artists?mbids=${OUTAGE},${SAVED}`);
  assert.equal(resolved.status, 200);
  const [down, up] = resolved.body.artists;
  assert.equal(down.mbid, OUTAGE);
  assert.equal(down.name, null);
  assert.match(down.error, /could not be reached/);
  assert.equal(up.name, "Opeth");
});
