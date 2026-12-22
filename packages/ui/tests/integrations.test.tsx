import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProvidersPanel } from "../components/settings/ProvidersPanel";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

const FIELD = {
  field: "baseUrl",
  label: "Base URL",
  kind: "url",
  required: true,
  help: "Absolute http or https URL.",
};

const IMPLEMENTATIONS = {
  implementations: [
    {
      id: "jellyfin",
      label: "Jellyfin",
      available: true,
      unavailableReason: null,
      secretLabel: "api-key",
      settings: [FIELD],
      secrets: [{ field: "apiKey", label: "API key", required: true, help: "From the dashboard." }],
      defaults: { baseUrl: "http://127.0.0.1:8096" },
      capabilities: {
        search: true,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: true,
        users: true,
        favourites: true,
        playlists: true,
      },
    },
    {
      id: "emby",
      label: "Emby",
      available: true,
      unavailableReason: null,
      secretLabel: "api-key",
      settings: [FIELD],
      secrets: [{ field: "apiKey", label: "API key", required: true, help: "From the dashboard." }],
      defaults: { baseUrl: "http://127.0.0.1:8096" },
      capabilities: {
        search: true,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: true,
        users: true,
        favourites: true,
        playlists: true,
      },
    },
    {
      id: "plex",
      label: "Plex",
      available: true,
      unavailableReason: null,
      secretLabel: "plex-token",
      settings: [FIELD],
      secrets: [
        {
          field: "apiKey",
          label: "Plex token",
          required: true,
          help: "Sent as a header, never a URL.",
        },
      ],
      defaults: { baseUrl: "http://127.0.0.1:32400" },
      capabilities: {
        search: true,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: true,
        users: false,
        favourites: false,
        playlists: false,
      },
    },
    {
      id: "kodi",
      label: "Kodi",
      available: false,
      unavailableReason: "transport-not-supported",
      secretLabel: "password",
      settings: [FIELD],
      secrets: [{ field: "apiKey", label: "Password", required: true, help: "Web server password." }],
      defaults: { baseUrl: "http://127.0.0.1:8080" },
      capabilities: {
        search: false,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: false,
      },
    },
  ],
};

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function renderServers(): void {
  render(
    <ProvidersPanel
      activeTab="servers"
      onTabChange={() => {}}
      rows={[]}
      renderSetting={() => null}
    />,
  );
}

function handler(call: FetchCall): Response {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/features") {
    return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
  }
  if (call.url === "/api/integrations/implementations") {
    return json(IMPLEMENTATIONS);
  }
  if (call.url === "/api/integrations") {
    return json({ instances: [], envFallback: false });
  }
  if (call.url === "/api/setup/network" && call.method === "GET") {
    return json({
      target: "192.168.1.0/24",
      source: "opened-on",
      useful: true,
      detail: "You opened this page on 192.168.1.0/24.",
      candidates: [],
      commonTargets: [],
    });
  }
  throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
}

test("the Servers tab holds media servers and no duplicate legacy qBittorrent card", async () => {
  const instance = {
    id: "home-jellyfin",
    kind: "jellyfin",
    name: "Home Jellyfin",
    baseUrl: "http://jellyfin.lan:8096",
    source: "stored",
    enabled: true,
    hasApiKey: true,
    createdAt: "2026-12-01T10:00:00Z",
    createdBy: "test",
  };
  stub = installFetch((call) => {
    if (call.url === "/api/integrations") {
      return json({
        instances: [
          instance,
          {
            id: "old-qbit",
            kind: "qbittorrent",
            name: "Old qBittorrent",
            baseUrl: "http://qbit.lan:8080",
            enabled: true,
            hasApiKey: true,
            source: "stored",
            createdBy: "test",
            createdAt: "2026-12-01T10:00:00Z",
          },
        ],
        envFallback: false,
      });
    }
    return handler(call);
  });
  renderServers();

  await screen.findAllByText("Home Jellyfin");
  assert.equal(screen.queryByText("Legacy qBittorrent integrations"), null);
  assert.equal(screen.queryByText("No legacy qBittorrent integrations"), null);
  assert.equal(screen.queryByText("Old qBittorrent"), null);
  assertNoForbiddenText();
});

