/**
 * The import route, against a real filesystem and the real record.
 *
 * The engine has its own tests; this file owns the HTTP contract and the one
 * thing the engine deliberately does not do — record the placement. So the
 * beds are real directories with real files (a hardlink is only a hardlink on a
 * real inode), the decision and library rows go through SQLite in a temp state
 * directory, and the library route is mounted beside the import route so
 * "GET /api/library starts returning rows" is proven through the route a client
 * calls rather than by inspecting the record directly.
 *
 * `app.ts` belongs to another workstream, so the test builds the same small
 * router the app will: URL parsing, the router-module protocol, and the same
 * error envelope.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type { ImportDeps } from "../src/import.js";
import type { LibraryDeps } from "../src/library.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-import-http-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type ImportModule = typeof import("../src/import.js");
type LibraryModule = typeof import("../src/library.js");
type HttpModule = typeof import("../src/http.js");

let core: Core;
let importRoute: ImportModule;
let libraryModule: LibraryModule;
let httpModule: HttpModule;
let server: http.Server;
let base: string;
let currentDeps: ImportDeps = {};

const beds: string[] = [];

interface Bed {
  readonly root: string;
  readonly download: string;
  readonly library: string;
}

function makeBed(): Bed {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-import-http-bed-"));
  beds.push(root);
  const download = path.join(root, "downloads");
  const library = path.join(root, "library");
  fs.mkdirSync(download, { recursive: true });
  fs.mkdirSync(library, { recursive: true });
  return { root, download, library };
}

/** Write a file under the download root and describe it the way a client would. */
function put(bed: Bed, name: string, content: string) {
  const sourcePath = path.join(bed.download, name);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, content);
  return { sourcePath, relativeName: name, sizeBytes: Buffer.byteLength(content) };
}

function requestBody(bed: Bed, files: readonly unknown[], extra: Record<string, unknown> = {}) {
  return { downloadRoot: bed.download, libraryRoot: bed.library, files, ...extra };
}

function approvedDecision(subjectId: string): number {
  return core.recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId,
    subjectName: `Subject ${subjectId}`,
    action: "import",
    outcome: "approved",
  }).id;
}

/**
 * An approved decision carrying the rank, components and release the upgrade
 * comparison reads. The release is required: without it a decision cannot name
 * what would replace the file, so the intent builder declines.
 */
function rankedDecision(
  subjectId: string,
  rank: number,
  components: Record<string, number> = { chart: 0.5 },
): number {
  return core.recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId,
    subjectName: `Subject ${subjectId}`,
    action: "import",
    outcome: "approved",
    quality: { raterId: "test-ladder", raterVersion: 1, rank, label: `rank ${rank}` },
    components,
    score: core.scoreComponents({ ...components }, core.effectiveSettings().weights),
    release: { indexerId: "test-indexer", guid: `${subjectId}-release`, sizeBytes: 1024 },
  }).id;
}

/** The library row a previous import would have written at `target`. */
function seedLibraryRow(decisionId: number, target: string, bytes: number): void {
  core.recordLibraryPlacements({
    decisionId,
    placements: [{ path: target, how: "link", bytes }],
  });
}

function allowUpgrades(value: boolean): void {
  const result = core.writeSettings(
    [{ key: "import.allow_upgrades", value }],
    "test:import-upgrade",
  );
  assert.equal(result.ok, true, result.ok ? undefined : JSON.stringify(result.errors));
}

