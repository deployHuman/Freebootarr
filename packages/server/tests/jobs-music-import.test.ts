import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { flac } from "../../core/tests/support-media.js";
import { createJobDefinitions, createJobsDeps } from "../src/jobs.js";
import {
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

let app: E2eApp;
let client: import("@freebootarr/core").MemoryClient;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;
let decisionId: number;
let wantedId: string;

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-music-import-"));
  downloadRoot = path.join(bed, "downloads");
  libraryRoot = path.join(bed, "music");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });
  app = await startE2eApp({
    env: { FREEBOOTARR_CONTACT_URL: "" },
    setup: (core) => {
      const store = new core.SqlGrabStore();
      client = new core.MemoryClient({ id: "music-import-client" });
      const acquisition = {
        store,
        clients: [client] as const,
        service: new core.ProviderService(),
      };
      return {
        downloads: { store },
        acquisition,
        jobs: createJobsDeps({
          jobs: createJobDefinitions(acquisition),
          clock: () => Date.now(),
        }),
      };
    },
  });
  const configured = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.download_root", value: downloadRoot },
      { key: "import.library_root", value: libraryRoot },
      { key: "import.mode", value: "apply" },
    ],
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.body));
  const wanted = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectId: "deezer:800",
    subjectName: "The Band — Blue Album",
  });
  assert.equal(wanted.status, 201, JSON.stringify(wanted.body));
  wantedId = wanted.body.item.id;
  const grabbed = await postJson(app, `/api/wanted/${wantedId}/state`, { state: "grabbed" });
  assert.equal(grabbed.status, 200, JSON.stringify(grabbed.body));
  decisionId = app.core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "deezer:800",
    subjectName: "The Band — Blue Album",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "fixture", guid: "release-music-import" },
  }).id;
});

after(async () => {
  await app.close();
  fs.rmSync(bed, { recursive: true, force: true });
});

test("a finished music grab imports into Artist/Album (Year), marks wanted imported and queues enrichment", async () => {
  const grabbed = await postJson(app, "/api/acquisition/grab", {
    release: {
      id: "release-music-import",
      title: "The Band - Blue Album",
      link: "https://indexer.example.test/download/music.torrent",
      protocol: "torrent",
    },
    decisionId,
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  const bytes = Buffer.concat([
    flac({
      TITLE: "First Song",
      ALBUM: "Blue Album",
      ALBUMARTIST: "The Band",
      ARTIST: "The Band",
      DATE: "2001",
      TRACKNUMBER: "1",
      DISCNUMBER: "1",
    }),
    Buffer.from("AUDIO"),
  ]);
  const source = path.join(downloadRoot, "Blue Album", "01 - First Song.flac");
  const cover = Buffer.from("cover-jpeg-bytes");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bytes);
  fs.writeFileSync(path.join(downloadRoot, "Blue Album", "cover.jpg"), cover);
  const item = client.advance(grabbed.body.grab.clientItemId, "finished", {
    progress: 1,
    files: [
      { name: "Blue Album/01 - First Song.flac", sizeBytes: bytes.length, progress: 1 },
      { name: "Blue Album/cover.jpg", sizeBytes: cover.length, progress: 1 },
    ],
  });
  assert.equal(item.state, "finished");

  const polled = await postJson(app, "/api/jobs/download-poll/run", {});
  assert.equal(polled.status, 200, JSON.stringify(polled.body));
  const imported = await postJson(app, "/api/jobs/import-poll/run", {});
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.run.status, "ok", imported.body.run.error ?? "");
  assert.equal(imported.body.run.summary.imported, 1, JSON.stringify(imported.body.run.summary));
  assert.equal(imported.body.run.summary.refused, 0, JSON.stringify(imported.body.run.summary));

  const list = await fetch(`${app.base}/api/wanted?state=imported`).then(async (res) => (await res.json()) as any);
  assert.equal(list.items.some((entry: any) => entry.id === wantedId), true);

  const importedFile = path.join(
    fs.realpathSync(libraryRoot),
    "The Band",
    "Blue Album (2001)",
    "01 - First Song.flac",
  );
  assert.equal(
    fs.existsSync(importedFile),
    true,
    `the import lands in Artist/Album (Year); found ${JSON.stringify(fs.readdirSync(libraryRoot, { recursive: true }))}`,
  );
  const queued = app.core.selectMusicEnrichment("music:release:deezer:800");
  assert.ok(queued !== null);
  assert.equal(queued.status, "pending");
  assert.equal(queued.root, libraryRoot);

  const metadata = app.core.selectSubjectMetadataByKey("music:release:deezer:800");
  assert.ok(metadata !== null, "the import refreshes the album's catalog metadata");
  assert.equal(metadata.state, "local");
  assert.equal(metadata.name, "Blue Album");
  assert.equal(metadata.year, 2001);
  assert.equal(metadata.poster?.kind, "local");
  assert.equal(metadata.poster?.path, path.join(path.dirname(importedFile), "cover.jpg"));
});

