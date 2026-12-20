/**
 * The import poll: a finished grab with a linked decision becomes a placed,
 * recorded, committed import.
 *
 * This is the scheduler half of the pipeline the roadmap names. The handler is
 * driven directly, one tick at a time, with the real `SqlImportStore` on the
 * test database, a real temporary download tree and a real library tree (a
 * hardlink is only a hardlink on a real inode), and the memory grab store the
 * manager uses in the other job tests. The client is the core's memory
 * implementation, so nothing here touches a network or waits on real time.
 *
 * `imports.grab_id` is a foreign key, so each grab also gets a SQL row even
 * though the handler reads the memory store; that mirrors production, where
 * the two are the same `SqlGrabStore`.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-import-after-grab-"));
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_STATE_DIR;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

import { defaultWantedStore } from "../src/wanted.js";

type Core = typeof import("@freebootarr/core");
type JobsModule = typeof import("../src/jobs.js");
type ImportPollSummary = import("../src/jobs.js").ImportPollSummary;

let core: Core;
let jobs: JobsModule;
let service: import("@freebootarr/core").ProviderService;
let sqlGrabs: import("@freebootarr/core").SqlGrabStore;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  jobs = await import("../src/jobs.js");
  service = new core.ProviderService({ logger: core.NOOP_LOGGER });
  sqlGrabs = new core.SqlGrabStore();
});

after(() => {
  core?.closeDb();
  for (const root of beds) fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Bed {
  readonly root: string;
  readonly download: string;
  readonly library: string;
}

const beds: string[] = [];

function makeBed(): Bed {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-import-after-grab-bed-"));
  beds.push(root);
  const download = path.join(root, "downloads");
  const library = path.join(root, "library");
  fs.mkdirSync(download, { recursive: true });
  fs.mkdirSync(library, { recursive: true });
  return { root, download, library };
}

const IMPORT_SETTING_KEYS = [
  "import.download_root",
  "import.library_root",
  "import.mode",
  "import.allow_move",
  "import.allow_symlink_source",
  "downloads.delete_files_after_import",
  "downloads.seed_goal_ratio",
  "import.match_outside_downloads",
] as const;

/** Reset the import and cleanup groups, then apply the values this tick should read. */
function configure(values: Partial<Record<(typeof IMPORT_SETTING_KEYS)[number], unknown>>): void {
  for (const key of IMPORT_SETTING_KEYS) core.resetSetting(key, "test");
  const updates = Object.entries(values).map(([key, value]) => ({ key, value }));
  if (updates.length === 0) return;
  const result = core.writeSettings(updates, "test");
  assert.equal(result.ok, true, result.ok ? undefined : JSON.stringify(result.errors));
}

interface Rig {
  readonly store: import("@freebootarr/core").MemoryGrabStore;
  readonly client: import("@freebootarr/core").MemoryClient;
  readonly events: { type: string; payload: Record<string, unknown> }[];
  tick(now?: number): Promise<ImportPollSummary>;
}

function rig(
  client: import("@freebootarr/core").MemoryClient = new core.MemoryClient({ id: "import-client" }),
): Rig {
  const store = new core.MemoryGrabStore();
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const handler = jobs.createImportPollHandler({ store, service, clients: [client] });

  return {
    store,
    client,
    events,
    async tick(now = Date.now()): Promise<ImportPollSummary> {
      const context: import("@freebootarr/core").JobContext = {
        now,
        signal: new AbortController().signal,
        log: core.NOOP_LOGGER,
        emit: (type, payload) => {
          events.push({ type, payload: payload ?? {} });
        },
      };
      return (await handler(context)) as ImportPollSummary;
    },
  };
}

function approvedDecision(subjectId: string): number {
  return core.recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId,
    subjectName: `Subject ${subjectId}`,
    action: "grab",
    outcome: "approved",
  }).id;
}

function approvedDecisionFor(
  mediaType: "movie" | "tv" | "music",
  subjectId: string,
  subjectName: string,
): number {
  return core.recordDecision({
    mediaType,
    subjectKind: mediaType === "tv" ? "series" : mediaType,
    subjectId,
    subjectName,
    action: "grab",
    outcome: "approved",
  }).id;
}