/** Old library file at the target, and the row that says a previous import put it there. */
function seedExisting(bed: Bed, name: string, content: string, rank = 1): number {
  const target = targetUnder(bed, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  const decisionId = rankedDecision(`existing-${name}`, rank);
  seedLibraryRow(decisionId, target, Buffer.byteLength(content));
  return decisionId;
}

const libraryDeps: LibraryDeps = {
  list: (query) => core.listLibraryEntries(query),
  get: (id) => core.getLibraryEntry(id),
  stats: () => core.libraryStats(),
};

async function dispatch(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
): Promise<void> {
  const method = request.method ?? "GET";
  if (await importRoute.handleImport(request, response, url, url.pathname, method, currentDeps)) {
    return;
  }
  if (libraryModule.handleLibrary(request, response, url, url.pathname, method, libraryDeps)) {
    return;
  }
  httpModule.send(response, 404, { error: { message: "not found" } });
}

before(async () => {
  core = await import("@freebootarr/core");
  importRoute = await import("../src/import.js");
  libraryModule = await import("../src/library.js");
  httpModule = await import("../src/http.js");
  core.migrate();

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void dispatch(request, response, url).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof httpModule.HttpError) {
        httpModule.send(response, error.status, { error: { message: error.message } });
        return;
      }
      if (error instanceof TypeError || error instanceof RangeError) {
        httpModule.send(response, 400, { error: { message: error.message } });
        return;
      }
      httpModule.send(response, 500, { error: { message: "internal error" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => {
  currentDeps = {};
  // Upgrades are opt-in; a test that turns them on must not leak the switch
  // into the next one. The default is restored from the settings store, not
  // from a copy of the code default.
  core.resetSetting("import.allow_upgrades", "test:import-upgrade");
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core?.closeDb();
  for (const root of beds) fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  data: any;
  allow?: string | undefined;
}

async function call(route: string, payload?: unknown, method = "POST"): Promise<Reply> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  return {
    status: response.status,
    data: await response.json(),
    allow: response.headers.get("allow") ?? undefined,
  };
}

function targetUnder(bed: Bed, relativeName: string): string {
  return path.join(fs.realpathSync(bed.library), relativeName);
}

test("a plan reports placements and refusals, and touches nothing", async () => {
  const bed = makeBed();
  const importRowsBefore = (await new core.SqlImportStore().listImports()).length;
  const good = put(bed, "Movie/movie.mkv", "movie bytes");
  const outside = path.join(bed.root, "outside.mkv");
  fs.writeFileSync(outside, "outside the download root");

  const { status, data } = await call(
    "/api/import/plan",
    requestBody(bed, [
      good,
      { relativeName: "Movie/escape.mkv", sourcePath: outside },
      { relativeName: "../traversal.mkv" },
    ]),
  );

  assert.equal(status, 200);
  assert.equal(data.applied, false);
  assert.equal(data.dryRun, true);
  assert.equal(data.placed.length, 0);

  assert.equal(data.plan.summary.link, 1);
  assert.equal(data.plan.summary.copy, 0);
  assert.equal(data.plan.steps.length, 1);
  assert.equal(
    path.relative(fs.realpathSync(bed.library), data.plan.steps[0].to),
    path.join("Movie", "movie.mkv"),
    "the default target keeps the reported name, under the library root",
  );
  assert.ok(data.plan.steps[0].because.length > 0, "the plan says why the mechanism was chosen");
  assert.equal(data.plan.roots.libraryRoot, fs.realpathSync(bed.library));

  assert.deepEqual(
    data.refused.map((refusal: { code: string }) => refusal.code).sort(),
    ["outside-download-root", "traversal"],
  );
  assert.equal(data.recording.status, "skipped");

  // Nothing was written and nothing was taken: no row, no bytes.
  assert.equal(
    (await new core.SqlImportStore().listImports()).length,
    importRowsBefore,
    "a dry run records nothing",
  );
  assert.deepEqual(fs.readdirSync(bed.library), []);
  assert.equal(fs.readFileSync(good.sourcePath, "utf8"), "movie bytes");
  assert.equal(fs.readFileSync(outside, "utf8"), "outside the download root");
});

test("the mutating route plans unless apply is exactly true", async () => {
  const bed = makeBed();
  const importRowsBefore = (await new core.SqlImportStore().listImports()).length;
  const file = put(bed, "Show/episode.mkv", "episode");
  const payload = requestBody(bed, [file]);

  const withoutApply = await call("/api/import", payload);
  assert.equal(withoutApply.status, 200);
  assert.equal(withoutApply.data.applied, false);
  assert.equal(withoutApply.data.dryRun, true);
  assert.equal(withoutApply.data.placed.length, 0);
  assert.deepEqual(fs.readdirSync(bed.library), []);

  // A string "true" is not the boolean the contract asks for.
  const stringApply = await call("/api/import", { ...payload, apply: "true" });
  assert.equal(stringApply.data.applied, false);
  assert.equal(stringApply.data.placed.length, 0);
  assert.deepEqual(fs.readdirSync(bed.library), []);

  // The plan route has nowhere to put an apply, even if the body carries one.
  const planWithApply = await call("/api/import/plan", { ...payload, apply: true });
  assert.equal(planWithApply.data.applied, false);
  assert.equal(planWithApply.data.dryRun, true);
  assert.equal(planWithApply.data.placed.length, 0);
  assert.deepEqual(fs.readdirSync(bed.library), []);
  assert.equal(fs.readFileSync(file.sourcePath, "utf8"), "episode");

  // None of those three requests was an apply, so none wrote an import row.
  assert.equal(
    (await new core.SqlImportStore().listImports()).length,
    importRowsBefore,
    "a planning request records nothing",
  );
});

test("apply places the file, records it, and GET /api/library returns the row", async () => {
  const bed = makeBed();
  const file = put(bed, "Movie/movie.mkv", "hello");
  const decisionId = approvedDecision("import-route-places");

  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file], { apply: true, decisionId }),
  });

  assert.equal(status, 200);
  assert.equal(data.applied, true);
  assert.equal(data.dryRun, false);
  assert.equal(data.placed.length, 1);
  assert.equal(data.refused.length, 0);

  const placed = data.placed[0];
  assert.equal(path.basename(placed.path), "movie.mkv");
  assert.equal(fs.readFileSync(placed.path, "utf8"), "hello");
  assert.ok(["link", "copy"].includes(placed.how));
  assert.equal(placed.bytes, 5);

  // A move was not requested or allowed, so the downloader's name survives.
  assert.equal(fs.existsSync(file.sourcePath), true);

  assert.equal(data.recording.status, "recorded");
  assert.equal(data.recording.entries.length, 1);
  assert.equal(data.recording.entries[0].created, true);
  assert.equal(data.recording.entries[0].path, placed.path);

  const library = await call(
    `/api/library?q=${encodeURIComponent("import-route-places")}`,
    undefined,
    "GET",
  );
  assert.equal(library.status, 200);
  assert.equal(library.data.entries.length, 1);
  assert.equal(library.data.entries[0].path, placed.path);
  assert.equal(library.data.entries[0].decisionId, decisionId);
  assert.equal(library.data.entries[0].placedHow, placed.how);
});