test("the form is generated from descriptors, so Plex labels its token", async () => {
  const TOKEN = "plex-token-fixture";
  stub = installFetch((call) => {
    if (call.url === "/api/integrations/implementations") return json(IMPLEMENTATIONS);
    if (call.url === "/api/integrations" && call.method === "GET") {
      return json({ instances: [], envFallback: false });
    }
    if (call.url === "/api/integrations" && call.method === "POST") {
      assert.deepEqual(call.body, {
        kind: "plex",
        name: "Plex",
        baseUrl: "http://127.0.0.1:32400",
        apiKey: TOKEN,
      });
      return json({ instance: { id: "plex-1" } }, 201);
    }
    return handler(call);
  });

  renderServers();

  assert.ok(screen.queryByLabelText(/Kind/) === null);
  assert.ok(screen.getByLabelText(/Library search/));
  fireEvent.click(screen.getByRole("button", { name: "Add media server" }));

  const kind = (await screen.findByLabelText<HTMLSelectElement>(/Kind/));
  await screen.findByRole("option", { name: "Plex", exact: true });
  assert.deepEqual(
    Array.from(kind.options).map((option) => option.value),
    ["jellyfin", "emby", "plex"],
    "an unavailable implementation is not offered in the add form",
  );
  assert.equal(
    (await screen.findByRole("link", {
      name: "http://127.0.0.1:8096/web/#/dashboard/keys",
    })).getAttribute("href"),
    "http://127.0.0.1:8096/web/#/dashboard/keys",
    "Jellyfin's API-key field links to its dashboard keys page",
  );

  fireEvent.change(kind, { target: { value: "plex" } });
  assert.equal(
    screen.queryByRole("link", { name: /dashboard\/keys/ }),
    null,
    "a product with no known key page gets no guessed link",
  );
  assert.equal(screen.getByLabelText<HTMLInputElement>("Name").value, "Plex");
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL")).value,
    "127.0.0.1",
    "the descriptor supplies the conventional host, not the page",
  );
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("Base URL scheme")).value,
    "http",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL port")).value,
    "32400",
    "and its conventional port",
  );

  fireEvent.change(screen.getByLabelText(/Plex token/), { target: { value: TOKEN } });
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));

  await screen.findByText("Plex added.");
  assert.ok(screen.queryByLabelText(/Kind/) === null);
  assertNoForbiddenText();
});

test("a network scan finds services without the storage pass and pre-fills the add form", async () => {
  const SECRET = "jellyfin-scan-key";
  stub = installFetch((call) => {
    if (call.url === "/api/integrations" && call.method === "POST") {
      assert.deepEqual(call.body, {
        kind: "jellyfin",
        name: "Jellyfin",
        baseUrl: "http://192.168.1.50:8096",
        apiKey: SECRET,
        playlistUserId: "",
      });
      return json({ instance: { id: "jellyfin-1" } }, 201);
    }
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      return json({
        hosts: ["192.168.1.50"],
        ports: [8096, 8080],
        candidates: [
          {
            host: "192.168.1.50",
            port: 8096,
            app: "jellyfin",
            label: "Jellyfin",
            kind: "media-server",
            evidence: [
              { app: "jellyfin", seen: "/System/Info/Public named Jellyfin 10.9" },
            ],
            confidence: "confirmed",
          },
          {
            host: "192.168.1.50",
            port: 8080,
            app: "qbittorrent",
            label: "qBittorrent",
            kind: "download-client",
            evidence: [{ app: "qbittorrent", seen: "the login page title names qBittorrent" }],
            confidence: "confirmed",
          },
        ],
        answers: [],
        probes: 20,
        durationMs: 900,
        hint: null,
      });
    }
    return handler(call);
  });

  renderServers();

  const address = screen.getByLabelText<HTMLInputElement>("Address");
  await waitFor(() => assert.equal(address.value, "192.168.1.0"));
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  const jellyfin = (await screen.findByText("Jellyfin", {
    selector: ".scan-service-label",
  })).closest("tr");
  assert.ok(jellyfin !== null, "the media-server finding is listed");
  const qbittorrent = screen
    .getByText("qBittorrent", { selector: ".scan-service-label" })
    .closest("tr");
  assert.ok(
    qbittorrent?.querySelector('a[href="/settings?scope=shared&category=downloads&tab=clients"]'),
    "a download client points at Settings → Downloads & import → Clients",
  );
  assert.doesNotMatch(document.body.textContent ?? "", /Folders step/);

  const scanCall = stub.calls.find((call) => call.url === "/api/setup/scan");
  assert.ok(scanCall !== undefined, "the scan was posted");
  assert.deepEqual(scanCall.body, { target: "192.168.1.0/24", consent: true });
  assert.equal(
    Object.hasOwn(scanCall.body, "includeStorage"),
    false,
    "the storage pass is skipped on the integrations page",
  );
  assert.equal(Object.hasOwn(scanCall.body, "persist"), false);

  fireEvent.click(screen.getByRole("button", { name: "Add Jellyfin" }));
  const kind = (await screen.findByLabelText<HTMLSelectElement>(/Kind/));
  assert.equal(kind.value, "jellyfin");
  assert.equal(screen.getByLabelText<HTMLInputElement>("Name").value, "Jellyfin");
  assert.equal(screen.getByLabelText<HTMLInputElement>("Base URL").value, "192.168.1.50");
  assert.equal(screen.getByLabelText<HTMLInputElement>("Base URL port").value, "8096");
  assert.equal(
    screen
      .getByRole("link", { name: "http://192.168.1.50:8096/web/#/dashboard/keys" })
      .getAttribute("href"),
    "http://192.168.1.50:8096/web/#/dashboard/keys",
    "the pre-filled form points at the discovered server's keys page",
  );

  fireEvent.change(screen.getByLabelText(/API key/), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));

  await screen.findByText("Jellyfin added.");
  assertNoForbiddenText();
});

