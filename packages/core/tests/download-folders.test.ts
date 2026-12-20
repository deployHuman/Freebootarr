import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DOWNLOAD_FOLDERS,
  assignDownloadFolders,
  canonicalDownloadPath,
  folderForCategory,
  folderNameForCategory,
  joinDownloadPath,
  localDownloadFolderPath,
  resolveDownloadDestination,
  sameDownloadPath,
} from "../src/downloads/folders.js";
import {
  applyDownloadFolders,
  planDownloadFolders,
} from "../src/downloads/folder-plan.js";
import type {
  AddRequest,
  AddResult,
  ClientFolder,
  ClientFolderPort,
  ClientItem,
  DownloadClient,
} from "../src/clients/types.js";

class FolderFakeClient implements DownloadClient {
  readonly id = "folders-test";
  readonly protocol = "torrent" as const;
  folders: ClientFolder[] = [];
  readonly created: { name: string; path: string }[] = [];
  readonly updated: { name: string; path: string }[] = [];
  reportedDefault: string | null = "/reported/downloads";

  readonly folderPort: ClientFolderPort = {
    listFolders: async () => this.folders.map((folder) => ({ ...folder })),
    createFolder: async (name, path) => {
      this.created.push({ name, path });
      if (this.folders.some((folder) => folder.name.toLowerCase() === name.toLowerCase())) {
        return false;
      }
      this.folders.push({ name, path });
      return true;
    },
    updateFolder: async (name, path) => {
      this.updated.push({ name, path });
      this.folders = this.folders.map((folder) =>
        folder.name === name ? { ...folder, path } : folder,
      );
    },
  };

  async test(): Promise<void> {}
  async list(): Promise<readonly ClientItem[]> { return []; }
  async get(): Promise<ClientItem | null> { return null; }
  async add(_request: AddRequest): Promise<AddResult> { return { id: "id", duplicate: false }; }
  async remove(): Promise<void> {}
  async defaultDownloadPath(): Promise<string | null> { return this.reportedDefault; }
}

class PathFakeClient implements DownloadClient {
  readonly id = "path-test";
  readonly protocol = "torrent" as const;
  async test(): Promise<void> {}
  async list(): Promise<readonly ClientItem[]> { return []; }
  async get(): Promise<ClientItem | null> { return null; }
  async add(_request: AddRequest): Promise<AddResult> { return { id: "id", duplicate: false }; }
  async remove(): Promise<void> {}
}

test("the canonical layout is our English default, one folder per media type", () => {
  assert.deepEqual(
    DOWNLOAD_FOLDERS.map(({ mediaType, folder, category, label }) => ({
      mediaType,
      folder,
      category,
      label,
    })),
    [
      { mediaType: "music", folder: "music", category: "music", label: "Music" },
      { mediaType: "movie", folder: "movies", category: "movies", label: "Movies" },
      { mediaType: "tv", folder: "tv", category: "tv", label: "TV" },
    ],
  );
  assert.equal(folderForCategory("Movies")?.folder, "movies");
  assert.equal(folderForCategory(" SHOW "), null);
  assert.equal(folderNameForCategory("Music"), "music");
  assert.equal(folderNameForCategory("custom"), "custom");
});

test("joining a download path keeps separator style, roots and an existing folder", () => {
  assert.equal(joinDownloadPath("/downloads", "movies"), "/downloads/movies");
  assert.equal(joinDownloadPath("/downloads/", "movies"), "/downloads/movies");
  assert.equal(joinDownloadPath("D:\\Downloads\\", "tv"), "D:\\Downloads\\tv");
  assert.equal(joinDownloadPath("/downloads/tv", "tv"), "/downloads/tv");
  assert.equal(joinDownloadPath("/", "music"), "/music");
  assert.equal(joinDownloadPath("C:", "music"), "C:\\music");
  assert.equal(joinDownloadPath("", "music"), null);
  assert.equal(joinDownloadPath("/downloads", ""), "/downloads");
  assert.equal(sameDownloadPath("D:\\Downloads\\Movies\\", "d:/downloads/movies"), true);
  assert.equal(canonicalDownloadPath("/downloads/movies/"), "/downloads/movies");
});

test("a canonical media category gets its sub-folder, explicit and custom paths do not", async () => {
  assert.equal(
    await resolveDownloadDestination({ requestedSavePath: "/exact", category: "movies" }),
    "/exact",
  );
  assert.equal(
    await resolveDownloadDestination({ configuredPath: "/downloads", category: "movies" }),
    "/downloads/movies",
  );
  assert.equal(
    await resolveDownloadDestination({ configuredPath: "/downloads/music", category: "music" }),
    "/downloads/music",
  );
  assert.equal(
    await resolveDownloadDestination({ configuredPath: "/downloads", category: "custom" }),
    "/downloads",
  );
  assert.equal(
    await resolveDownloadDestination({
      configuredPath: null,
      category: "tv",
      defaultPath: async () => "/reported",
    }),
    "/reported/tv",
  );
  assert.equal(
    await resolveDownloadDestination({
      configuredPath: null,
      category: "tv",
      defaultPath: async () => { throw new Error("client unreachable"); },
    }),
    null,
    "a failed default read never blocks the add",
  );
});