test("a partial result reports both the placed file and the refusal", async () => {
  const bed = makeBed();
  const good = put(bed, "Movie/good.mkv", "good");
  const bad = put(bed, "Movie/bad.exe", "bad");
  const decisionId = approvedDecision("import-route-partial");

  const { data } = await call("/api/import", {
    ...requestBody(bed, [good, bad], { apply: true, decisionId }),
  });

  assert.equal(data.applied, true);
  assert.equal(data.placed.length, 1);
  assert.equal(data.refused.length, 1);
  assert.equal(data.refused[0].code, "extension-not-allowed");
  assert.equal(data.refused[0].path, bad.sourcePath);
  assert.ok(data.refused[0].message.length > 0);

  assert.deepEqual(fs.readdirSync(path.join(bed.library, "Movie")), ["good.mkv"]);
  assert.equal(fs.readFileSync(bad.sourcePath, "utf8"), "bad", "a refusal is not a deletion");
  assert.equal(data.recording.status, "recorded");
  assert.equal(data.recording.entries.length, 1, "only the placed file is recorded");
});

test("a parent segment is refused by code, on the source and on the target", async () => {
  const bed = makeBed();
  const secret = path.join(bed.root, "secret.mkv");
  fs.writeFileSync(secret, "secret");
  const file = put(bed, "ok.mkv", "ok");

  const { data } = await call(
    "/api/import/plan",
    requestBody(bed, [
      { relativeName: "../secret.mkv" },
      { relativeName: file.relativeName, target: "../escaped.mkv" },
    ]),
  );

  assert.equal(data.plan.steps.length, 0);
  assert.equal(data.refused.length, 2);
  assert.ok(
    data.refused.every((refusal: { code: string }) => refusal.code === "traversal"),
    "both are the engine's traversal refusal, not an incidental ENOENT",
  );
  assert.equal(fs.readFileSync(secret, "utf8"), "secret");
  assert.equal(fs.existsSync(path.join(bed.library, "..", "escaped.mkv")), false);
  assert.deepEqual(fs.readdirSync(bed.library), []);
});

test("the source survives unless move was requested and allowed", async () => {
  const bed = makeBed();
  const decisionId = approvedDecision("import-route-move");

  // Requested, but the operator's switch is off: still a link.
  const kept = put(bed, "links/keep.mkv", "keep");
  const linked = await call("/api/import", {
    ...requestBody(bed, [kept], { apply: true, decisionId, allowMove: true }),
  });
  assert.equal(linked.data.placed.length, 1);
  assert.equal(linked.data.placed[0].how, "link");
  assert.equal(fs.existsSync(kept.sourcePath), true, "a move nobody allowed must not happen");

  // Both switches on: a move, and the downloader's name is gone.
  currentDeps = { options: { allowMove: true, allowSymlinkSource: false } };
  const moved = put(bed, "moves/move.mkv", "move");
  const reply = await call("/api/import", {
    ...requestBody(bed, [moved], { apply: true, decisionId, allowMove: true }),
  });

  assert.equal(reply.data.placed.length, 1);
  assert.equal(reply.data.placed[0].how, "move");
  assert.equal(fs.existsSync(moved.sourcePath), false);
  assert.equal(fs.readFileSync(reply.data.placed[0].path, "utf8"), "move");
});