function put(bed: Bed, name: string, content: string): { name: string; sizeBytes: number } {
  const full = path.join(bed.download, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return { name, sizeBytes: Buffer.byteLength(content) };
}

function finishedItem(
  rigged: Rig,
  file: { name: string; sizeBytes: number },
  id: string,
): import("@freebootarr/core").ClientItem {
  return rigged.client.seed({
    id,
    name: path.basename(file.name),
    state: "finished",
    progress: 1,
    savePath: null,
    files: [{ name: file.name, sizeBytes: file.sizeBytes, progress: 1 }],
  });
}

let sequence = 0;

async function finishedGrab(
  rigged: Rig,
  decisionId: number,
  itemId: string,
): Promise<import("@freebootarr/core").GrabRecord> {
  sequence += 1;
  const at = Date.now();
  const grab: import("@freebootarr/core").GrabRecord = {
    id: `grab-${sequence}`,
    releaseId: `release-${sequence}`,
    intentId: `intent-${sequence}`,
    clientId: rigged.client.id,
    clientItemId: itemId,
    state: "finished",
    attempts: 1,
    lastSeenAt: at,
    createdAt: at,
    endReason: null,
    decisionId,
  };
  await rigged.store.saveGrab(grab);
  await sqlGrabs.saveGrab(grab);
  return grab;
}

function importRows(grabId: string): Promise<readonly import("@freebootarr/core").ImportRecord[]> {
  return new core.SqlImportStore()
    .listImports()
    .then((rows) => rows.filter((row) => row.grabId === grabId));
}

test("a finished grab is planned, placed, recorded and committed", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const subject = "import-after-grab-apply";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/movie.mkv", "movie bytes");
  const item = finishedItem(rigged, file, "item-apply");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const summary = await rigged.tick();

  assert.equal(summary.wired, true);
  assert.equal(summary.candidates, 1);
  assert.equal(summary.imported, 1);
  assert.equal(summary.refused, 0);
  assert.equal(summary.skipped, 0);

  const target = path.join(fs.realpathSync(bed.library), "Movie", "movie.mkv");
  assert.equal(fs.readFileSync(target, "utf8"), "movie bytes");

  const library = core.listLibraryEntries({ text: subject });
  assert.equal(library.entries.length, 1);
  assert.equal(library.entries[0]?.decisionId, decisionId);
  assert.equal(library.entries[0]?.path, target);

  const rows = await importRows(grab.id);
  assert.equal(rows.length, 1);
  const record = rows[0];
  assert.ok(record !== undefined);
  assert.equal(record.state, "committed");

  const files = await new core.SqlImportStore().getFiles(record.id);
  assert.deepEqual(
    files.map((row) => ({ target: row.targetPath, state: row.state })),
    [{ target, state: "placed" }],
  );

  // A committed import ends the grab with `cleaned`, and no file was taken
  // because delete-after-import is off by default.
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "cleaned");
  assert.equal(fs.readFileSync(path.join(bed.download, "Movie", "movie.mkv"), "utf8"), "movie bytes");
});

test("a second tick skips the grab: one import row, one library entry", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const subject = "import-after-grab-idempotent";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/once.mkv", "once");
  const item = finishedItem(rigged, file, "item-once");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const first = await rigged.tick();
  assert.equal(first.imported, 1);

  const second = await rigged.tick();
  assert.equal(second.candidates, 0, "the cleaned grab has left the active queue");
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 0);

  assert.equal(core.listLibraryEntries({ text: subject }).entries.length, 1);
  assert.equal((await importRows(grab.id)).length, 1);
});

test("a committed import left by an interrupted tick is cleaned on the next tick", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const subject = "import-after-grab-cleanup-resume";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/cleanup-resume.mkv", "cleanup resume bytes");
  const item = finishedItem(rigged, file, "item-cleanup-resume");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const first = await rigged.tick();
  assert.equal(first.imported, 1);

  const cleaned = await rigged.store.getGrab(grab.id);
  assert.ok(cleaned !== null);
  assert.equal(cleaned.state, "cleaned");

  // A tick stopped between the commit and the cleanup leaves the grab
  // `finished`; the import row is committed, so nothing is placed again.
  await rigged.store.saveGrab({ ...cleaned, state: "finished", endReason: null });

  const second = await rigged.tick();
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 1);
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "cleaned");
  assert.equal(
    fs.readFileSync(path.join(bed.download, "Movie/cleanup-resume.mkv"), "utf8"),
    "cleanup resume bytes",
  );
});

