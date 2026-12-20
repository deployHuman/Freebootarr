/**
 * The metadata provider list is live, not start-time.
 *
 * A fresh install has MusicBrainz because the contact defaults, and names the
 * settings that would add TMDb and AcoustID. A key saved through the settings
 * API is used by the next request without restarting the process; clearing it
 * removes the provider again. The environment is emptied so the default
 * contact is the only credential at startup.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, patchJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp({
    env: {
      FREEBOOTARR_CONTACT_URL: "",
      FREEBOOTARR_TMDB_API_KEY: "",
      FREEBOOTARR_ACOUSTID_API_KEY: "",
    },
  });
});

after(async () => {
  await app.close();
});

test("a fresh install builds MusicBrainz from the default contact and names the unset settings", async () => {
  const response = await callJson(app, "/api/metadata");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.providers, ["musicbrainz"]);

  const tmdb = response.body.unavailable.find(
    (entry: { providerId: string }) => entry.providerId === "tmdb",
  );
  assert.ok(tmdb, "TMDb is named as unavailable rather than vanishing");
  assert.match(tmdb.reason, /lookups\.tmdb_api_key/);
  assert.match(tmdb.reason, /FREEBOOTARR_TMDB_API_KEY/);
});

test("a TMDb key saved through settings is live without a restart", async () => {
  const beforePatch = await callJson(app, "/api/metadata");
  assert.equal(beforePatch.body.providers.includes("tmdb"), false);

  const patch = await patchJson(app, "/api/settings", {
    updates: [{ key: "lookups.tmdb_api_key", value: "test-tmdb-key", note: "set from /setup" }],
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));

  const afterPatch = await callJson(app, "/api/metadata");
  assert.equal(afterPatch.status, 200);
  assert.deepEqual([...afterPatch.body.providers].sort(), ["musicbrainz", "tmdb"]);
  assert.equal(
    afterPatch.body.unavailable.some(
      (entry: { providerId: string }) => entry.providerId === "tmdb",
    ),
    false,
  );

  const cleared = await patchJson(app, "/api/settings", {
    updates: [{ key: "lookups.tmdb_api_key", value: "" }],
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  const afterClear = await callJson(app, "/api/metadata");
  assert.equal(afterClear.body.providers.includes("tmdb"), false);
});