test("an ordinary apply with no decision is refused before any placement", async () => {
  const bed = makeBed();
  const file = put(bed, "no-decision/guarded.mkv", "bytes");
  const { status, data } = await call("/api/import", requestBody(bed, [file], { apply: true }));
  assert.equal(status, 409, JSON.stringify(data));
  assert.equal(data.error.code, "not-recorded");
  assert.match(data.error.message, /nothing was placed/);
  assert.deepEqual(data.plan.steps, []);
  assert.deepEqual(data.placed, []);
  assert.equal(data.recording.status, "unavailable");
  const recorded = await new core.SqlImportStore().getImport(String(data.importId));
  assert.equal(recorded?.state, "failed");
  assert.equal(recorded?.reasonCode, "not-recorded");
  assert.deepEqual(fs.readdirSync(bed.library), []);
  assert.equal(fs.readFileSync(file.sourcePath, "utf8"), "bytes");
});

test("explicit manual placeOnly preserves placement without a library row", async () => {
  const bed = makeBed();
  const file = put(bed, "no-decision/unique.mkv", "bytes");
  const importRowsBefore = new Set(
    (await new core.SqlImportStore().listImports()).map((row) => row.id),
  );

  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file], { apply: true, placeOnly: true }),
  });

  assert.equal(status, 409, "bytes with no library row is a failure");
  assert.equal(data.error.code, "not-recorded");
  assert.match(data.error.message, /placed but not recorded/);
  assert.equal(data.applied, true);
  assert.equal(data.placed.length, 1);
  assert.equal(data.recording.status, "unavailable");
  assert.match(data.recording.reason, /decision/);
  assert.equal(data.importState, "failed");

  // The evidence is still in the body: the file is on disk and the row says
  // the import failed rather than claiming a commit it never reached.
  assert.equal(fs.readFileSync(data.placed[0].path, "utf8"), "bytes");
  const rows = (await new core.SqlImportStore().listImports()).filter(
    (row) => !importRowsBefore.has(row.id),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, "failed");
  assert.equal(rows[0]?.reasonCode, "not-recorded");
  assert.equal(rows[0]?.source, "manual");

  const library = await call(
    `/api/library?q=${encodeURIComponent("no-decision/unique")}`,
    undefined,
    "GET",
  );
  assert.equal(library.data.entries.length, 0);
});

test("a recording failure is a 409, not a success envelope", async () => {
  const bed = makeBed();
  const file = put(bed, "orphan/orphan.mkv", "orphan");
  const decisionId = approvedDecision("import-recorder-throws");
  currentDeps = {
    record: (input) => {
      assert.equal(core.recordLibraryPlacements(input).length, 1);
      throw new Error("the library is not writable");
    },
  };

  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file], { apply: true, decisionId }),
  });

  assert.equal(status, 409);
  assert.equal(data.error.code, "recording-failed");
  assert.match(data.error.message, /the library is not writable/);
  assert.equal(data.applied, true);
  assert.equal(data.placed.length, 1);
  assert.equal(data.recording.status, "failed");
  assert.equal(data.importState, "failed");
  assert.equal(fs.readFileSync(data.placed[0].path, "utf8"), "orphan");
  assert.equal(core.listLibraryEntries({ text: "import-recorder-throws" }).entries.length, 0);
});

test("a decision that does not exist is refused before any byte moves", async () => {
  const bed = makeBed();
  const file = put(bed, "unknown-decision/never.mkv", "never");

  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file], { apply: true, decisionId: 987654 }),
  });

  assert.equal(status, 400, JSON.stringify(data));
  assert.match(data.error.message, /decision/);
  assert.deepEqual(fs.readdirSync(bed.library), []);
  assert.equal(fs.readFileSync(file.sourcePath, "utf8"), "never");
});