test("automatic import applies the per-media naming template and moves sidecars with it", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const decisionId = approvedDecisionFor("movie", "tmdb:603", "The Matrix (1999)");
  const release = "Movie/The.Matrix.1999.1080p.BluRay";
  const video = put(bed, `${release}/The.Matrix.1999.1080p.BluRay.mkv`, "matrix bytes");
  const nfo = put(bed, `${release}/The.Matrix.1999.1080p.BluRay.nfo`, "<movie/>");
  const shot = put(bed, `${release}/Screens/mpv-shot0001.jpg`, "shot bytes");
  const item = rigged.client.seed({
    id: "item-named",
    name: "The.Matrix.1999.1080p.BluRay",
    state: "finished",
    progress: 1,
    savePath: null,
    files: [
      { name: video.name, sizeBytes: video.sizeBytes, progress: 1 },
      { name: nfo.name, sizeBytes: nfo.sizeBytes, progress: 1 },
      { name: shot.name, sizeBytes: shot.sizeBytes, progress: 1 },
    ],
  });
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const summary = await rigged.tick();
  assert.equal(summary.imported, 1, JSON.stringify(summary));

  const root = fs.realpathSync(bed.library);
  const target = path.join(root, "The Matrix (1999)", "The Matrix (1999) - Blu-ray 1080p.mkv");
  const sidecar = path.join(root, "The Matrix (1999)", "The Matrix (1999) - Blu-ray 1080p.nfo");
  const screenshot = path.join(root, "The Matrix (1999)", "Screens", "mpv-shot0001.jpg");
  assert.equal(fs.readFileSync(target, "utf8"), "matrix bytes");
  assert.equal(fs.readFileSync(sidecar, "utf8"), "<movie/>");
  assert.equal(fs.readFileSync(screenshot, "utf8"), "shot bytes");
  assert.equal(fs.existsSync(path.join(root, "The.Matrix.1999.1080p.BluRay")), false);
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "cleaned");
});

test("a tv season pack is placed under the series and season folders with episode names", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });
  const decisionId = core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tmdb:1399:s01",
    subjectName: "The Show S01",
    action: "grab",
    outcome: "approved",
    release: {
      indexerId: "fixture",
      guid: "tv-pack-release",
      sizeBytes: 4_000_000_000,
    },
  }).id;
  // Discover writes the series metadata cache when a show is wanted; the
  // naming folder takes its year from there.
  core.writeSubjectMetadata({
    catalogKey: "tv:series:tmdb:1399",
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:1399",
    name: "The Show",
    sortName: "The Show",
    year: 2024,
    overview: null,
    provider: "tmdb",
    providerId: "1399",
    poster: null,
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: {},
    state: "online",
    fetchedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  const release = "The.Show.2024.S01.1080p.WEB-DL";
  const first = put(bed, `${release}/The.Show.2024.S01E01.1080p.WEB-DL.mkv`, "episode one");
  const subtitle = put(bed, `${release}/The.Show.2024.S01E01.1080p.WEB-DL.srt`, "subtitle one");
  const second = put(bed, `${release}/The.Show.2024.S01E02.1080p.WEB-DL.mkv`, "episode two");
  const item = rigged.client.seed({
    id: "item-tv-pack",
    name: release,
    state: "finished",
    progress: 1,
    savePath: null,
    files: [
      { name: first.name, sizeBytes: first.sizeBytes, progress: 1 },
      { name: subtitle.name, sizeBytes: subtitle.sizeBytes, progress: 1 },
      { name: second.name, sizeBytes: second.sizeBytes, progress: 1 },
    ],
  });
  await finishedGrab(rigged, decisionId, item.id);

  const summary = await rigged.tick();
  assert.equal(summary.imported, 1, JSON.stringify(summary));

  const root = fs.realpathSync(bed.library);
  const firstTarget = path.join(root, "The Show (2024)", "Season 01", "The Show - S01E01 - WEB 1080p.mkv");
  const subtitleTarget = path.join(root, "The Show (2024)", "Season 01", "The Show - S01E01 - WEB 1080p.srt");
  const secondTarget = path.join(root, "The Show (2024)", "Season 01", "The Show - S01E02 - WEB 1080p.mkv");
  assert.equal(fs.readFileSync(firstTarget, "utf8"), "episode one");
  assert.equal(fs.readFileSync(subtitleTarget, "utf8"), "subtitle one");
  assert.equal(fs.readFileSync(secondTarget, "utf8"), "episode two");
  assert.equal(fs.existsSync(path.join(root, "The Show S01")), false);

  const entries = core.listLibraryEntries({ text: "tmdb:1399:s01" }).entries;
  assert.equal(entries.length, 3);
  assert.ok(entries.every((entry) => entry.mediaType === "tv" && entry.decisionId === decisionId));
  assert.ok(entries.some((entry) => entry.path === firstTarget));
  assert.ok(entries.some((entry) => entry.path === secondTarget));
});

