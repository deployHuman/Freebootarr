import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import DownloadsPage from "../app/downloads/page";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  window.history.replaceState(null, "", "/");
});

const GENERATED_AT = "2026-12-04T12:00:00.000Z";

const PROVIDER = {
  id: "main-qbittorrent",
  name: "Main qBittorrent",
  kind: "download-client",
  implementation: "qbittorrent",
  enabled: true,
  available: true,
  archived: false,
  hasSecrets: true,
  settings: { baseUrl: "http://qbit.example.test" },
};

function emptyClients(call: FetchCall): Response | null {
  if (call.url === "/api/providers?kind=download-client") {
    return json({ providers: [], count: 0 });
  }
  if (call.url === "/api/integrations") return json({ instances: [] });
  return null;
}

function handler(call: FetchCall): Response {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/features") {
    return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
  }
  const clients = emptyClients(call);
  if (clients !== null) return clients;
  if (call.url === "/api/downloads/queue") {
    return json({
      grabs: [],
      counts: { total: 0, byState: {} },
      generatedAt: GENERATED_AT,
    });
  }
  if (call.url.startsWith("/api/downloads/history")) {
    return json({
      grabs: [],
      counts: { total: 0, byState: {} },
      returned: 0,
      generatedAt: GENERATED_AT,
      note: "no grab has ended yet",
    });
  }
  throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
}

test("an empty Downloads view explains how a grab is created and kept current", async () => {
  stub = installFetch(handler);

  const { container } = render(<DownloadsPage />);

  await screen.findByText("No downloads tracked yet");

  const main = container.querySelector<HTMLElement>(".main");
  assert.ok(main !== null);
  const text = (main.textContent ?? "").replace(/\s+/g, " ");

  assert.doesNotMatch(text, /does not construct a grab manager/);
  assert.match(text, /A grab is written when you ask for one/);
  assert.match(text, /download-poll/);
  assert.match(text, /import-poll/);
  assert.match(text, /freebootarr downloads grab/);
  assert.doesNotMatch(text, /\/api\//);
  assert.equal(
    container.querySelector('a[href="/activity/import"]'),
    null,
    "there is no manual import page to link to",
  );

  assertNoForbiddenText();
});

test("the downloads switcher keeps the history limit and the in-client view is URL-addressable", async () => {
  stub = installFetch(handler);
  render(<DownloadsPage />);

  const views = within(screen.getByRole("group", { name: "Download views" }));
  await views.findByRole("button", { name: /^Downloads/, pressed: true });
  fireEvent.change(screen.getByLabelText("History limit"), { target: { value: "50" } });
  await waitFor(() => assert.ok(stub?.calls.some((call) => call.url === "/api/downloads/history?limit=50")));

  fireEvent.click(views.getByRole("button", { name: "In client", pressed: false }));
  assert.equal(window.location.search, "?view=clients");
  await screen.findByText("No qBittorrent clients");
  fireEvent.click(views.getByRole("button", { name: /^Downloads/, pressed: false }));
  assert.equal(window.location.search, "");
  assert.equal(screen.getByLabelText<HTMLSelectElement>("History limit").value, "50");
  assert.ok(await screen.findByText("No downloads tracked yet"));
  assert.equal(
    containerText().includes("Queue"),
    false,
    "the old queue-only wording is gone",
  );
});

function containerText(): string {
  return (document.body.textContent ?? "").replace(/\s+/g, " ");
}

test("a grab deep link finds the row and shows its title from the client when none was recorded", async () => {
  const clientItem = {
    id: "940062700c2f08049e2c9db1594fac24221eaab1",
    name: "Ebenezer.2026.HC.1080p.WEB-DL.AAC5.1.H.264-DUDU.mkv",
    state: "finished",
    progress: 1,
    sizeBytes: 4_770_000_000,
    seeds: 12,
    peers: 0,
    category: "movies",
    tags: [],
  };
  const grab = {
    id: "grab-old",
    releaseId: "release-v1-old",
    title: null,
    state: "finished",
    attempts: 1,
    clientId: "main-qbittorrent",
    clientItemId: clientItem.id,
    createdAt: "2026-11-20T10:00:00.000Z",
    lastSeenAt: "2026-11-20T11:00:00.000Z",
    ageMs: 3_600_000,
    unseenForMs: 60_000,
    endReason: null,
    decisionId: null,
  };
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") return json({ instances: [] });
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json({ total: 1, byState: { finished: 1 }, items: [clientItem] });
    }
    if (call.url.startsWith("/api/downloads/history")) {
      return json({
        grabs: [{ ...grab, outcome: "finished", chain: [] }],
        counts: { total: 1, byState: { finished: 1 } },
        returned: 1,
        generatedAt: GENERATED_AT,
        note: "",
      });
    }
    if (call.url === "/api/downloads/grab-old") {
      return json({
        grab,
        chain: [{
          intentId: "intent-1",
          clientId: "main-qbittorrent",
          state: "resolved",
          expectedId: clientItem.id,
          createdAt: "2026-11-20T10:00:00.000Z",
          resolvedAt: "2026-11-20T10:00:05.000Z",
          waitedMs: 5000,
          current: true,
        }],
        attemptsRecorded: 1,
        generatedAt: GENERATED_AT,
      });
    }
    return handler(call);
  });
  window.history.replaceState(null, "", "/downloads?q=grab-old");

  render(<DownloadsPage />);

  await screen.findByText(clientItem.name);
  assert.equal(screen.getByLabelText<HTMLInputElement>("Search downloads").value, "grab-old");
  assert.match(containerText(), /In client: Finished \/ seeding/);
  assert.match(containerText(), /Main qBittorrent/);
  assert.match(containerText(), /4\.44 GiB|4\.4 GiB|4\.77 GB|GiB/);

  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  await screen.findByText(/resolved in 5s/);
  assert.ok(containerText().includes("main-qbittorrent"));
  assertNoForbiddenText();
});