test("a saved instance keeps primary actions visible and folds the rest into More", async () => {
  const instance = {
    id: "home-jellyfin",
    kind: "jellyfin",
    name: "Home Jellyfin",
    baseUrl: "http://jellyfin.lan:8096",
    source: "stored",
    enabled: true,
    hasApiKey: true,
    createdAt: "2026-12-01T10:00:00Z",
    createdBy: "test",
  };
  stub = installFetch((call) => {
    if (call.url === "/api/integrations") return json({ instances: [instance], envFallback: false });
    return handler(call);
  });

  renderServers();
  await screen.findAllByText("Home Jellyfin");

  assert.ok(screen.getByRole("button", { name: "Test" }));
  assert.ok(screen.getByRole("button", { name: "Edit" }));
  for (const folded of ["Check MusicBrainz", "Refresh", "Disable", "Delete"]) {
    assert.equal(
      screen.queryByRole("button", { name: folded }),
      null,
      `${folded} stays folded until More is opened`,
    );
  }

  const more = screen.getByRole("button", { name: "More actions for Home Jellyfin" });
  assert.equal(more.getAttribute("aria-expanded"), "false");
  fireEvent.click(more);

  const actions = screen.getByRole("group", { name: "More actions for Home Jellyfin" });
  assert.ok(within(actions).getByRole("button", { name: "Check MusicBrainz" }));
  assert.ok(within(actions).getByRole("button", { name: "Refresh" }));
  assert.ok(within(actions).getByRole("button", { name: "Disable" }));
  assert.ok(within(actions).getByRole("button", { name: "Delete" }));

  fireEvent.click(screen.getByRole("button", { name: "Close actions for Home Jellyfin" }));
  assert.equal(screen.queryByRole("group", { name: "More actions for Home Jellyfin" }), null);
  assert.equal(screen.queryByRole("button", { name: "Check MusicBrainz" }), null);
  assertNoForbiddenText();
});

