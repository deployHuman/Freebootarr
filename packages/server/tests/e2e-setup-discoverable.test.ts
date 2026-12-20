/**
 * The picker's list comes from the catalogue, not from a second copy in the UI.
 *
 * `DiscoveryCard` typed its own `MANUAL_APPS` "mirroring the server's catalogue",
 * and it had already drifted: it could not offer Sonarr, Radarr or Lidarr, which
 * the catalogue probes, and it offered `emby`, which is an *outcome* of the
 * Jellyfin probe rather than an entry. This route is the one home, and this spec
 * asserts the properties a person depends on rather than the exact list, so
 * adding a probe does not break it.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

interface DiscoverableBody {
  readonly apps: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: "media-server" | "download-client" | "manager";
    readonly addable: boolean;
    readonly addRoute: string | null;
  }[];
}

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

test("every probed kind appears, and the managers are not lost", async () => {
  const answer = await callJson(app, "/api/setup/discoverable");
  assert.equal(answer.status, 200);
  const body = answer.body as DiscoverableBody;
  const ids = body.apps.map((entry) => entry.id);
  // The three the hand-typed picker could not offer.
  for (const manager of ["sonarr", "radarr", "lidarr"]) {
    assert.ok(ids.includes(manager), `${manager} must be pickable`);
  }
  const kinds = new Set<string>(body.apps.map((entry) => entry.kind));
  for (const kind of ["media-server", "download-client", "manager"]) {
    assert.ok(kinds.has(kind), `${kind} must be represented`);
  }
  assert.equal(new Set(ids).size, ids.length, "no app may be listed twice");
});

test("addable follows the adapters that exist, not the probes that run", async () => {
  const answer = await callJson(app, "/api/setup/discoverable");
  const body = answer.body as DiscoverableBody;
  const byId = new Map(body.apps.map((entry) => [entry.id, entry]));

  // A download client with a registered implementation can be added, and the
  // route it needs is the provider one.
  for (const id of ["qbittorrent", "sabnzbd", "transmission", "deluge", "aria2"]) {
    const entry = byId.get(id);
    assert.ok(entry !== undefined, `${id} must be listed`);
    assert.equal(entry.addable, true, `${id} has an adapter, so it is addable`);
    assert.equal(entry.addRoute, "/api/providers");
  }
  // The media servers with an adapter are addable through the integration
  // route. Kodi is known and deliberately unavailable.
  for (const id of ["jellyfin", "emby", "plex"]) {
    assert.equal(byId.get(id)?.addable, true, `${id} has an adapter`);
    assert.equal(byId.get(id)?.addRoute, "/api/integrations");
  }
  for (const id of ["kodi"]) {
    const entry = byId.get(id);
    assert.ok(entry !== undefined, `${id} must be listed even though it cannot be added`);
    assert.equal(entry.addable, false, `${id} has no available adapter`);
    assert.equal(entry.addRoute, null);
  }
  // The four *arr managers have no provider adapter, but the import action is
  // their working route; a manager outside that family stays unavailable.
  for (const id of ["sonarr", "radarr", "lidarr", "prowlarr"]) {
    const entry = byId.get(id);
    assert.ok(entry !== undefined, `${id} must be listed`);
    assert.equal(entry.addable, true, `${id} can import its settings`);
    assert.equal(entry.addRoute, "/api/setup/import/arr");
  }
  const seerr = byId.get("seerr");
  if (seerr !== undefined) {
    assert.equal(seerr.addable, false, "a manager with no import adapter cannot be added");
    assert.equal(seerr.addRoute, null);
  }
});

test("the route is a read", async () => {
  const answer = await callJson(app, "/api/setup/discoverable", { method: "POST" });
  assert.equal(answer.status, 405);
});
