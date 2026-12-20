import "./dom";

import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DownloadFoldersCard } from "../components/settings/DownloadFoldersCard";
import { DownloadsPanel } from "../components/settings/DownloadsPanel";
import { assertNoForbiddenText, installFetch, json, overviewFixture } from "./support";

test("Downloads Clients configures through Providers and lists client categories", async () => {
  let configured = false;
  const provider = {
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
  const stub = installFetch((call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") return json({ features: [] });
    if (call.url === "/api/media") return json({ enabled: ["music", "movie", "tv"] });
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [{
        id: "qbittorrent",
        kind: "download-client",
        label: "qBittorrent",
        available: true,
        settings: [{ field: "baseUrl", kind: "url", required: true }],
        secrets: [{ field: "password", required: false }],
      }] });
    }
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: configured ? [provider] : [], count: configured ? 1 : 0 });
    }
    if (call.url === "/api/providers" && call.method === "POST") {
      assert.deepEqual(call.body, {
        id: "main-qbittorrent",
        name: "Main qBittorrent",
        kind: "download-client",
        implementation: "qbittorrent",
        enabled: true,
        settings: { baseUrl: "http://qbit.example.test" },
        secrets: { password: "fixture-password" },
      });
      configured = true;
      return json({ provider }, 201);
    }
    if (call.url === "/api/integrations" && call.method === "GET") {
      return json({ instances: [
        { id: "old-qbit", name: "Old qBittorrent", enabled: true, kind: "qbittorrent" },
        { id: "provider:main-qbittorrent", providerId: "main-qbittorrent", name: provider.name, enabled: true, kind: "qbittorrent" },
        { id: "jellyfin", name: "Jellyfin", enabled: true, kind: "jellyfin" },
      ] });
    }
    if (call.url === "/api/providers/main-qbittorrent/folders") {
      return json({
        providerId: "main-qbittorrent",
        name: provider.name,
        implementation: "qbittorrent",
        mode: "categories",
        basePath: "/downloads",
        baseSource: "configured",
        note: "Categories on this client own their folder.",
        folders: [
          {
            mediaType: "music",
            label: "Music",
            category: "music",
            path: "/downloads/music",
            existingName: "music",
            existingPath: "/downloads/music",
            state: "present",
            repairable: false,
            localPath: "/srv/downloads/music",
            localExists: true,
          },
          {
            mediaType: "movie",
            label: "Movies",
            category: "movies",
            path: "/downloads/movies",
            existingName: null,
            existingPath: null,
            state: "missing",
            repairable: false,
            localPath: "/srv/downloads/movies",
            localExists: false,
          },
          {
            mediaType: "tv",
            label: "TV",
            category: "tv",
            path: "/downloads/tv",
            existingName: "tv",
            existingPath: null,
            state: "no-folder",
            repairable: true,
            localPath: "/srv/downloads/tv",
            localExists: false,
          },
        ],
      });
    }
    if (call.url === "/api/qbit/provider%3Amain-qbittorrent/categories") {
      return json({ categories: ["main-category"] });
    }
    if (call.url === "/api/qbit/legacy%3Aold-qbit/categories") {
      return json({ categories: ["legacy-category"] });
    }
    if (call.url.endsWith("/queue")) {
      return json({
        total: 2,
        byState: { downloading: 1, queued: 1 },
        items: [{
          id: "aaa111",
          name: "Example.Release-GROUP",
          state: "downloading",
          progress: 0.42,
          sizeBytes: 943_718_400,
          seeds: 12,
          peers: 3,
          category: "movies",
          tags: ["auto-grab", "4k", "movies"],
        }],
      });
    }
    throw new Error(`unexpected ${call.method} ${call.url}`);
  });

  try {
    render(
      <DownloadsPanel
        activeTab="clients"
        onTabChange={() => {}}
        rows={[]}
        renderSetting={() => null}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Add client" }));
    fireEvent.mouseDown(await screen.findByRole("option", { name: "qBittorrent", exact: true }));
    fireEvent.change(screen.getByLabelText("Name", { exact: true }), { target: { value: provider.name } });
    fireEvent.change(screen.getByLabelText("qBittorrent address"), { target: { value: provider.settings.baseUrl } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "fixture-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Add", exact: true }));

    const selector = (await screen.findByLabelText<HTMLSelectElement>("qBittorrent client"));
    await within(selector).findByRole("option", { name: provider.name, exact: true });
    assert.deepEqual(
      Array.from(selector.options).map((option) => option.value),
      ["provider:main-qbittorrent", "legacy:old-qbit"],
    );
    assert.equal(selector.value, "provider:main-qbittorrent");
    await screen.findByText("main-category");
    await screen.findByRole("region", { name: "Media folders" });
    assert.ok(screen.getByText("Missing") !== null);
    assert.ok(screen.getByText("No folder") !== null);
    assert.ok(screen.getByRole("button", { name: "Create missing folders" }) !== null);
    assert.match(document.body.textContent ?? "", /Download root: \/downloads/);
    assert.equal(
      screen.getByRole("link", { name: "add it as a download client" }).getAttribute("href"),
      "#configure-clients",
    );
    assert.ok(
      screen.getByRole("link", { name: "Activity → Downloads → In client" }).getAttribute("href") ===
        "/downloads?view=clients",
      "legacy clients are inspected in the Downloads client queue",
    );

    fireEvent.change(selector, { target: { value: "legacy:old-qbit" } });
    await screen.findByText("legacy-category");
    assert.equal(screen.queryByText("main-category"), null);
    assert.equal(stub.calls.filter(({ method, url }) => method === "POST" && url === "/api/providers").length, 1);
    assert.equal(stub.calls.filter(({ method, url }) => method === "POST" && url === "/api/integrations").length, 0);
    assertNoForbiddenText();
  } finally {
    cleanup();
    stub.restore();
  }
});