test("testing stays available while closed and Edit opens the saved server", async () => {
  const instance = {
    id: "local-plex",
    kind: "plex",
    name: "Local Plex",
    baseUrl: "https://plex.example",
    source: "stored",
    enabled: true,
    hasApiKey: true,
    createdAt: "2026-12-01T10:00:00Z",
    createdBy: "test",
  };
  stub = installFetch((call) => {
    if (call.url === "/api/integrations") return json({ instances: [instance], envFallback: false });
    if (call.url === `/api/integrations/${instance.id}/test` && call.method === "POST") {
      return json({ ok: true });
    }
    return handler(call);
  });

  renderServers();
  fireEvent.click(await screen.findByRole("button", { name: "Test" }));
  await screen.findByText("connection ok");
  assert.ok(screen.queryByLabelText("Name") === null);

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByRole("heading", { name: "Update Local Plex" });
  assert.equal(screen.getByLabelText<HTMLInputElement>("Name").value, instance.name);
  assert.equal(screen.getByLabelText<HTMLInputElement>(/Plex token/).value, "");

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  assert.ok(screen.queryByLabelText("Name") === null);
});

test("the playlist owner field is offered only for servers with playlist support", async () => {
  const SECRET = "jellyfin-playlist-key";
  stub = installFetch((call) => {
    if (call.url === "/api/integrations" && call.method === "POST") {
      const body = call.body as Record<string, unknown>;
      assert.equal(body.playlistUserId, "Ada");
      return json({ instance: { id: "jellyfin-1" } }, 201);
    }
    return handler(call);
  });
  renderServers();
  fireEvent.click(await screen.findByRole("button", { name: "Add media server" }));
  const owner = await screen.findByLabelText(/Playlist owner/);
  fireEvent.change(owner, { target: { value: "Ada" } });
  fireEvent.change(screen.getByLabelText(/API key/), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: "Add instance" }));
  await screen.findByText("Jellyfin added.");
});

test("a playlist preview can be applied from the instance's More actions", async () => {
  const instance = {
    id: "home-jellyfin",
    kind: "jellyfin",
    name: "Home Jellyfin",
    baseUrl: "http://jellyfin.lan:8096",
    source: "stored",
    enabled: true,
    hasApiKey: true,
    createdAt: "2026-12-01T10:00:00Z",
    createdBy: "test",
  };
  const report = (dryRun: boolean) => ({
    dryRun,
    enabled: true,
    runId: "run-1",
    startedAt: "2026-12-16T12:00:00.000Z",
    finishedAt: "2026-12-16T12:00:00.000Z",
    integrations: [
      {
        integrationId: instance.id,
        integrationName: instance.name,
        implementation: "jellyfin",
        ownerUserId: "admin-id",
        ownerName: "Admin",
        ownerSource: "administrator",
        status: dryRun ? "preview" : "synced",
        message: null,
        playlists: [
          {
            kind: "new_this_month",
            period: "rolling",
            name: "New this month",
            action: "create",
            remotePlaylistId: null,
            desiredCount: 2,
            currentCount: 0,
            addCount: 2,
            removeCount: 0,
            pendingAlbums: 0,
            pendingFiles: 0,
            message: null,
          },
        ],
      },
    ],
    totals: {
      integrations: 1,
      created: 1,
      updated: 0,
      deleted: 0,
      unchanged: 0,
      pendingAlbums: 0,
      pendingFiles: 0,
      errors: 0,
    },
  });
  stub = installFetch((call) => {
    if (call.url === "/api/integrations") return json({ instances: [instance], envFallback: false });
    if (call.url === `/api/integrations/${instance.id}/playlists/sync` && call.method === "POST") {
      return json(report((call.body as Record<string, unknown>).dryRun === false ? false : true));
    }
    return handler(call);
  });
  renderServers();
  await screen.findAllByText("Home Jellyfin");
  fireEvent.click(screen.getByRole("button", { name: "More actions for Home Jellyfin" }));
  const actions = screen.getByRole("group", { name: "More actions for Home Jellyfin" });
  fireEvent.click(within(actions).getByRole("button", { name: "Preview playlists" }));
  await screen.findByText(/Playlist preview: 1 change/);
  const previewCall = stub.calls.find((call) => call.url.endsWith("/playlists/sync"));
  assert.deepEqual(previewCall?.body, { dryRun: true });

  fireEvent.click(screen.getByRole("button", { name: "Apply playlist sync" }));
  await screen.findByText(/Playlist sync applied for Home Jellyfin/);
  const applyCall = stub.calls.filter((call) => call.url.endsWith("/playlists/sync"));
  assert.deepEqual(applyCall[1]?.body, { dryRun: false, confirm: true });
});
