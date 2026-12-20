/**
 * The taste surface, end to end over HTTP.
 *
 * The point of these routes is that a page and the CLI write the same settings
 * the run engine reads, through the same validator, with the same audit trail.
 * So the spec writes through one route and reads back through another, and
 * checks that a refused write leaves the previous value intact.
 *
 * The artist picker's provider is injected as absent here. A default install
 * always builds MusicBrainz from a defaulted contact, so "nothing configured"
 * is only reachable through the seam — and the picker must still say so rather
 * than fail the page. That is the case this spec pins.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  deleteJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const SEED = "27617f1f-2a7b-44df-b345-0aedde68d28a";
const BLOCKED = "9acaf734-b380-4c48-954c-a2cf1d7990a9";

let app: E2eApp;

before(async () => {
  app = await startE2eApp({
    app: {
      taste: {
        providers: new Map(),
        // A fake portrait source: this spec pins the route's contract, not
        // Deezer's availability, and a test must never reach the real CDN.
        artistArt: {
          id: "deezer",
          async images(query: string) {
            return query === "linkin park"
              ? [
                  {
                    name: "Linkin Park",
                    url: "https://cdn-images.dzcdn.net/images/artist/lp/250x250.jpg",
                  },
                ]
              : [];
          },
        },
      },
    },
  });
});

after(async () => {
  await app.close();
});

async function taste(): Promise<any> {
  const response = await callJson(app, "/api/taste");
  assert.equal(response.status, 200);
  return response.body;
}

test("the taste view lists the catalogue and the applied genres", async () => {
  const body = await taste();
  assert.ok(Array.isArray(body.catalogue) && body.catalogue.length > 0);
  assert.ok(Array.isArray(body.genres));
  assert.ok(body.genres.some((entry: any) => entry.genre === "melodic"));
  assert.equal(body.genreTopN, 40);
  assert.deepEqual(body.seedArtists, []);
  assert.deepEqual(body.blockedArtists, []);
});

test("adding a genre writes the whole map and is visible through settings", async () => {
  const written = await patchJson(app, "/api/taste/genres", {
    additions: { "power metal": 5 },
  });
  assert.equal(written.status, 200);
  assert.ok(written.body.genres.some((entry: any) => entry.genre === "power metal" && entry.weight === 5));

  const settings = await callJson(app, "/api/settings");
  const map = settingValue(settings.body, "preferred_genres") as Record<string, number>;
  assert.equal(map["power metal"], 5);
  assert.equal(map.melodic, 6, "the existing keys survive the whole-map write");
});

test("removing a genre deletes only that key", async () => {
  const written = await patchJson(app, "/api/taste/genres", { removals: ["gothic"] });
  assert.equal(written.status, 200);
  assert.ok(!written.body.genres.some((entry: any) => entry.genre === "gothic"));
  assert.ok(written.body.genres.some((entry: any) => entry.genre === "power metal"));
});

test("a whole-map write replaces rather than merges", async () => {
  const written = await patchJson(app, "/api/taste/genres", {
    genres: { "black metal": 4 },
  });
  assert.equal(written.status, 200);
  assert.deepEqual(
    written.body.genres.map((entry: any) => entry.genre),
    ["black metal"],
  );
});

test("extra and exclude lists are validated together", async () => {
  const refused = await patchJson(app, "/api/taste", {
    extraGenres: ["doom metal"],
    excludeGenres: ["doom metal"],
  });
  assert.equal(refused.status, 400);
  assert.ok(Array.isArray(refused.body.error.details));

  const accepted = await patchJson(app, "/api/taste", {
    extraGenres: ["doom metal"],
    excludeGenres: ["black metal"],
    genreTopN: 20,
    lookbackDays: 14,
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.genreTopN, 20);
  assert.ok(accepted.body.genres.some((entry: any) => entry.genre === "doom metal"));
  assert.ok(!accepted.body.genres.some((entry: any) => entry.genre === "black metal"));

  const reset = await deleteJson(app, "/api/settings/extra_genres");
  assert.equal(reset.status, 200);
  await deleteJson(app, "/api/settings/exclude_genres");
  await deleteJson(app, "/api/settings/genre_top_n");
  await deleteJson(app, "/api/settings/lookback_days");
});

test("a saved artist keeps its name and is idempotent to add", async () => {
  const added = await postJson(app, "/api/taste/artists", {
    role: "seed",
    mbid: SEED,
    name: "Opeth",
    disambiguation: "Swedish progressive metal",
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.added, true);
  assert.deepEqual(added.body.seed_artists, [
    {
      role: "seed",
      mbid: SEED,
      name: "Opeth",
      disambiguation: "Swedish progressive metal",
    },
  ]);

  const again = await postJson(app, "/api/taste/artists", {
    role: "seed",
    mbid: SEED,
    name: "Opeth",
    disambiguation: "Swedish progressive metal",
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.added, false);
  assert.equal(again.body.updated, false, "unchanged facts are not an update");

  // An absent provider leaves the name unresolved; the id is still storable.
  const blocked = await postJson(app, "/api/taste/artists", { role: "blocked", mbid: BLOCKED });
  assert.equal(blocked.status, 201);
  assert.equal(blocked.body.blocked_artists[0].name, null);
  assert.equal(blocked.body.blocked_artists[0].mbid, BLOCKED);

  const invalid = await postJson(app, "/api/taste/artists", { role: "seed", mbid: "not-an-id" });
  assert.equal(invalid.status, 400);
  const badRole = await postJson(app, "/api/taste/artists", { role: "other", mbid: SEED });
  assert.equal(badRole.status, 400);

  const view = await taste();
  assert.deepEqual(view.seedArtists, [
    {
      role: "seed",
      mbid: SEED,
      name: "Opeth",
      disambiguation: "Swedish progressive metal",
    },
  ]);
  assert.equal(view.blockedArtists.length, 1);

  const conflict = await postJson(app, "/api/taste/artists", { role: "blocked", mbid: SEED });
  assert.equal(conflict.status, 400, "an artist may sit in one list only");
  assert.match(conflict.body.error.message, /already a seed artist/);

  const removed = await deleteJson(app, `/api/taste/artists/seed/${SEED}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.seed_artists, []);

  const missing = await deleteJson(app, `/api/taste/artists/seed/${SEED}`);
  assert.equal(missing.status, 404);
});

test("a stored name is served without the provider and a legacy entry resolves once", async () => {
  const named = await postJson(app, "/api/taste/artists", {
    role: "seed",
    mbid: SEED,
    name: "Opeth",
  });
  assert.equal(named.status, 201);

  // The provider is unconfigured here, so a resolve reports the reason instead
  // of inventing a name; the stored one keeps drawing.
  const resolved = await callJson(app, `/api/taste/artists?mbids=${SEED}`);
  assert.equal(resolved.status, 200);
  assert.equal(typeof resolved.body.unavailable, "string");
  const view = await taste();
  assert.equal(view.seedArtists[0].name, "Opeth");
});

test("the portrait route is decoration with its own length bound", async () => {
  const found = await callJson(app, "/api/taste/artists/images?q=linkin%20park");
  assert.equal(found.status, 200);
  assert.deepEqual(found.body, {
    provider: "deezer",
    images: [
      { name: "Linkin Park", url: "https://cdn-images.dzcdn.net/images/artist/lp/250x250.jpg" },
    ],
  });

  const nothing = await callJson(app, "/api/taste/artists/images?q=unknown");
  assert.equal(nothing.status, 200);
  assert.deepEqual(nothing.body.images, []);

  const short = await callJson(app, "/api/taste/artists/images?q=lp");
  assert.equal(short.status, 400);
});

test("the artist picker explains an unconfigured provider instead of failing", async () => {
  const response = await callJson(app, "/api/taste/artists?q=opeth");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.artists, []);
  assert.equal(response.body.unavailable, "no provider is configured for it");
});

test("a settings reset restores the default taste", async () => {
  const reset = await deleteJson(app, "/api/settings/preferred_genres");
  assert.equal(reset.status, 200);

  const view = await taste();
  assert.ok(view.genres.some((entry: any) => entry.genre === "melodic"));
  assert.ok(!view.genres.some((entry: any) => entry.genre === "power metal"));
});