test("a placement with no library row is a 409 with the missing path", async () => {
  const bed = makeBed();
  const file = put(bed, "ghost/ghost.mkv", "ghost");
  const decisionId = approvedDecision("import-ghost-row");
  // A recorder that reports success while writing nothing is the exact bug
  // Sonarr#9385 shipped; the route must not answer 200 for it.
  currentDeps = { record: () => [] };

  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file], { apply: true, decisionId }),
  });

  assert.equal(status, 409);
  assert.equal(data.error.code, "library-row-missing");
  assert.match(data.error.message, /ghost\.mkv/);
  assert.equal(data.placed.length, 1);
  assert.equal(data.recording.status, "failed");
  assert.equal(data.importState, "failed");
  assert.equal(core.listLibraryEntries({ text: "import-ghost-row" }).entries.length, 0);

  const rows = (await new core.SqlImportStore().listImports()).filter(
    (row) => row.decisionId === decisionId,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, "failed");
  assert.equal(rows[0]?.reasonCode, "library-row-missing");
  const [failed] = rows;
  assert.ok(failed !== undefined, "the import recorded one row");
  // The placement stays evidence: the file row says what landed.
  assert.deepEqual(
    (await new core.SqlImportStore().getFiles(failed.id)).map((row) => row.state),
    ["placed"],
  );
});

test("a destination that already exists is a terminal refusal with its code", async () => {
  const bed = makeBed();
  const file = put(bed, "Movie/clash.mkv", "new bytes");
  const target = path.join(bed.library, "Movie", "clash.mkv");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "old bytes");
  const decisionId = approvedDecision("import-target-exists");

  // A second file that is not there: one apply, two reasons, both named.
  const missing = { relativeName: "Movie/missing.mkv", sizeBytes: 0 };
  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file, missing], { apply: true, decisionId }),
  });

  assert.equal(status, 409);
  assert.equal(data.error.code, "target-exists");
  assert.match(data.error.message, /target-exists \(.*clash\.mkv\)/);
  assert.match(data.error.message, /not-a-regular-file \(.*missing\.mkv\)/);
  assert.equal(data.placed.length, 0);
  assert.equal(data.importState, "refused");

  // A refusal applies nothing: both files are exactly as they were.
  assert.equal(fs.readFileSync(file.sourcePath, "utf8"), "new bytes");
  assert.equal(fs.readFileSync(target, "utf8"), "old bytes");
  assert.equal(core.listLibraryEntries({ text: "import-target-exists" }).entries.length, 0);

  const rows = (await new core.SqlImportStore().listImports()).filter(
    (row) => row.decisionId === decisionId,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, "refused");
  assert.equal(rows[0]?.reasonCode, "target-exists");
  assert.equal(rows[0]?.source, "manual");
  assert.equal(rows[0]?.grabId, null);
});

test("a manual apply writes the row shape the automatic path writes", async () => {
  const decisionId = approvedDecision("import-row-parity");

  const manualBed = makeBed();
  const manualFile = put(manualBed, "Movie/parity.mkv", "parity");
  const manual = await call("/api/import", {
    ...requestBody(manualBed, [manualFile], { apply: true, decisionId }),
  });
  assert.equal(manual.status, 200);
  assert.equal(manual.data.importState, "committed");

  // The automatic path is the same `runImport` the poll calls, with a grab.
  const autoBed = makeBed();
  const autoFile = put(autoBed, "Movie/parity.mkv", "parity");
  const grabId = `grab-parity-${String(Date.now())}`;
  await new core.SqlGrabStore().saveGrab({
    id: grabId,
    releaseId: "release-parity",
    intentId: "intent-parity",
    clientId: "qbittorrent",
    clientItemId: "item-parity",
    state: "finished",
    attempts: 1,
    lastSeenAt: 1_000,
    createdAt: 1_000,
    endReason: null,
    decisionId,
  });
  const service = await import("../src/import-service.js");
  const automatic = await service.runImport({
    request: {
      downloadRoot: autoBed.download,
      libraryRoot: autoBed.library,
      files: [autoFile],
      targetPath: (name) => name,
      mode: "apply",
    },
    grabId,
    source: "grab",
    decisionId,
  });
  assert.equal(automatic.importState, "committed");
  assert.equal(automatic.failure, null);

  const imports = await new core.SqlImportStore().listImports();
  const manualRow = imports.find((row) => row.id === manual.data.importId);
  const autoRow = imports.find((row) => row.id === automatic.importId);
  assert.ok(manualRow !== undefined && autoRow !== undefined);

  // Same shape: same keys, same kinds of values. The facts that differ are the
  // ones the schema names — id, the grab, the source and the times.
  assert.deepEqual(Object.keys(manualRow).sort(), Object.keys(autoRow).sort());
  for (const key of Object.keys(manualRow) as (keyof typeof manualRow)[]) {
    assert.equal(
      Array.isArray(manualRow[key]) === Array.isArray(autoRow[key]),
      true,
      `${key} must be the same kind of value in both rows`,
    );
  }
  assert.equal(manualRow.source, "manual");
  assert.equal(manualRow.grabId, null);
  assert.equal(manualRow.decisionId, decisionId);
  assert.equal(autoRow.source, "grab");
  assert.equal(autoRow.grabId, grabId);
  assert.equal(autoRow.decisionId, decisionId);
  assert.equal(manualRow.state, autoRow.state);
  assert.equal(manualRow.reason, autoRow.reason);
  assert.equal(manualRow.reasonCode, autoRow.reasonCode);
  assert.deepEqual(manualRow.plan.steps.map((step) => step.kind), ["link"]);
  assert.deepEqual(autoRow.plan.steps.map((step) => step.kind), ["link"]);
  assert.deepEqual(
    manualRow.result?.placed.map((placed) => placed.how),
    autoRow.result?.placed.map((placed) => placed.how),
  );
  assert.deepEqual(
    (await new core.SqlImportStore().getFiles(manualRow.id)).map((row) => row.state),
    ["placed"],
  );
  assert.deepEqual(
    (await new core.SqlImportStore().getFiles(autoRow.id)).map((row) => row.state),
    ["placed"],
  );

  // Both library rows name the decision, for their own bed's path.
  assert.equal(core.listLibraryEntries({ text: "import-row-parity" }).entries.length, 2);
});