test("folder assignment distinguishes present, missing, pathless, custom and manual states", () => {
  const assignments = assignDownloadFolders({
    basePath: "/downloads",
    mode: "categories",
    existing: [
      { name: "Music", path: "/downloads/music" },
      { name: "tv", path: null },
      { name: "movies", path: "/custom/movies" },
    ],
  });
  assert.deepEqual(
    assignments.map(({ mediaType, state, existingName, repairable, path }) => ({
      mediaType,
      state,
      existingName,
      repairable,
      path,
    })),
    [
      { mediaType: "music", state: "present", existingName: "Music", repairable: false, path: "/downloads/music" },
      { mediaType: "movie", state: "different-folder", existingName: "movies", repairable: false, path: "/downloads/movies" },
      { mediaType: "tv", state: "no-folder", existingName: "tv", repairable: true, path: "/downloads/tv" },
    ],
  );

  const missing = assignDownloadFolders({ basePath: "/downloads", mode: "categories", existing: [] });
  assert.ok(missing.every((item) => item.state === "missing"));

  const routed = assignDownloadFolders({ basePath: "/downloads", mode: "paths", existing: [] });
  assert.ok(routed.every((item) => item.state === "routed" && item.path?.startsWith("/downloads/")));

  const manual = assignDownloadFolders({ basePath: "/downloads", mode: "manual", existing: [] });
  assert.ok(manual.every((item) => item.state === "manual" && item.path === null));

  const noBase = assignDownloadFolders({ basePath: null, mode: "categories", existing: [] });
  assert.ok(noBase.every((item) => item.state === "no-base" && item.path === null));
});

test("a client path maps to a local folder only inside import.download_root", () => {
  assert.equal(
    localDownloadFolderPath({
      clientPath: "/downloads/movies",
      pathMappings: ["/downloads=/mnt/downloads"],
      downloadRoot: "/mnt/downloads",
    }),
    "/mnt/downloads/movies",
  );
  assert.equal(
    localDownloadFolderPath({
      clientPath: "/downloads/movies",
      pathMappings: ["/downloads=/mnt/elsewhere"],
      downloadRoot: "/mnt/downloads",
    }),
    null,
    "a mapping outside the configured root is not a directory to create",
  );
  assert.equal(
    localDownloadFolderPath({
      clientPath: "/mnt/downloads/movies",
      pathMappings: [],
      downloadRoot: "/mnt/downloads",
    }),
    "/mnt/downloads/movies",
  );
  assert.equal(
    localDownloadFolderPath({
      clientPath: "/downloads/../etc",
      pathMappings: ["/downloads=/mnt/downloads"],
      downloadRoot: "/mnt/downloads",
    }),
    null,
  );
  assert.equal(
    localDownloadFolderPath({
      clientPath: "/downloads/movies",
      pathMappings: ["/downloads=/mnt/downloads"],
      downloadRoot: "",
    }),
    null,
  );
});

test("planning a qBittorrent-like client compares categories and maps local folders", async () => {
  const client = new FolderFakeClient();
  client.folders = [
    { name: "Music", path: "/downloads/music" },
    { name: "tv", path: "" },
  ];
  const plan = await planDownloadFolders({
    providerId: "qbt",
    name: "Main qBittorrent",
    implementation: "qbittorrent",
    protocol: "torrent",
    configuredBasePath: "/downloads",
    pathMappings: ["/downloads=/srv/downloads"],
    downloadRoot: "/srv/downloads",
    client,
    pathExists: async (directory) => directory === "/srv/downloads/music",
  });

  assert.equal(plan.mode, "categories");
  assert.equal(plan.basePath, "/downloads");
  assert.equal(plan.baseSource, "configured");
  assert.deepEqual(
    plan.folders.map(({ mediaType, state, existingName, localPath, localExists }) => ({
      mediaType,
      state,
      existingName,
      localPath,
      localExists,
    })),
    [
      { mediaType: "music", state: "present", existingName: "Music", localPath: "/srv/downloads/music", localExists: true },
      { mediaType: "movie", state: "missing", existingName: null, localPath: "/srv/downloads/movies", localExists: false },
      { mediaType: "tv", state: "no-folder", existingName: "tv", localPath: "/srv/downloads/tv", localExists: false },
    ],
  );
});