test("a committed import deletes the client's files when the switch is on and the ratio goal is met", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
    "downloads.delete_files_after_import": true,
    "downloads.seed_goal_ratio": 1,
  });

  const subject = "import-cleanup-delete";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/delete.mkv", "bytes");
  const item = rigged.client.seed({
    ...finishedItem(rigged, file, "item-delete"),
    ratio: 1.5,
  });
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const summary = await rigged.tick();
  assert.equal(summary.imported, 1);
  assert.equal(await rigged.client.get(item.id), null);
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "cleaned");
  assert.ok(rigged.events.some((event) => event.type === "import.files_deleted"));
});

test("delete-after-import waits for the seed ratio before removing a finished torrent", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
    "downloads.delete_files_after_import": true,
    "downloads.seed_goal_ratio": 1,
  });

  const subject = "import-cleanup-wait";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/seeding.mkv", "bytes");
  const item = rigged.client.seed({
    ...finishedItem(rigged, file, "item-seeding"),
    ratio: 0.1,
  });
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const first = await rigged.tick();
  assert.equal(first.imported, 1);
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "finished");
  assert.ok(rigged.events.some((event) => event.type === "import.cleanup_waiting"));
  assert.ok((await rigged.client.get(item.id)) !== null);

  const second = await rigged.tick();
  assert.equal(second.skipped, 1);
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "finished");

  rigged.client.seed({ ...item, ratio: 1.5 });
  await rigged.tick();
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "cleaned");
  assert.equal(await rigged.client.get(item.id), null);
  assert.ok(rigged.events.some((event) => event.type === "import.files_deleted"));
});

test("a client that cannot delete records the refusal and still ends the grab", async () => {
  class NoDeleteClient extends core.MemoryClient {
    override async remove(
      id: string,
      options: import("@freebootarr/core").RemoveOptions = {},
    ): Promise<void> {
      if (options.deleteFiles === true) {
        throw new core.ClientError("unsupported", "this client cannot delete files");
      }
      return super.remove(id, options);
    }
  }

  const bed = makeBed();
  const rigged = rig(new NoDeleteClient({ id: "import-client" }));
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
    "downloads.delete_files_after_import": true,
    "downloads.seed_goal_ratio": 0,
  });

  const subject = "import-cleanup-refused";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/refuse.mkv", "bytes");
  const item = rigged.client.seed({
    ...finishedItem(rigged, file, "item-refuse"),
    ratio: 2,
  });
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const summary = await rigged.tick();
  assert.equal(summary.imported, 1);
  assert.equal((await rigged.store.getGrab(grab.id))?.state, "cleaned");
  const refused = rigged.events.find((event) => event.type === "import.cleanup_refused");
  assert.ok(refused);
  assert.equal(refused.payload.kind, "unsupported");
  assert.ok(summary.warnings?.some((warning) => warning.includes("could not delete files")));
});

test("a dry-run tick reports the plan and writes nothing", async () => {
  const bed = makeBed();
  const rigged = rig();
  // No `import.mode` override: the default is dry-run.
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
  });

  const subject = "import-after-grab-dry-run";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/planned.mkv", "planned");
  const item = finishedItem(rigged, file, "item-planned");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const before = (await new core.SqlImportStore().listImports()).length;
  const summary = await rigged.tick();

  assert.equal(summary.wired, true);
  assert.equal(summary.imported, 0);
  assert.equal(summary.refused, 0);
  assert.deepEqual(summary.plans, [{ grabId: grab.id, steps: 1, refusals: 0 }]);

  assert.equal((await new core.SqlImportStore().listImports()).length, before);
  assert.equal(core.listLibraryEntries({ text: subject }).entries.length, 0);
  assert.deepEqual(fs.readdirSync(bed.library), []);
  assert.equal(fs.readFileSync(path.join(bed.download, "Movie", "planned.mkv"), "utf8"), "planned");
});