test("configured roots are the roots, and the request may not choose another", async () => {
  const bed = makeBed();
  const file = put(bed, "Movie/configured.mkv", "configured");
  currentDeps = { roots: { downloadRoot: bed.download, libraryRoot: bed.library } };

  const fromConfig = await call("/api/import/plan", { files: [file] });
  assert.equal(fromConfig.status, 200);
  assert.equal(fromConfig.data.plan.steps.length, 1);

  const disagreement = await call("/api/import/plan", {
    files: [file],
    libraryRoot: "/somewhere/else",
  });
  assert.equal(disagreement.status, 400);
  assert.match(disagreement.data.error.message, /configured/);
});

test("only POST reaches the import routes", async () => {
  const reply = await call("/api/import", undefined, "GET");
  assert.equal(reply.status, 405);
  assert.equal(reply.allow, "POST");
});

// --------------------------------------------------------------- upgrades

test("an occupied target still refuses target-exists while upgrades are off", async () => {
  const bed = makeBed();
  seedExisting(bed, "Movie/off.mkv", "old bytes", 1);
  const better = rankedDecision("upgrade-off-new", 3);
  const file = {
    ...put(bed, "Movie/off.mkv", "new bytes"),
    // A body may not name the intent the planner reads; the server derives it
    // from the stored decision and the library row, and the operator's switch.
    replaces: { existing: { qualityRank: 0 }, candidate: { candidateId: "body" } },
  };

  const { status, data } = await call("/api/import/plan", {
    ...requestBody(bed, [file], {
      decisionId: better,
      // The body cannot turn the profile's switch on.
      upgrade: { upgradesAllowed: true, weights: { chart: 1 } },
    }),
  });

  assert.equal(status, 200);
  assert.equal(data.plan.steps.length, 0);
  assert.equal(data.refused.length, 1);
  assert.equal(data.refused[0].code, "target-exists");
  assert.match(data.refused[0].message, /import never overwrites/);
  assert.equal(fs.readFileSync(targetUnder(bed, "Movie/off.mkv"), "utf8"), "old bytes");
  assert.equal(fs.existsSync(path.join(fs.realpathSync(bed.library), ".held")), false);
});

