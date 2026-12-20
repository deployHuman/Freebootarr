/**
 * The import after a grab, driven through the real app.
 *
 * `import-after-grab.test.ts` proves the handler against a memory store and a
 * fake client. This spec proves the whole chain the roadmap names: a route
 * sends a grab carrying its decision, the download poll advances it to
 * `finished`, the settings routes name the roots and the mode, and the import
 * poll plans, places, records and commits it — read back through
 * `/api/library`, not through the handler's return value.
 *
 * The grab store is the SQL one, because `imports.grab_id` is a foreign key:
 * the handler's `recordIntent` needs the grab row, which is what production has
 * anyway. The client is the core's memory implementation, so nothing touches a
 * network or real time.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createJobDefinitions, createJobsDeps } from "../src/jobs.js";
import {
  callJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

let app: E2eApp;
let store: import("@freebootarr/core").GrabStore;
let client: import("@freebootarr/core").MemoryClient;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;
let decisionId: number;

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-e2e-import-after-grab-"));
  downloadRoot = path.join(bed, "downloads");
  libraryRoot = path.join(bed, "library");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });

  app = await startE2eApp({
    env: { FREEBOOTARR_CONTACT_URL: "" },
    setup: (core) => {
      store = new core.SqlGrabStore();
      client = new core.MemoryClient({ id: "import-e2e-client" });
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
  assert.equal(settingValue(configured.body, "import.download_root"), downloadRoot);
  assert.equal(settingValue(configured.body, "import.mode"), "apply");

  decisionId = app.core.recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "e2e-import-after-grab",
    subjectName: "E2E Import After Grab",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "fixture", guid: "e2e-import-release" },
  }).id;
});

after(async () => {
  await app.close();
  fs.rmSync(bed, { recursive: true, force: true });
});

test("a finished grab with a decision is imported and read back through /api/library", async () => {
  const grabbed = await postJson(app, "/api/acquisition/grab", {
    release: {
      id: "release-e2e-import",
      title: "E2E Import After Grab",
      link: "https://indexer.example.test/download/e2e-import.torrent",
      protocol: "torrent",
    },
    decisionId,
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  const grab = grabbed.body.grab;
  assert.equal(grab.state, "sent");
  assert.equal(grab.decisionId, decisionId);
  assert.equal(typeof grab.clientItemId, "string");

  const content = "e2e-mkv";
  const item = client.advance(grab.clientItemId, "finished", {
    progress: 1,
    files: [{ name: "Movie/e2e.mkv", sizeBytes: Buffer.byteLength(content), progress: 1 }],
  });
  assert.equal(item.state, "finished");

  const source = path.join(downloadRoot, "Movie", "e2e.mkv");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, content);

  // The manager is what moves the grab record to `finished`; the import poll
  // reacts to that record, not to the client directly. Both ticks are the
  // running process's, through their own routes.
  const polled = await postJson(app, "/api/jobs/download-poll/run", {});
  assert.equal(polled.status, 200, JSON.stringify(polled.body));
  assert.equal(polled.body.run.status, "ok");
  assert.equal(polled.body.run.summary.observed, 1);
  assert.equal(polled.body.run.summary.outcomes[0].state, "finished");

  const run = await postJson(app, "/api/jobs/import-poll/run", {});
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.run.status, "ok", run.body.run.error ?? "the import tick should succeed");
  assert.equal(run.body.run.summary.wired, true);
  assert.equal(run.body.run.summary.candidates, 1);
  assert.equal(run.body.run.summary.imported, 1);
  assert.equal(run.body.run.summary.refused, 0);
  assert.equal(run.body.run.summary.skipped, 0);

  const target = path.join(fs.realpathSync(libraryRoot), "Movie", "e2e.mkv");
  assert.equal(fs.readFileSync(target, "utf8"), content, "the library file is the download's bytes");

  const library = await callJson(app, "/api/library?q=e2e-import-after-grab");
  assert.equal(library.status, 200);
  assert.equal(library.body.entries.length, 1);
  assert.equal(library.body.entries[0].decisionId, decisionId);
  assert.equal(library.body.entries[0].path, target);
  assert.equal(library.body.entries[0].subjectId, "e2e-import-after-grab");

  // The queue is in-flight only; a committed import ends the grab with
  // `cleaned`, which keeps it in the history but out of the active queue.
  const history = await callJson(app, "/api/downloads/history");
  const recorded = history.body.grabs.find((entry: any) => entry.id === grab.id);
  assert.ok(recorded, "the grab is still in the history after the import");
  assert.equal(recorded.state, "cleaned");
});

test("a second tick cannot place the same grab twice", async () => {
  const run = await postJson(app, "/api/jobs/import-poll/run", {});
  assert.equal(run.status, 200);
  assert.equal(run.body.run.status, "ok");
  assert.equal(run.body.run.summary.imported, 0);
  assert.equal(run.body.run.summary.candidates, 0, "the cleaned grab is no longer active");

  const library = await callJson(app, "/api/library?q=e2e-import-after-grab");
  assert.equal(library.body.entries.length, 1, "one import, one library row");
});

test("the downloader's reported namespace maps to the scoped library, not a same-named file", async () => {
  const scopedRoot = path.join(bed, "movies");
  const localMount = path.join(downloadRoot, "mapped");
  fs.mkdirSync(scopedRoot);
  fs.mkdirSync(localMount);
  const configured = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.library_root", value: "" },
      { key: "media.movie.library_root", value: scopedRoot },
    ],
  });
  assert.equal(configured.status, 200);
  assert.equal((await postJson(app, "/api/providers", {
    id: client.id,
    kind: "download-client",
    implementation: "qbittorrent",
    name: "Mapping fixture",
    settings: { baseUrl: "http://127.0.0.1:1", pathMappings: [`/remote/downloads=${localMount}`] },
  })).status, 201);

  const release = await postJson(app, "/api/acquisition/grab", {
    release: {
      id: "release-mapped-movie",
      title: "E2E Import After Grab",
      link: "https://indexer.example.test/download/mapped.torrent",
      protocol: "torrent",
    },
    decisionId,
  });
  assert.equal(release.status, 201, JSON.stringify(release.body));
  const file = "E2E.Import.After.Grab.2020.mkv";
  const correct = "right bytes";
  fs.writeFileSync(path.join(localMount, file), correct);
  fs.writeFileSync(path.join(downloadRoot, file), "wrong bytes");
  client.advance(release.body.grab.clientItemId, "finished", {
    savePath: "/remote/downloads",
    progress: 1,
    files: [{ name: file, sizeBytes: Buffer.byteLength(correct), progress: 1 }],
  });

  assert.equal((await postJson(app, "/api/jobs/download-poll/run", {})).status, 200);
  const imported = await postJson(app, "/api/jobs/import-poll/run", {});
  assert.equal(imported.status, 200);
  const refusals = await callJson(app, "/api/events?type=import.refused");
  assert.equal(imported.body.run.summary.imported, 1, JSON.stringify({
    summary: imported.body.run.summary,
    refusals: refusals.body.events.map((event: { payload: unknown }) => event.payload),
  }));
  const entries = await callJson(app, "/api/library");
  const target = path.join(fs.realpathSync(scopedRoot), file);
  assert.ok(entries.body.entries.some((entry: { path: string }) => entry.path === target));
  assert.equal(fs.readFileSync(target, "utf8"), correct);
});