test("a failed duplicate grab says why, and names the client torrent it already holds", async () => {
  const heldItem = {
    id: "940062700c2f08049e2c9db1594fac24221eaab1",
    name: "Ebenezer.2026.HC.1080p.WEB-DL.AAC5.1.H.264-DUDU.mkv",
    state: "finished",
    progress: 1,
    sizeBytes: 4_770_000_000,
    seeds: 0,
    peers: 0,
    category: "movies",
    tags: [],
  };
  const failedGrab = {
    id: "grab-duplicate",
    releaseId: "release-v1-dup",
    title: "Ebenezer (2026)",
    state: "failed",
    attempts: 1,
    clientId: "main-qbittorrent",
    clientItemId: null,
    createdAt: "2026-12-19T22:51:23.000Z",
    lastSeenAt: "2026-12-19T22:51:23.000Z",
    ageMs: 1_800_000,
    unseenForMs: 1_800_000,
    endReason: "send-refused:rejected",
    endReasonLabel: "The download client refused the torrent.",
    endReasonHint:
      "Usually because it already holds this release or would not accept the link. Check In client before grabbing again.",
    decisionId: 12098,
    outcome: "send-refused:rejected",
    chain: [{
      intentId: "intent-dup",
      clientId: "main-qbittorrent",
      state: "abandoned",
      expectedId: heldItem.id,
      createdAt: "2026-12-19T22:51:23.000Z",
      resolvedAt: "2026-12-19T22:51:23.060Z",
      waitedMs: 60,
      current: true,
    }],
  };
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") return json({ instances: [] });
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json({ total: 1, byState: { finished: 1 }, items: [heldItem] });
    }
    if (call.url.startsWith("/api/downloads/history")) {
      return json({
        grabs: [failedGrab],
        counts: { total: 1, byState: { failed: 1 } },
        returned: 1,
        generatedAt: GENERATED_AT,
        note: "",
      });
    }
    if (call.url === "/api/downloads/grab-duplicate") {
      return json({ grab: failedGrab, chain: failedGrab.chain, attemptsRecorded: 1, generatedAt: GENERATED_AT });
    }
    return handler(call);
  });

  render(<DownloadsPage />);
  await screen.findByText("Ebenezer (2026)");
  const rowText = () => containerText();
  assert.match(rowText(), /The download client refused the torrent\./);
  assert.equal(rowText().includes("send-refused:rejected"), false, "the raw code is not the main caption");
  await screen.findByText(/In client: Finished \/ seeding/);

  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  await screen.findByText("Why it ended:");
  assert.match(rowText(), /Usually because it already holds this release/);
  assert.match(rowText(), /Recorded reason: send-refused:rejected/);
  assert.match(rowText(), /Matching torrent in Main qBittorrent/);
  assert.ok(rowText().includes(heldItem.name));
  assertNoForbiddenText();
});