test("a strictly better decision plans a hold and a finalize instead of refusing", async () => {
  allowUpgrades(true);
  const bed = makeBed();
  seedExisting(bed, "Movie/on.mkv", "old bytes", 1);
  const better = rankedDecision("upgrade-on-new", 3);
  const file = put(bed, "Movie/on.mkv", "new bytes, longer");

  const { status, data } = await call("/api/import/plan", {
    ...requestBody(bed, [file], {
      decisionId: better,
      // Ignored: a body may not switch the profile off either.
      upgrade: { upgradesAllowed: false, weights: { chart: 0 } },
    }),
  });

  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.refused.length, 0, JSON.stringify(data.refused));

  const target = targetUnder(bed, "Movie/on.mkv");
  assert.deepEqual(
    data.plan.steps.map((step: { kind: string }) => step.kind),
    ["link", "hold", "finalize"],
    "the new bytes are staged, the old copy is held, then the name is taken",
  );
  assert.equal(data.plan.summary.hold, 1);
  assert.equal(data.plan.summary.finalize, 1);

  const hold = data.plan.steps.find((step: { kind: string }) => step.kind === "hold");
  assert.ok(hold, "the plan carries the hold step");
  assert.ok(
    hold.to.startsWith(path.join(fs.realpathSync(bed.library), ".held")),
    `the hold names a path under .held (got ${String(hold.to)})`,
  );
  assert.match(hold.because, /upgrading \(quality\)/, "the step carries the decideUpgrade verdict");
  const finalize = data.plan.steps.find((step: { kind: string }) => step.kind === "finalize");
  assert.equal(finalize.to, target);
  assert.match(finalize.because, /previous copy stays at/);

  // A plan is a description: nothing moved and no hold folder was created.
  assert.equal(fs.readFileSync(target, "utf8"), "old bytes");
  assert.equal(fs.readFileSync(file.sourcePath, "utf8"), "new bytes, longer");
  assert.equal(fs.existsSync(path.join(fs.realpathSync(bed.library), ".held")), false);
});

test("an equal-quality decision is refused with the decision's reason", async () => {
  allowUpgrades(true);
  const bed = makeBed();
  seedExisting(bed, "Movie/equal.mkv", "old bytes", 2);
  const same = rankedDecision("upgrade-equal-new", 2, { chart: 0.5 });
  const file = put(bed, "Movie/equal.mkv", "different bytes");

  const { status, data } = await call("/api/import/plan", {
    ...requestBody(bed, [file], { decisionId: same }),
  });

  assert.equal(status, 200);
  assert.equal(data.plan.steps.length, 0);
  assert.equal(data.refused.length, 1);
  assert.equal(data.refused[0].code, "target-exists");
  assert.match(
    data.refused[0].message,
    /kept: .*already_imported/,
    "the refusal carries decideUpgrade's gate",
  );
  assert.match(data.refused[0].message, /already scores/, "and its sentence");
});

test("an applied upgrade records only the final target, never the hold or the staged name", async () => {
  allowUpgrades(true);
  const bed = makeBed();
  const oldBytes = "old bytes";
  seedExisting(bed, "Movie/applied.mkv", oldBytes, 1);
  const better = rankedDecision("upgrade-applied-new", 3);
  const file = put(bed, "Movie/applied.mkv", "new bytes, longer");

  const { status, data } = await call("/api/import", {
    ...requestBody(bed, [file], { apply: true, decisionId: better }),
  });

  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.applied, true);
  assert.equal(data.importState, "committed");
  assert.equal(data.refused.length, 0);
  assert.equal(data.placed.length, 1, "one placement, at the library name");
  const target = targetUnder(bed, "Movie/applied.mkv");
  assert.equal(data.placed[0].path, target);
  assert.ok(
    ["link", "copy"].includes(data.placed[0].how),
    `the recorded mechanism is the staging one, not the final rename (got ${String(data.placed[0].how)})`,
  );
  assert.equal(data.placed[0].bytes, Buffer.byteLength("new bytes, longer"));
  assert.equal(data.plan.summary.hold, 1);
  assert.equal(data.plan.summary.finalize, 1);

  // The new bytes are at the library name and the old ones are under .held/.
  assert.equal(fs.readFileSync(target, "utf8"), "new bytes, longer");
  const [held, ...otherHolds] = await core.heldCopies(bed.library);
  assert.ok(held);
  assert.deepEqual(otherHolds, []);
  assert.equal(fs.readFileSync(held.path, "utf8"), oldBytes);

  // The import record names the target once; no row names a step's path.
  const files = await new core.SqlImportStore().getFiles(String(data.importId));
  assert.equal(files.length, 1);
  assert.equal(files[0]?.targetPath, target);
  assert.equal(files[0]?.sourcePath, file.sourcePath);
  assert.equal(files[0]?.state, "placed");
  assert.ok(
    files.every(
      (row) => !row.targetPath.includes(`${path.sep}.held${path.sep}`) &&
        !row.targetPath.endsWith(".partial"),
    ),
    "a hold or a temp name is never an import file target",
  );

  // A library row is evidence of the placement at the target; the held copy
  // has none, so no compat projection can name it.
  const entries = core.listLibraryEntries({ text: "Movie/applied.mkv" }).entries;
  const atTarget = entries.filter((entry) => entry.path === target);
  assert.equal(
    atTarget.filter((entry) => entry.decisionId === better).length,
    1,
    "the applied import wrote one row at the target",
  );
  assert.equal(core.getLibraryEntryByPath(target)?.decisionId, better, "the newest row is the upgrade");
  assert.equal(
    entries.filter((entry) => entry.path.includes(`${path.sep}.held${path.sep}`)).length,
    0,
    "no library row names a held copy",
  );
});