test("a path-mapped client names music from embedded tags after mapping", async () => {
  const wanted = await postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectId: "deezer:801",
    subjectName: "Mapped Artist — Mapped Album",
  });
  assert.equal(wanted.status, 201, JSON.stringify(wanted.body));
  const mappedWantedId = wanted.body.item.id as string;
  assert.equal(
    (await postJson(app, `/api/wanted/${mappedWantedId}/state`, { state: "grabbed" })).status,
    200,
  );
  const mappingDecisionId = app.core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "deezer:801",
    subjectName: "Mapped Artist — Mapped Album",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "fixture", guid: "release-mapped-music" },
  }).id;
  const created = await postJson(app, "/api/providers", {
    id: client.id,
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Mapping fixture",
    settings: {
      baseUrl: "http://127.0.0.1:1",
      pathMappings: [`/remote/downloads=${downloadRoot}`],
    },
  });
  assert.ok(created.status === 200 || created.status === 201, JSON.stringify(created.body));

  const bytes = Buffer.concat([
    flac({
      TITLE: "Mapped Track",
      ALBUM: "Mapped Album",
      ALBUMARTIST: "Mapped Artist",
      ARTIST: "Mapped Artist",
      DATE: "2001-05-14",
      TRACKNUMBER: "1",
      DISCNUMBER: "1",
    }),
    Buffer.from("AUDIO-MAPPED"),
  ]);
  const remoteRelative = "Mapped Artist - Mapped Album - 2001 [24-44]/01. Mapped Track.flac";
  const remoteCover = "Mapped Artist - Mapped Album - 2001 [24-44]/cover.jpg";
  const remotePlaylist = "Mapped Artist - Mapped Album - 2001 [24-44]/00.Info.m3u";
  const localSource = path.join(downloadRoot, "music", remoteRelative);
  fs.mkdirSync(path.dirname(localSource), { recursive: true });
  fs.writeFileSync(localSource, bytes);
  fs.writeFileSync(path.join(downloadRoot, "music", remoteCover), "cover-bytes");
  fs.writeFileSync(path.join(downloadRoot, "music", remotePlaylist), "#EXTM3U\n");

  const grabbed = await postJson(app, "/api/acquisition/grab", {
    release: {
      id: "release-mapped-music",
      title: "Mapped Artist - Mapped Album - 2001 [24-44]",
      link: "https://indexer.example.test/download/music-mapped.torrent",
      protocol: "torrent",
    },
    decisionId: mappingDecisionId,
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  client.advance(grabbed.body.grab.clientItemId, "finished", {
    savePath: "/remote/downloads/music",
    progress: 1,
    files: [
      { name: remoteRelative, sizeBytes: bytes.length, progress: 1 },
      { name: remoteCover, sizeBytes: 11, progress: 1 },
      { name: remotePlaylist, sizeBytes: 8, progress: 1 },
    ],
  });

  const polled = await postJson(app, "/api/jobs/download-poll/run", {});
  assert.equal(polled.status, 200, JSON.stringify(polled.body));
  const imported = await postJson(app, "/api/jobs/import-poll/run", {});
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.run.status, "ok", imported.body.run.error ?? "");
  assert.equal(imported.body.run.summary.imported, 1, JSON.stringify(imported.body.run.summary));
  assert.equal(imported.body.run.summary.refused, 0, JSON.stringify(imported.body.run.summary));

  const expected = path.join(
    fs.realpathSync(libraryRoot),
    "Mapped Artist",
    "Mapped Album (2001)",
    "01 - Mapped Track.flac",
  );
  assert.equal(
    fs.existsSync(expected),
    true,
    `mapped music must be named from tags; found ${JSON.stringify(
      fs.readdirSync(libraryRoot, { recursive: true }),
    )}`,
  );
  assert.equal(
    fs.existsSync(path.join(path.dirname(expected), "cover.jpg")),
    true,
    "album-level sidecars follow the album folder",
  );
  assert.equal(
    fs.existsSync(path.join(libraryRoot, "Mapped Artist - Mapped Album - 2001 [24-44]")),
    false,
    "no sidecar is left under the release folder name",
  );
});