test("searching Downloads filters by title or grab id", async () => {
  const history = {
    grabs: [{
      id: "grab-ebenezer",
      releaseId: "release-v1-ebenezer",
      title: "Ebenezer 2026 1080p WEB-DL",
      state: "finished",
      attempts: 1,
      clientId: "main-qbittorrent",
      clientItemId: null,
      createdAt: "2026-11-20T10:00:00.000Z",
      lastSeenAt: "2026-11-20T11:00:00.000Z",
      ageMs: 3_600_000,
      unseenForMs: 60_000,
      endReason: null,
      decisionId: null,
      outcome: "finished",
      chain: [],
    }, {
      id: "grab-other",
      releaseId: "release-v1-other",
      title: "Katten 2026 1080p WEB-DL",
      state: "failed",
      attempts: 1,
      clientId: "main-qbittorrent",
      clientItemId: null,
      createdAt: "2026-11-19T10:00:00.000Z",
      lastSeenAt: "2026-11-19T11:00:00.000Z",
      ageMs: 3_600_000,
      unseenForMs: 60_000,
      endReason: "send-refused:auth",
      decisionId: null,
    }],
    counts: { total: 2, byState: { finished: 1, failed: 1 } },
    returned: 2,
    generatedAt: GENERATED_AT,
    note: "",
  };
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") return json({ instances: [] });
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json({ total: 0, byState: {}, items: [] });
    }
    if (call.url.startsWith("/api/downloads/history")) {
      return json({
        ...history,
        grabs: history.grabs.map((grab) => ({ ...grab, chain: [] })),
      });
    }
    return handler(call);
  });

  render(<DownloadsPage />);
  await screen.findByText("Ebenezer 2026 1080p WEB-DL");
  assert.ok(screen.getByText("Katten 2026 1080p WEB-DL"));

  fireEvent.change(screen.getByLabelText("Search downloads"), { target: { value: "Ebenezer" } });
  assert.ok(screen.getByText("Ebenezer 2026 1080p WEB-DL"));
  assert.equal(screen.queryByText("Katten 2026 1080p WEB-DL"), null);
  assert.equal(window.location.search, "?q=Ebenezer");

  const stateFilters = within(screen.getByRole("group", { name: "Download state" }));
  fireEvent.click(stateFilters.getByRole("button", { name: "Failed / vanished (1)" }));
  await screen.findByText("No downloads match this view");
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await screen.findByText("Katten 2026 1080p WEB-DL");
  assert.equal(screen.queryByText("Ebenezer 2026 1080p WEB-DL"), null);
});