test("unset roots are an honest no-op, not a failure", async () => {
  const rigged = rig();
  configure({});

  const before = (await new core.SqlImportStore().listImports()).length;
  const summary = await rigged.tick();

  assert.deepEqual(summary, {
    wired: false,
    reason: "import roots are not configured",
    imported: 0,
    refused: 0,
  });
  assert.equal((await new core.SqlImportStore().listImports()).length, before);
});

test("finished downloads outside the approved grabs are matched to wanted items and logged once", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "dry-run",
    "import.match_outside_downloads": true,
  });
  const added = defaultWantedStore().add(
    {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:999001",
      subjectName: "Outside Film (2026)",
      origin: "manual",
    },
    "test",
  );
  assert.equal(added.created, true);
  const wantedId = added.item.id;

  rigged.client.seed({
    id: "1".repeat(40),
    name: "Outside.Film.2026.1080p.WEB-DL",
    state: "finished",
  });
  rigged.client.seed({
    id: "2".repeat(40),
    name: "Outside.Film.2025.1080p.WEB-DL",
    state: "finished",
  });
  rigged.client.seed({
    id: "3".repeat(40),
    name: "Another.Movie.2026.1080p.WEB-DL",
    state: "finished",
  });

  const first = await rigged.tick();
  assert.equal(first.outsideMatches, 1);
  const logged = rigged.events.filter((event) => event.type === "import.outside_match");
  assert.equal(logged.length, 1);
  assert.equal(logged[0]?.payload.wantedId, wantedId);
  assert.equal(logged[0]?.payload.itemName, "Outside.Film.2026.1080p.WEB-DL");
  assert.equal(logged[0]?.payload.matchedBy, "name");
  assert.equal(typeof logged[0]?.payload.decisionId, "number");
  assert.equal(typeof logged[0]?.payload.grabId, "string");
  assert.equal(core.listOutsideMatches({ wantedIds: [wantedId] }).length, 1);
  assert.equal(defaultWantedStore().get(wantedId)?.state, "grabbed", "the match is adopted");

  rigged.events.length = 0;
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "dry-run",
    "import.match_outside_downloads": false,
  });
  const off = await rigged.tick();
  assert.equal(off.outsideMatches, undefined, "the toggle stops the scan");
  assert.equal(rigged.events.some((event) => event.type === "import.outside_match"), false);

  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "dry-run",
    "import.match_outside_downloads": true,
  });
  const second = await rigged.tick();
  assert.equal(second.outsideMatches, 0, "an approved grab is no longer an outside match");
  assert.equal(
    rigged.events.some((event) => event.type === "import.outside_match"),
    false,
    "a still-present match is logged only once",
  );
  assert.equal(core.listOutsideMatches({ wantedIds: [wantedId] }).length, 0);

  defaultWantedStore().remove(wantedId, "test");
});

