import { test } from "node:test";
import assert from "node:assert/strict";

import {
  availableMediaServerIds,
  listMediaServerImplementations,
  mediaServerImplementation,
  mediaServerImplementationView,
  mediaServerSecretName,
} from "../src/integrations/index.js";

const OPTIONS = {
  timeoutMs: 1_000,
  maxBytes: 1_024,
  maxSearchLimit: 100,
  maxRefreshSections: 50,
  plex: {
    product: "Freebootarr",
    version: "0.1",
    platform: "Node",
    clientIdentifierPrefix: "freebootarr",
  },
};

test("descriptors are unique, and availability is data with a client or a reason", () => {
  const implementations = listMediaServerImplementations();
  const ids = implementations.map((implementation) => implementation.id);
  assert.equal(new Set(ids).size, ids.length, "no implementation may be listed twice");

  for (const implementation of implementations) {
    assert.ok(implementation.label.length > 0, "a label is always rendered");
    assert.ok(implementation.secrets.length > 0, "every connection has a secret");
    if (implementation.available) {
      assert.equal(implementation.unavailableReason, null);
      assert.equal(typeof implementation.client, "function");
    } else {
      assert.notEqual(implementation.unavailableReason, null);
      assert.equal(implementation.client, null);
    }
  }
});

test("the known list includes unavailable implementations; the storable list does not", () => {
  assert.ok(mediaServerImplementation("kodi") !== null);
  assert.equal(mediaServerImplementation("kodi")?.available, false);
  assert.ok(!availableMediaServerIds().includes("kodi"));

  assert.equal(mediaServerImplementation("not-a-server"), null);
  assert.ok(availableMediaServerIds().includes("jellyfin"));
});

test("an available descriptor builds its port from the instance and the options", () => {
  const jellyfin = mediaServerImplementation("jellyfin");
  assert.ok(jellyfin !== null && jellyfin.available);
  const port = jellyfin.client({
    instanceId: "instance-1",
    baseUrl: "http://jellyfin.lan:8096",
    secret: "key",
    settings: {},
    options: OPTIONS,
  });
  assert.equal(typeof port.test, "function");
  assert.equal(typeof port.search, "function");
});

test("the wire view never carries the factory", () => {
  const jellyfin = mediaServerImplementation("jellyfin");
  assert.ok(jellyfin !== null);
  const view = mediaServerImplementationView(jellyfin);
  assert.equal("client" in view, false);
  assert.equal(view.id, "jellyfin");
  assert.deepEqual(view.capabilities, {
    search: true,
    item: true,
    recentlyAdded: true,
    refresh: true,
    libraries: true,
    users: true,
    favourites: true,
    playlists: true,
  });
});

test("the secret name comes from the declared label, not the machine token", () => {
  const jellyfin = mediaServerImplementation("jellyfin");
  const kodi = mediaServerImplementation("kodi");
  assert.ok(jellyfin !== null && kodi !== null);
  assert.equal(mediaServerSecretName(jellyfin), "API key");
  assert.equal(mediaServerSecretName(kodi), "Password");
});