test("a grab with an approving decision links to its library title from the title and the action", async () => {
  const history = {
    grabs: [{
      id: "grab-ebenezer",
      releaseId: "release-v1-ebenezer",
      title: "Ebenezer 2026 1080p WEB-DL",
      state: "finished",
      attempts: 1,
      clientId: "main-qbittorrent",
      clientItemId: null,
      createdAt: "2026-11-20T10:00:00.000Z",
      lastSeenAt: "2026-11-20T11:00:00.000Z",
      ageMs: 3_600_000,
      unseenForMs: 60_000,
      endReason: null,
      decisionId: 42,
      catalogKey: "movie:movie:tmdb:603",
      mediaType: "movie",
      outcome: "finished",
      chain: [],
    }],
    counts: { total: 1, byState: { finished: 1 } },
    returned: 1,
    generatedAt: GENERATED_AT,
    note: "",
  };
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") return json({ instances: [] });
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json({ total: 0, byState: {}, items: [] });
    }
    if (call.url.startsWith("/api/downloads/history")) return json(history);
    return handler(call);
  });

  render(<DownloadsPage />);
  const title = await screen.findByRole("link", { name: "Ebenezer 2026 1080p WEB-DL" });
  assert.equal(title.getAttribute("href"), "/library?detail=movie%3Amovie%3Atmdb%3A603&media=movie");
  const action = screen.getByRole("link", { name: "Open Ebenezer 2026 1080p WEB-DL in Library" });
  assert.equal(action.getAttribute("href"), "/library?detail=movie%3Amovie%3Atmdb%3A603&media=movie");
  assertNoForbiddenText();
});

test("a client download link prefills the in-client search and filters the client queue", async () => {
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") return json({ instances: [] });
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json({ total: 1, byState: { finished: 1 }, items: [] });
    }
    if (call.url.startsWith(`/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?`)) {
      return json({ total: 1, matched: 0, byState: { finished: 1 }, items: [] });
    }
    return handler(call);
  });
  window.history.replaceState(null, "", "/downloads?view=clients&q=Ebenezer");

  render(<DownloadsPage />);
  const search = await screen.findByLabelText<HTMLInputElement>("Search torrents in the client");
  await waitFor(() => assert.equal(search.value, "Ebenezer"));
  await waitFor(() =>
    assert.ok(stub?.calls.some((call) => call.url.includes("q=Ebenezer"))),
  );
  await screen.findByText("No torrents match this filter");
});

test("the in-client view lists every torrent with its own client selector and state filter", async () => {
  const queueFor = (prefix: string): Record<string, unknown> => ({
    total: 2,
    byState: { downloading: 1, queued: 1, finished: 40 },
    items: [{
      id: `${prefix}-aaa111`,
      name: `${prefix}.Example.Release-GROUP`,
      state: "downloading",
      progress: 0.42,
      sizeBytes: 943_718_400,
      seeds: 12,
      peers: 3,
      category: "movies",
      tags: ["auto-grab", "4k", "movies"],
    }],
  });
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") {
      return json({
        instances: [
          { id: "old-qbit", name: "Old qBittorrent", enabled: true, kind: "qbittorrent" },
          { id: "jellyfin", name: "Jellyfin", enabled: true, kind: "jellyfin" },
        ],
      });
    }
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json(queueFor("provider"));
    }
    if (call.url === `/api/qbit/${encodeURIComponent("legacy:old-qbit")}/queue?limit=500`) {
      return json(queueFor("legacy"));
    }
    if (call.url.startsWith(`/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?`)) {
      return json({ ...queueFor("provider"), matched: 1, total: 42 });
    }
    if (call.url.startsWith(`/api/qbit/${encodeURIComponent("legacy:old-qbit")}/queue?`)) {
      return json({ ...queueFor("legacy"), matched: 1, total: 42 });
    }
    return handler(call);
  });
  window.history.replaceState(null, "", "/downloads");

  const { container } = render(<DownloadsPage />);
  const views = within(screen.getByRole("group", { name: "Download views" }));
  fireEvent.click(views.getByRole("button", { name: "In client", pressed: false }));
  assert.equal(window.location.search, "?view=clients");

  const selector = (await screen.findByLabelText<HTMLSelectElement>("qBittorrent client"));
  await screen.findByRole("option", { name: PROVIDER.name, exact: true });
  assert.deepEqual(
    Array.from(selector.options).map((option) => option.value),
    ["provider:main-qbittorrent", "legacy:old-qbit"],
  );
  await screen.findByText("provider.Example.Release-GROUP");
  assert.ok(screen.getByText("movies"), "the torrent's category is shown");
  assert.ok(screen.getByText("auto-grab"), "the torrent's tags are shown");
  assert.equal(screen.getAllByText("movies").length, 1, "a tag that repeats the category is not shown twice");
  assert.match(screen.getByText(/Showing 1 of 2 torrents/).textContent ?? "", /2/);
  assert.match(containerText(), /42 torrents in the client|Showing 1 of 2/);
  assert.equal(
    screen.getByRole("link", { name: "add it as a download client" }).getAttribute("href"),
    "/settings?scope=shared&category=downloads&tab=clients#configure-clients",
  );
  assert.match(
    container.querySelector(".main")?.textContent ?? "",
    /Legacy integrations can still be inspected/,
  );

  const statusFilters = within(screen.getByRole("group", { name: "Status" }));
  fireEvent.click(statusFilters.getByRole("button", { name: "Finished / seeding (40)" }));
  await waitFor(() =>
    assert.ok(stub?.calls.some((call) => call.url.includes("state=finished"))),
  );

  fireEvent.change(selector, { target: { value: "legacy:old-qbit" } });
  await screen.findByText("legacy.Example.Release-GROUP");
  await waitFor(() =>
    assert.equal(
      window.location.search,
      `?view=clients&client=${encodeURIComponent("legacy:old-qbit")}`,
    ),
  );

  fireEvent.click(views.getByRole("button", { name: /^Downloads/ }));
  assert.equal(window.location.search, "");
  assert.ok(await screen.findByText("No downloads tracked yet"));
  assertNoForbiddenText();
});