test("a failed upgrade stage is a recorded refusal and leaves the old library file in place", async () => {
  const bed = makeBed();
  const name = "Movie/failed-stage.mkv";
  const original = "the library copy";
  const originalDecision = seedExisting(bed, name, original);
  allowUpgrades(true);
  const replacement = put(bed, "Movie/failed-stage-v2.mkv", "the better copy");
  const newDecision = rankedDecision("failed-stage", 4);
  currentDeps = {
    place: {
      async link() {
        throw Object.assign(new Error("staging unavailable"), { code: "EIO" });
      },
    },
  };

  const { status, data } = await call("/api/import", requestBody(bed, [
    { ...replacement, target: name },
  ], { apply: true, decisionId: newDecision }));

  assert.equal(status, 409, JSON.stringify(data));
  assert.equal(data.importState, "refused");
  assert.deepEqual(data.placed, []);
  const recorded = await new core.SqlImportStore().getImport(String(data.importId));
  assert.equal(recorded?.reasonCode, "protected");
  const target = targetUnder(bed, name);
  assert.equal(core.getLibraryEntryByPath(target)?.decisionId, originalDecision);
  assert.equal(fs.readFileSync(target, "utf8"), original);
  assert.equal(fs.readFileSync(replacement.sourcePath, "utf8"), "the better copy");
});

test("the polled entry point builds the same upgrade through runImport", async () => {
  allowUpgrades(true);
  const bed = makeBed();
  seedExisting(bed, "Movie/polled.mkv", "old bytes", 1);
  const better = rankedDecision("upgrade-polled-new", 3);
  const file = put(bed, "Movie/polled.mkv", "new bytes, longer");

  const grabId = `grab-upgrade-${String(Date.now())}`;
  await new core.SqlGrabStore().saveGrab({
    id: grabId,
    releaseId: "release-upgrade-polled",
    intentId: "intent-upgrade-polled",
    clientId: "qbittorrent",
    clientItemId: "item-upgrade-polled",
    state: "finished",
    attempts: 1,
    lastSeenAt: 1_000,
    createdAt: 1_000,
    endReason: null,
    decisionId: better,
  });

  const service = await import("../src/import-service.js");
  const outcome = await service.runImport({
    request: {
      downloadRoot: bed.download,
      libraryRoot: bed.library,
      files: [file],
      targetPath: (name) => name,
      mode: "apply",
    },
    grabId,
    source: "grab",
    decisionId: better,
  });

  assert.equal(outcome.failure, null, JSON.stringify(outcome.failure));
  assert.equal(outcome.importState, "committed");
  assert.deepEqual(
    outcome.planned.steps.map((step) => step.kind),
    ["link", "hold", "finalize"],
    "the automatic path builds the same intent the manual route does",
  );
  assert.equal(
    fs.readFileSync(targetUnder(bed, "Movie/polled.mkv"), "utf8"),
    "new bytes, longer",
  );
});

test("a request may not list more files than one apply could ever place", async () => {
  const bed = makeBed();
  const cap = core.CONFIG.import.bulkTargetLimit.default;
  const files = Array.from({ length: cap + 1 }, (_, index) => ({
    relativeName: `Movie/${String(index)}.mkv`,
  }));
  const roots = { downloadRoot: bed.download, libraryRoot: bed.library };

  // The 1 MiB body cap alone allows tens of thousands of entries, and the bulk
  // guard runs after the plan exists; the route refuses the size up front.
  const plan = await call("/api/import/plan", { ...roots, files });
  assert.equal(plan.status, 400);
  assert.match(plan.data.error.message, new RegExp(`at most ${String(cap)} may be planned`));

  const apply = await call("/api/import", { ...roots, files, apply: true });
  assert.equal(apply.status, 400, "the mutating route shares the bound");

  // The bound itself is accepted: one entry above it is refused, not one at it.
  const atTheBound = await call("/api/import/plan", { ...roots, files: files.slice(0, cap) });
  assert.equal(atTheBound.status, 200);
  assert.equal(atTheBound.data.plan.refusals.length, cap, "every absent source is refused by name");
});
