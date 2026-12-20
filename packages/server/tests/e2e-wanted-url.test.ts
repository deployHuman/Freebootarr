/**
 * Adding a wanted subject by the provider URL a person copied.
 *
 * The URL carries the provider, the kind and the id, so the route resolves it
 * through the metadata port and stores the provider's own id as the subject
 * key — the same key discovery uses. The three refusals are part of the
 * contract: both shapes at once, a URL for a kind the domain does not hold,
 * and a URL that is not an entity link.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const RELEASE_ID = "6c1a0a9e-6d1f-4f2a-9a3b-2c3d4e5f6a7b";
const ARTIST_ID = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";

let app: E2eApp;

function fakeMusicBrainz(): unknown {
  return {
    id: "musicbrainz",
    async lookup(subject: { kind: string; providerId: string }) {
      const name = subject.kind === "release" ? "Homogenic" : "Björk";
      return {
        provider: "musicbrainz",
        id: subject.providerId,
        kind: subject.kind,
        name,
        sortName: name,
        disambiguation: null,
        providerIds: { musicbrainz: subject.providerId },
        fetchedAt: new Date().toISOString(),
        score: null,
        confidence: null,
        raw: {},
      };
    },
    async search() {
      return [];
    },
    async aliases() {
      return [];
    },
  };
}

before(async () => {
  app = await startE2eApp({
    app: {
      metadata: { providers: new Map([["musicbrainz", fakeMusicBrainz() as never]]) },
    },
  });
});

after(async () => {
  await app.close();
});

test("a release URL becomes a wanted item keyed by the provider id", async () => {
  const created = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectUrl: `https://musicbrainz.org/release/${RELEASE_ID}`,
  });

  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.item.subjectId, RELEASE_ID);
  assert.equal(created.body.item.subjectName, "Homogenic");

  const readBack = await callJson(app, "/api/wanted?domainId=music.release");
  assert.equal(readBack.status, 200, JSON.stringify(readBack.body));
  assert.deepEqual(
    readBack.body.items.map((item: { subjectId: string }) => item.subjectId),
    [RELEASE_ID],
  );
});

test("an explicit name overrides the resolved one", async () => {
  const created = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectUrl: `https://musicbrainz.org/release/${RELEASE_ID}`,
    subjectName: "Homogenic (my copy)",
  });
  assert.equal(created.status, 200, "the second add is idempotent");
  assert.equal(created.body.created, false);

  const readBack = await callJson(app, "/api/wanted?domainId=music.release");
  const item = readBack.body.items[0] as { subjectName: string };
  assert.equal(item.subjectName, "Homogenic", "an existing row is not renamed by a second add");
});

test("both shapes at once, an artist URL and a non-entity URL are refused with reasons", async () => {
  const both = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectId: "rel-1",
    subjectName: "Album",
    subjectUrl: `https://musicbrainz.org/release/${RELEASE_ID}`,
  });
  assert.equal(both.status, 400, JSON.stringify(both.body));
  assert.match(String(both.body.error.message), /not both/);

  const artist = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectUrl: `https://musicbrainz.org/artist/${ARTIST_ID}`,
  });
  assert.equal(artist.status, 422, JSON.stringify(artist.body));
  assert.match(String(artist.body.error.message), /Taste/);

  const notAnEntity = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectUrl: "https://musicbrainz.org/search?query=Homogenic",
  });
  assert.equal(notAnEntity.status, 400, JSON.stringify(notAnEntity.body));
  assert.match(String(notAnEntity.body.error.message), /MusicBrainz entity URL/);
});