test("in-client category and tag filters narrow the loaded torrents and clear together", async () => {
  const items = [
    {
      id: "aaa111",
      name: "Movie.Release-GROUP",
      state: "downloading",
      progress: 0.5,
      sizeBytes: 1_000_000_000,
      seeds: 5,
      peers: 2,
      category: "movies",
      tags: ["4k", "movies"],
    },
    {
      id: "bbb222",
      name: "Album.Release-GROUP",
      state: "finished",
      progress: 1,
      sizeBytes: 2_000_000_000,
      seeds: 1,
      peers: 0,
      category: "music",
      tags: ["flac"],
    },
  ];
  stub = installFetch((call) => {
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [PROVIDER], count: 1 });
    }
    if (call.url === "/api/integrations") return json({ instances: [] });
    if (call.url === `/api/qbit/${encodeURIComponent("provider:main-qbittorrent")}/queue?limit=500`) {
      return json({ total: 2, byState: { downloading: 1, finished: 1 }, items });
    }
    return handler(call);
  });
  window.history.replaceState(null, "", "/downloads?view=clients");

  render(<DownloadsPage />);
  await screen.findByText("Movie.Release-GROUP");
  assert.ok(screen.getByText("Album.Release-GROUP"));
  assert.equal(
    screen.getByRole("progressbar", { name: "Movie.Release-GROUP progress" }).getAttribute("aria-valuenow"),
    "50",
  );

  await screen.findByRole("group", { name: "Categories" });
  const categories = within(screen.getByRole("group", { name: "Categories" }));
  fireEvent.click(categories.getByRole("button", { name: "movies (1)" }));
  assert.equal(screen.queryByText("Album.Release-GROUP"), null);
  assert.ok(screen.getByText("Movie.Release-GROUP"));
  assert.match(screen.getByText(/Showing 1 of 2 matching torrents/).textContent ?? "", /2/);

  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  assert.ok(screen.getByText("Album.Release-GROUP"));
  const tags = within(screen.getByRole("group", { name: "Tags" }));
  fireEvent.click(tags.getByRole("button", { name: "flac (1)" }));
  assert.equal(screen.queryByText("Movie.Release-GROUP"), null);
  assert.ok(screen.getByText("Album.Release-GROUP"));
  assertNoForbiddenText();
});