test("applying folders previews by default, creates missing folders, repairs only on request and never overwrites custom paths", async () => {
  const client = new FolderFakeClient();
  client.folders = [
    { name: "music", path: "/downloads/music" },
    { name: "movies", path: "/custom/movies" },
    { name: "tv", path: null },
  ];
  const made: string[] = [];
  const input = {
    providerId: "qbt",
    name: "Main qBittorrent",
    implementation: "qbittorrent",
    protocol: "torrent" as const,
    configuredBasePath: "/downloads",
    pathMappings: [],
    downloadRoot: "/downloads",
    client,
    pathExists: async () => false,
    makeDirectory: async (directory: string) => { made.push(directory); },
  };

  const preview = await applyDownloadFolders(input);
  assert.equal(preview.dryRun, true, "apply defaults to a preview");
  assert.equal(preview.changed, false);
  assert.deepEqual(client.created, []);
  assert.deepEqual(client.updated, []);
  assert.deepEqual(made, []);
  assert.equal(preview.folders.find((item) => item.mediaType === "tv")?.clientAction, "none");
  assert.equal(preview.folders.find((item) => item.mediaType === "movie")?.state, "different-folder");

  const applied = await applyDownloadFolders(
    { ...input, client: new FolderFakeClient() },
    { dryRun: false },
  );
  // The fresh client has no categories: all three are missing, and custom paths
  // never exist to be overwritten.
  assert.deepEqual(applied.folders.map((item) => item.clientAction), ["created", "created", "created"]);
  assert.equal(applied.created, 3);
  assert.equal(applied.localCreated, 3);
  assert.deepEqual(made.sort(), ["/downloads/movies", "/downloads/music", "/downloads/tv"]);

  const repaired = await applyDownloadFolders(
    { ...input, client: new FolderFakeClient() },
    { dryRun: false, repair: true },
  );
  assert.equal(repaired.folders.find((item) => item.mediaType === "tv")?.clientAction, "created");
});

test("repair sets a pathless category's folder and leaves a custom folder alone", async () => {
  const client = new FolderFakeClient();
  client.folders = [
    { name: "music", path: "/downloads/music" },
    { name: "movies", path: "/custom/movies" },
    { name: "tv", path: null },
  ];
  const input = {
    providerId: "qbt",
    name: "Main qBittorrent",
    implementation: "qbittorrent",
    protocol: "torrent" as const,
    configuredBasePath: "/downloads",
    pathMappings: [],
    downloadRoot: "",
    client,
    pathExists: async () => true,
    makeDirectory: async () => {},
  };

  const preview = await applyDownloadFolders(input, { repair: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.folders.find((item) => item.mediaType === "tv")?.clientAction, "would-repair");

  const applied = await applyDownloadFolders(input, { dryRun: false, repair: true });
  assert.deepEqual(client.updated, [{ name: "tv", path: "/downloads/tv" }]);
  assert.equal(applied.repaired, 1);
  assert.equal(applied.created, 0);
  assert.equal(applied.folders.find((item) => item.mediaType === "movie")?.clientAction, "none");
  assert.equal(client.folders.find((folder) => folder.name === "movies")?.path, "/custom/movies");
});

test("a path-only client is routed on grab and only local folders are created", async () => {
  const client = new PathFakeClient();
  const made: string[] = [];
  const plan = await planDownloadFolders({
    providerId: "deluge",
    name: "Deluge",
    implementation: "deluge",
    protocol: "torrent",
    configuredBasePath: null,
    pathMappings: [],
    downloadRoot: "/downloads",
    client,
    pathExists: async () => false,
  });
  assert.equal(plan.mode, "paths");
  assert.equal(plan.basePath, null);
  assert.equal(plan.baseSource, "none");
  assert.deepEqual(plan.folders.map((item) => item.state), ["no-base", "no-base", "no-base"]);

  const withBase = await planDownloadFolders({
    providerId: "deluge",
    name: "Deluge",
    implementation: "deluge",
    protocol: "torrent",
    configuredBasePath: "/downloads",
    pathMappings: [],
    downloadRoot: "/downloads",
    client,
    pathExists: async () => false,
  });
  assert.deepEqual(withBase.folders.map((item) => `${item.state}:${item.path}`), [
    "routed:/downloads/music",
    "routed:/downloads/movies",
    "routed:/downloads/tv",
  ]);

  const applied = await applyDownloadFolders(
    {
      providerId: "deluge",
      name: "Deluge",
      implementation: "deluge",
      protocol: "torrent",
      configuredBasePath: "/downloads",
      pathMappings: [],
      downloadRoot: "/downloads",
      client,
      pathExists: async () => false,
      makeDirectory: async (directory) => { made.push(directory); },
    },
    { dryRun: false },
  );
  assert.equal(applied.created, 0, "a path-only client has no category API to call");
  assert.equal(applied.localCreated, 3);
  assert.deepEqual(made.sort(), ["/downloads/movies", "/downloads/music", "/downloads/tv"]);
});

test("SABnzbd is reported as a manual step with no catalog to compare", async () => {
  const plan = await planDownloadFolders({
    providerId: "sab",
    name: "SABnzbd",
    implementation: "sabnzbd",
    protocol: "usenet",
    configuredBasePath: "/downloads",
    pathMappings: [],
    downloadRoot: "/downloads",
  });
  assert.equal(plan.mode, "manual");
  assert.equal(plan.basePath, null);
  assert.ok(plan.folders.every((item) => item.state === "manual" && item.path === null));
  assert.match(plan.note, /configured inside SABnzbd/);
});