test("Media folders previews the plan and creates only what is missing when asked", async () => {
  const provider = {
    id: "qbt",
    name: "Main qBittorrent",
    kind: "download-client",
    implementation: "qbittorrent",
    enabled: true,
    available: true,
    archived: false,
    hasSecrets: true,
    settings: { baseUrl: "http://qbit.example.test", savePath: "/downloads" },
  };
  const folders = [
    {
      mediaType: "music",
      label: "Music",
      category: "music",
      path: "/downloads/music",
      existingName: "music",
      existingPath: "/downloads/music",
      state: "present",
      repairable: false,
      localPath: "/srv/downloads/music",
      localExists: true,
    },
    {
      mediaType: "movie",
      label: "Movies",
      category: "movies",
      path: "/downloads/movies",
      existingName: null,
      existingPath: null,
      state: "missing",
      repairable: false,
      localPath: "/srv/downloads/movies",
      localExists: false,
    },
    {
      mediaType: "tv",
      label: "TV",
      category: "tv",
      path: "/downloads/tv",
      existingName: "tv",
      existingPath: null,
      state: "no-folder",
      repairable: true,
      localPath: "/srv/downloads/tv",
      localExists: false,
    },
  ];
  let posted: unknown = null;
  let planReads = 0;
  let created = false;
  const stub = installFetch((call) => {
    if (call.url === "/api/providers/qbt/folders" && call.method === "GET") {
      planReads += 1;
      return json({
        providerId: "qbt",
        name: provider.name,
        implementation: "qbittorrent",
        mode: "categories",
        basePath: "/downloads",
        baseSource: "configured",
        note: "Categories on this client own their folder.",
        folders: created
          ? folders.map((folder) => ({ ...folder, state: "present" }))
          : folders,
      });
    }
    if (call.url === "/api/providers/qbt/folders" && call.method === "POST") {
      posted = call.body;
      created = true;
      return json({
        providerId: "qbt",
        name: provider.name,
        implementation: "qbittorrent",
        mode: "categories",
        basePath: "/downloads",
        baseSource: "configured",
        note: "Categories on this client own their folder.",
        dryRun: false,
        repair: true,
        folders: folders.map((folder) => ({
          ...folder,
          clientAction: folder.state === "missing" ? "created" : folder.state === "no-folder" ? "repaired" : "none",
          clientDetail: null,
          localAction: folder.localExists === true ? "exists" : "created",
          localDetail: null,
        })),
        created: 1,
        repaired: 1,
        localCreated: 2,
        failed: 0,
        changed: true,
      });
    }
    throw new Error(`unexpected ${call.method} ${call.url}`);
  });

  try {
    render(<DownloadFoldersCard providers={[provider]} />);
    await screen.findByRole("region", { name: "Media folders" });
    assert.match(screen.getByText(/Download root:/).textContent ?? "", /\/downloads/);
    const repairBox = await screen.findByRole("checkbox", {
      name: /Also give categories without a folder their canonical path/,
    });
    fireEvent.click(repairBox);
    fireEvent.click(screen.getByRole("button", { name: "Create missing folders" }));

    await waitFor(() =>
      assert.deepEqual(posted, { dryRun: false, repair: true }),
    );
    await screen.findByText(/1 client folder, 1 repaired, 2 local folders\./);
    await waitFor(() => assert.ok(planReads >= 2));
    assertNoForbiddenText();
  } finally {
    cleanup();
    stub.restore();
  }
});