test("an outside match is approved and imported in the same tick, ending in the library", async () => {
  const bed = makeBed();
  const client = new core.MemoryClient({ id: "outside-chain-client" });
  const store = new core.SqlGrabStore();
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const handler = jobs.createImportPollHandler({ store, service, clients: [client] });
  const tick = async (now = Date.now()): Promise<ImportPollSummary> => {
    const context: import("@freebootarr/core").JobContext = {
      now,
      signal: new AbortController().signal,
      log: core.NOOP_LOGGER,
      emit: (type, payload) => {
        events.push({ type, payload: payload ?? {} });
      },
    };
    return (await handler(context)) as ImportPollSummary;
  };
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
    "import.match_outside_downloads": true,
  });
  const added = defaultWantedStore().add(
    {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:999003",
      subjectName: "Outside Film (2026)",
      origin: "manual",
    },
    "test",
  );
  assert.equal(added.created, true);
  const wantedId = added.item.id;

  const file = put(bed, "Outside Film (2026)/Outside.Film.2026.1080p.WEB-DL.mkv", "outside bytes");
  client.seed({
    id: "f".repeat(40),
    name: "Outside.Film.2026.1080p.WEB-DL.mkv",
    state: "finished",
    progress: 1,
    savePath: null,
    files: [{
      name: "Outside Film (2026)/Outside.Film.2026.1080p.WEB-DL.mkv",
      sizeBytes: file.sizeBytes,
      progress: 1,
    }],
  });

  const summary = await tick();
  assert.equal(summary.imported, 1, JSON.stringify(summary));
  assert.equal(summary.errors, undefined);
  assert.equal(events.filter((event) => event.type === "import.outside_match").length, 1);

  const wanted = defaultWantedStore().get(wantedId);
  assert.equal(wanted?.state, "imported", "the wanted item follows the chain to imported");

  const grabs = (await store.listGrabs()).filter(
    (grab) => grab.clientItemId === "f".repeat(40),
  );
  assert.equal(grabs.length, 1);
  assert.equal(grabs[0]?.state, "cleaned");
  assert.equal(typeof grabs[0]?.decisionId, "number");

  const library = core.listLibraryEntries({ text: "Outside Film" });
  assert.equal(library.entries.length, 1);
  const target = library.entries[0]?.path ?? "";
  assert.equal(fs.readFileSync(target, "utf8"), "outside bytes");

  defaultWantedStore().remove(wantedId, "test");
});

test("a finished download matches by hash when a decision recorded its release info hash", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "dry-run",
    "import.match_outside_downloads": true,
  });
  const hash = "a".repeat(40);
  const added = defaultWantedStore().add(
    {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:999002",
      subjectName: "Hash Film (2026)",
      origin: "manual",
    },
    "test",
  );
  assert.equal(added.created, true);
  core.recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:999002",
    subjectName: "Hash Film (2026)",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "site-1", guid: "guid-hash", infoHash: hash, sizeBytes: 4_000_000_000 },
  });
  rigged.client.seed({
    id: hash,
    name: "Completely.Different.Name.2026.1080p",
    state: "finished",
  });

  const tick = await rigged.tick();
  assert.equal(tick.outsideMatches, 1);
  const logged = rigged.events.find((event) => event.type === "import.outside_match");
  assert.equal(logged?.payload.matchedBy, "hash");
  assert.equal(logged?.payload.wantedId, added.item.id);

  defaultWantedStore().remove(added.item.id, "test");
});

test("a refusal fails the import, emits the reason, and commits nothing", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const subject = "import-after-grab-refused";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/clash.mkv", "clash");
  // The target is a directory, so the plan refuses before a byte is placed.
  fs.mkdirSync(path.join(bed.library, "Movie", "clash.mkv"), { recursive: true });
  const item = finishedItem(rigged, file, "item-clash");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const summary = await rigged.tick();

  assert.equal(summary.imported, 0);
  assert.equal(summary.refused, 1);
  assert.deepEqual(
    rigged.events.map((event) => event.type),
    ["import.refused"],
  );
  assert.equal(rigged.events[0]?.payload.code, "target-is-directory");

  const rows = await importRows(grab.id);
  assert.equal(rows.length, 1);
  const record = rows[0];
  assert.ok(record !== undefined);
  // A refused import is its own terminal state, not a failure to record one:
  // the code is what a later retry or a person reads.
  assert.equal(record.state, "refused");
  assert.equal(record.reasonCode, "target-is-directory");
  assert.match(record.reason ?? "", /target-is-directory/);
  assert.equal(record.source, "grab");
  assert.equal(record.grabId, grab.id);
  assert.equal(core.listLibraryEntries({ text: subject }).entries.length, 0);
  // A refusal is not a deletion.
  assert.equal(fs.readFileSync(path.join(bed.download, "Movie", "clash.mkv"), "utf8"), "clash");

  // The next tick sees the row and skips the grab: a terminal refusal is not
  // re-planned, so it cannot become a loop.
  const second = await rigged.tick();
  assert.equal(second.refused, 0);
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 1);
  assert.equal((await importRows(grab.id)).length, 1);
});

test("an interrupted placing row is failed and never committed", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const subject = "import-after-grab-interrupted";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/interrupted.mkv", "later");
  const item = finishedItem(rigged, file, "item-interrupted");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const interruptedId = `interrupted-${String(Date.now())}`;
  const stale = new core.SqlImportStore({ now: () => Date.now() - 20 * 60_000 });
  await stale.recordIntent({
    id: interruptedId,
    grabId: grab.id,
    targetRoot: bed.library,
    plan: {
      steps: [],
      refusals: [],
      roots: {
        downloadRoot: fs.realpathSync(bed.download),
        libraryRoot: fs.realpathSync(bed.library),
      },
    },
  });

  const summary = await rigged.tick();
  assert.equal(summary.imported, 0);
  assert.equal(summary.skipped, 1);

  const record = await new core.SqlImportStore().getImport(interruptedId);
  assert.ok(record !== null);
  assert.equal(record.state, "failed");
  assert.equal(record.reason, "interrupted before placement was recorded");
  assert.equal(record.reasonCode, "interrupted");

  assert.deepEqual(fs.readdirSync(bed.library), []);
  assert.equal(core.listLibraryEntries({ text: subject }).entries.length, 0);

  const second = await rigged.tick();
  assert.equal(second.skipped, 1, "a failed import is never retried automatically");
  assert.equal(second.imported, 0);
});

test("an existing destination is a terminal refusal the poll never repeats", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  const subject = "import-after-grab-target-exists";
  const decisionId = approvedDecision(subject);
  const file = put(bed, "Movie/occupied.mkv", "the new bytes");
  // A different file already holds the name: the plan refuses as
  // `target-exists`, and nothing may overwrite it.
  const target = path.join(bed.library, "Movie", "occupied.mkv");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "the old bytes");
  const item = finishedItem(rigged, file, "item-occupied");
  const grab = await finishedGrab(rigged, decisionId, item.id);

  const first = await rigged.tick();
  assert.equal(first.imported, 0);
  assert.equal(first.refused, 1);

  const rows = await importRows(grab.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, "refused");
  assert.equal(rows[0]?.reasonCode, "target-exists");
  assert.equal(fs.readFileSync(target, "utf8"), "the old bytes");
  assert.equal(
    fs.readFileSync(path.join(bed.download, "Movie", "occupied.mkv"), "utf8"),
    "the new bytes",
  );
  assert.equal(core.listLibraryEntries({ text: subject }).entries.length, 0);

  // Radarr's loop: restart, re-import, fail, re-download. The row is the
  // idempotency key, so a second tick skips and a third does too.
  for (const tick of [await rigged.tick(), await rigged.tick()]) {
    assert.equal(tick.imported, 0);
    assert.equal(tick.refused, 0);
    assert.equal(tick.skipped, 1);
  }
  assert.equal((await importRows(grab.id)).length, 1);
  assert.equal(fs.readFileSync(target, "utf8"), "the old bytes");
});

test("the tick sweeps expired holds and reports what it pruned", async () => {
  const bed = makeBed();
  const rigged = rig();
  configure({
    "import.download_root": bed.download,
    "import.library_root": bed.library,
    "import.mode": "apply",
  });

  // A hold the library still has the current file for: it is expired and may go.
  const library = fs.realpathSync(bed.library);
  const expired = path.join(library, ".held", "Movie", "movie.mkv", "1-100");
  fs.mkdirSync(path.dirname(expired), { recursive: true });
  fs.writeFileSync(expired, "the copy this target held before");
  const old = new Date(Date.now() - 40 * 86_400_000);
  fs.utimesSync(expired, old, old);
  fs.mkdirSync(path.join(library, "Movie"), { recursive: true });
  fs.writeFileSync(path.join(library, "Movie", "movie.mkv"), "the current copy");

  // A hold whose target is gone is the only copy left: it must survive.
  const onlyCopy = path.join(library, ".held", "Other", "film.mkv", "2-200");
  fs.mkdirSync(path.dirname(onlyCopy), { recursive: true });
  fs.writeFileSync(onlyCopy, "the only copy");
  fs.utimesSync(onlyCopy, old, old);

  const summary = await rigged.tick();

  assert.deepEqual(summary.heldSweep, { removed: 1, kept: 1, refused: 0, warnings: 0 });
  assert.equal(fs.existsSync(expired), false);
  assert.equal(fs.existsSync(onlyCopy), true, "the only copy is never pruned");
  assert.equal(
    fs.existsSync(path.join(library, "Movie", "movie.mkv")),
    true,
    "the library file is untouched",
  );
});
