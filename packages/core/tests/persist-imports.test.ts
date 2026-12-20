/**
 * The SQL import store: intent before bytes, placement, and a commit that
 * cannot exist without its file rows.
 *
 * The importer itself (`src/import/`) does no database work; these tests feed
 * it the exact plan and result shapes it produces, without touching the disk.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const bootstrapDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-persist-imports-"));
process.env.OVERTURE_STATE_DIR = bootstrapDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

const dirs: string[] = [bootstrapDir];

type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type PersistModule = typeof import("../src/persist/index.js");
type LibraryModule = typeof import("../src/library/index.js");
type GrabStore = import("../src/downloads/types.js").GrabStore;
type ImportPlan = import("../src/import/types.js").ImportPlan;
type ImportResult = import("../src/import/types.js").ImportResult;
type PlacementResult = import("../src/import/types.js").PlacementResult;
type ImportRefusalReport = import("../src/import/types.js").ImportRefusalReport;
type RecordImportInput = import("../src/persist/imports.js").RecordImportInput;

let dbmod: DbModule;
let migrations: MigrationsModule;
let persist: PersistModule;
let library: LibraryModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  persist = await import("../src/persist/index.js");
  library = await import("../src/library/index.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function freshState(label: string): string {
  dbmod.closeDb();
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  delete process.env.OVERTURE_SKIP_MIGRATIONS;
  delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `freebootarr-persist-imports-${label}-`));
  dirs.push(dir);
  process.env.OVERTURE_STATE_DIR = dir;
  return dir;
}

function planOf(names: readonly string[]): ImportPlan {
  return {
    steps: names.map((name) => ({
      kind: "link",
      from: `/downloads/Show/${name}`,
      to: `/library/Show/${name}`,
      because: "a hardlink is the normal path",
    })),
    refusals: [],
    roots: { downloadRoot: "/downloads/Show", libraryRoot: "/library/Show" },
  };
}

function resultOf(
  plan: ImportPlan,
  placed: PlacementResult[],
  refused: ImportRefusalReport[] = [],
): ImportResult {
  return { planned: plan, placed, refused, dryRun: false };
}

async function seedGrab(store: GrabStore, id = "grab-1"): Promise<void> {
  await store.saveGrab({
    id,
    releaseId: "release-1",
    intentId: "intent-1",
    clientId: "qbittorrent",
    clientItemId: "item-1",
    state: "finished",
    attempts: 1,
    lastSeenAt: 1_000,
    createdAt: 1_000,
    endReason: "finished",
    decisionId: null,
  });
}

test("an import walks intent → placed → committed and keeps every file row", async () => {
  freshState("flow");
  migrations.migrate();
  let now = 1_000;
  const clock = () => now++;
  const store = new persist.SqlImportStore({ now: clock });
  await seedGrab(new persist.SqlGrabStore({ now: clock }));

  const plan = planOf(["episode.mkv", "episode.srt"]);
  const created = await store.recordIntent({
    id: "import-1",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan,
  });

  assert.equal(created.state, "placing");
  assert.equal(created.grabId, "grab-1");
  assert.equal(created.result, null);
  assert.equal(created.reason, null);
  assert.deepEqual(created.plan, plan);

  let files = await store.getFiles("import-1");
  assert.deepEqual(
    files.map((file) => [file.targetPath, file.state, file.placedAs, file.sizeBytes]),
    [
      ["/library/Show/episode.mkv", "planned", null, null],
      ["/library/Show/episode.srt", "planned", null, null],
    ],
  );

  const result = resultOf(
    plan,
    [{ path: "/library/Show/episode.mkv", how: "link", bytes: 8_192 }],
    [
      {
        path: "/downloads/Show/episode.srt",
        code: "extension-not-allowed",
        message: "subs are not media",
      },
    ],
  );
  const placed = await store.markPlaced("import-1", result);
  assert.equal(placed.state, "placed");
  assert.deepEqual(placed.result, result);

  files = await store.getFiles("import-1");
  const media = files.find((file) => file.targetPath.endsWith(".mkv"));
  const sidecar = files.find((file) => file.targetPath.endsWith(".srt"));
  assert.equal(media?.state, "placed");
  assert.equal(media?.placedAs, "link");
  assert.equal(media?.sizeBytes, 8_192);
  assert.equal(sidecar?.state, "refused");
  assert.equal(sidecar?.error, "extension-not-allowed: subs are not media");

  const committed = await store.commit("import-1");
  assert.equal(committed.state, "committed");
  assert.equal((await store.commit("import-1")).state, "committed", "commit is idempotent");

  await assert.rejects(
    store.fail("import-1", "too late"),
    (error: unknown) => error instanceof persist.PersistTransitionError,
  );
});

test("a dry-run result is never recorded as placed", async () => {
  freshState("dry-run");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  const plan = planOf(["episode.mkv"]);
  await store.recordIntent({
    id: "import-1",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan,
  });

  await assert.rejects(
    store.markPlaced("import-1", { ...resultOf(plan, []), dryRun: true }),
    /dry-run/,
  );

  assert.equal((await store.getImport("import-1"))?.state, "placing");
  assert.deepEqual(
    (await store.getFiles("import-1")).map((file) => file.state),
    ["planned"],
  );
});

test("a commit without a placed file row is impossible, in the store and in SQL", async () => {
  freshState("commit-guard");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  const emptyPlan: ImportPlan = {
    steps: [],
    refusals: [],
    roots: { downloadRoot: "/downloads/Show", libraryRoot: "/library/Show" },
  };
  await store.recordIntent({
    id: "import-empty",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan: emptyPlan,
  });
  const refused = await store.markPlaced("import-empty", resultOf(emptyPlan, []));
  assert.equal(refused.state, "refused");

  await assert.rejects(
    store.commit("import-empty"),
    (error: unknown) =>
      error instanceof persist.PersistTransitionError &&
      /placed import/.test((error as Error).message),
  );

  await store.recordIntent({
    id: "import-placing",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan: planOf(["episode.mkv"]),
  });
  await assert.rejects(
    store.commit("import-placing"),
    (error: unknown) => error instanceof persist.PersistTransitionError,
  );

  assert.throws(
    () =>
      dbmod
        .db()
        .prepare("UPDATE imports SET state = 'committed' WHERE id = ?")
        .run("import-placing"),
    /cannot commit without a placed file row/,
  );
  assert.equal((await store.getImport("import-placing"))?.state, "placing");
});

test("a failure keeps its reason and every file row", async () => {
  freshState("failure");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  await store.recordIntent({
    id: "import-1",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan: planOf(["episode.mkv", "episode.srt"]),
  });
  const failed = await store.fail("import-1", "the library is not writable");

  assert.equal(failed.state, "failed");
  assert.equal(failed.reason, "the library is not writable");
  assert.deepEqual(
    (await store.getFiles("import-1")).map((file) => file.state),
    ["planned", "planned"],
  );
  await assert.rejects(
    store.commit("import-1"),
    (error: unknown) => error instanceof persist.PersistTransitionError,
  );
});

test("a mutation naming an unknown import is a typed not-found", async () => {
  freshState("not-found");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  const plan = planOf(["episode.mkv"]);
  const isMissing = (error: unknown) =>
    error instanceof persist.PersistNotFoundError && error.code === "not-found";

  await assert.rejects(store.markPlaced("missing", resultOf(plan, [])), isMissing);
  await assert.rejects(store.commit("missing"), isMissing);
  await assert.rejects(store.fail("missing", "whatever"), isMissing);
  assert.equal(await store.getImport("missing"), null);

  await assert.rejects(
    store.recordIntent({
      id: "import-1",
      grabId: "no-such-grab",
      targetRoot: "/library/Show",
      plan,
    }),
    (error: unknown) =>
      error instanceof persist.PersistNotFoundError && error.store === "grab",
  );
});

test("a placement outside the recorded plan rolls the whole mark back", async () => {
  freshState("rollback");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  const plan = planOf(["episode.mkv", "episode.srt"]);
  await store.recordIntent({
    id: "import-1",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan,
  });

  await assert.rejects(
    store.markPlaced(
      "import-1",
      resultOf(plan, [
        { path: "/library/Show/episode.mkv", how: "link", bytes: 10 },
        { path: "/library/Show/not-planned.mkv", how: "link", bytes: 10 },
      ]),
    ),
    /not in the recorded plan/,
  );

  assert.equal((await store.getImport("import-1"))?.state, "placing");
  assert.deepEqual(
    (await store.getFiles("import-1")).map((file) => [file.targetPath, file.state]),
    [
      ["/library/Show/episode.mkv", "planned"],
      ["/library/Show/episode.srt", "planned"],
    ],
  );
});

test("closing and reopening preserves a committed import and its files", async () => {
  freshState("reopen");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 2_000 });
  await seedGrab(new persist.SqlGrabStore({ now: () => 2_000 }));

  const plan = planOf(["episode.mkv"]);
  await store.recordIntent({
    id: "import-1",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan,
  });
  await store.markPlaced(
    "import-1",
    resultOf(plan, [{ path: "/library/Show/episode.mkv", how: "copy", bytes: 4_096 }]),
  );
  await store.commit("import-1");
  const before = await store.getFiles("import-1");

  dbmod.closeDb();
  const reopened = new persist.SqlImportStore();

  const importRow = await reopened.getImport("import-1");
  assert.equal(importRow?.state, "committed");
  assert.deepEqual(await reopened.getFiles("import-1"), before);
  assert.deepEqual(
    (await reopened.listImports()).map((row) => row.id),
    ["import-1"],
  );
});

/**
 * A decision row and its library row, seeded with SQL.
 *
 * The import recorder is what this file tests; the decisions module and its
 * writers have their own tests. Seeding here keeps the fixture from depending
 * on a module another workstream is rewriting, and still exercises the real
 * read-back: `recordImport` verifies every placement through
 * `getLibraryEntry`, which reads `library_entries` and nothing else.
 */
function seedDecision(subjectId: string): number {
  const at = new Date().toISOString();
  const result = dbmod
    .db()
    .prepare(
      `INSERT INTO decisions
         (at_ms, media_type, subject_kind, subject_id, subject_name, action, outcome)
       VALUES (epoch_ms(?), 'movie', 'movie', ?, ?, 'import', 'approved')`,
    )
    .run(at, subjectId, `Subject ${subjectId}`);
  return Number(result.lastInsertRowid);
}

function seedLibraryRow(decisionId: number, filePath: string, bytes: number): {
  id: number;
  created: boolean;
} {
  const at = new Date().toISOString();
  const inserted = dbmod
    .db()
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json)
       VALUES (epoch_ms(?), epoch_ms(?), ?, 'movie', 'movie', 'seeded', 'Seeded', ?, ?, 'link', NULL)
       ON CONFLICT (decision_id, path) DO NOTHING`,
    )
    .run(at, at, decisionId, filePath, bytes)
  const row = dbmod
    .db()
    .prepare("SELECT id FROM library_entries WHERE decision_id = ? AND path = ?")
    .get(decisionId, filePath) as { id: number };
  return { id: Number(row.id), created: Number(inserted.changes) === 1 };
}

/** Writes a library row per placement and reports it, as the real recorder does. */
function recordingFromLibrary(decisionId: number) {
  return (input: import("../src/library/types.js").LibraryRecordInput): readonly import("../src/library/types.js").LibraryRecording[] =>
    input.placements.map((placed) => {
      const { id, created } = seedLibraryRow(decisionId, placed.path, placed.bytes);
      const entry = library.getLibraryEntry(id);
      assert.ok(entry !== null, "the seeded library row must read back");
      return { entry, created };
    });
}

function placement(path: string, bytes = 10): PlacementResult {
  return { path, how: "link", bytes };
}

/** One recording attempt, with the seams a test needs to shape the outcome. */
function recordInput(
  store: import("../src/persist/imports.js").SqlImportStore,
  id: string,
  overrides: Partial<RecordImportInput> = {},
): RecordImportInput {
  const plan = planOf(["episode.mkv"]);
  return {
    store,
    importId: id,
    targetRoot: "/library/Show",
    plan,
    place: async () => ({
      placed: [placement("/library/Show/episode.mkv")],
      refused: [],
    }),
    ...overrides,
  };
}

test("a manual import writes the same row as a grab import, field by field", async () => {
  freshState("source-parity");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 1_000 });
  await seedGrab(new persist.SqlGrabStore({ now: () => 1_000 }));
  const decisionId = seedDecision("parity");

  const automatic = await persist.recordImport(
    recordInput(store, "import-auto", {
      grabId: "grab-1",
      source: "grab",
      decisionId,
      record: recordingFromLibrary(decisionId),
    }),
  );
  const manual = await persist.recordImport(
    recordInput(store, "import-manual", { decisionId, record: recordingFromLibrary(decisionId) }),
  );

  assert.equal(automatic.record.state, "committed");
  assert.equal(manual.record.state, "committed");
  assert.equal(automatic.failure, null);
  assert.equal(manual.failure, null);

  // The four facts that differ are the ones the schema says differ; everything
  // else — plan, result, target root, reason, decision link, state — is equal.
  assert.equal(automatic.record.source, "grab");
  assert.equal(automatic.record.grabId, "grab-1");
  assert.equal(manual.record.source, "manual");
  assert.equal(manual.record.grabId, null);
  assert.equal(manual.record.decisionId, decisionId);

  const comparable = (record: import("../src/persist/imports.js").ImportRecord) => ({
    decisionId: record.decisionId,
    state: record.state,
    targetRoot: record.targetRoot,
    plan: record.plan,
    result: record.result,
    reason: record.reason,
    reasonCode: record.reasonCode,
  });
  assert.deepEqual(comparable(manual.record), comparable(automatic.record));

  // The file rows are the same placement, and only the owning import differs.
  const files = (rows: readonly import("../src/persist/imports.js").ImportFileRecord[]) =>
    rows.map(({ importId, ...rest }) => rest);
  assert.deepEqual(
    files(await store.getFiles("import-manual")),
    files(await store.getFiles("import-auto")),
  );

  // Both wrote one library row for the same decision and path; the second is
  // the older row, not a second copy.
  assert.deepEqual(
    library.listLibraryEntries().entries.map((entry) => [entry.decisionId, entry.path]),
    [[decisionId, "/library/Show/episode.mkv"]],
  );
});

test("a placement with no library row is a recorded failure, not a commit", async () => {
  freshState("row-missing");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 2_000 });
  await seedGrab(new persist.SqlGrabStore({ now: () => 2_000 }));
  const decisionId = seedDecision("row-missing");

  // A recorder that returns nothing is the bug in its purest form: bytes were
  // placed and no row exists to prove it.
  const outcome = await persist.recordImport(
    recordInput(store, "import-1", { decisionId, record: () => [] }),
  );

  assert.equal(outcome.failure?.code, "library-row-missing");
  assert.equal(outcome.record.state, "failed");
  assert.equal(outcome.record.reasonCode, "library-row-missing");
  assert.match(outcome.record.reason ?? "", /no library row for \/library\/Show\/episode\.mkv/);
  assert.equal(outcome.recording.status, "failed");

  // The placement stays evidence: the file row says what happened, and the
  // import can never commit over the gap.
  assert.deepEqual(
    (await store.getFiles("import-1")).map((file) => [file.state, file.placedAs, file.sizeBytes]),
    [["placed", "link", 10]],
  );
  assert.equal(library.listLibraryEntries().entries.length, 0);
  await assert.rejects(
    store.commit("import-1"),
    (error: unknown) => error instanceof persist.PersistTransitionError,
  );
});

test("an import with no decision records the refusal without calling placement", async () => {
  freshState("no-decision");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 3_000 });
  await seedGrab(new persist.SqlGrabStore({ now: () => 3_000 }));

  const outcome = await persist.recordImport(recordInput(store, "import-1", {
    place: async () => assert.fail("missing approval must stop before placement"),
  }));

  assert.deepEqual(outcome.placed, []);
  assert.equal(outcome.failure?.code, "not-recorded");
  assert.equal(outcome.record.state, "failed");
  assert.equal(outcome.record.reasonCode, "not-recorded");
  assert.equal(outcome.recording.status, "unavailable");
  assert.match(outcome.recording.reason ?? "", /decision/);
  assert.equal(library.listLibraryEntries().entries.length, 0);
});

test("a recorder that throws fails the row and keeps the placement", async () => {
  freshState("recorder-throws");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 4_000 });
  await seedGrab(new persist.SqlGrabStore({ now: () => 4_000 }));
  const decisionId = seedDecision("recorder-throws");

  const outcome = await persist.recordImport(
    recordInput(store, "import-1", {
      decisionId,
      record: () => {
        throw new Error("the library is not writable");
      },
    }),
  );

  assert.equal(outcome.failure?.code, "recording-failed");
  assert.equal(outcome.record.state, "failed");
  assert.equal(outcome.record.reasonCode, "recording-failed");
  assert.match(outcome.record.reason ?? "", /the library is not writable/);
  assert.equal(outcome.placed.length, 1);
  assert.equal(library.listLibraryEntries().entries.length, 0);
});

test("a failed import commit rolls back its library rows and keeps placement evidence", async () => {
  freshState("commit-rollback");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  const decisionId = seedDecision("commit-rollback");
  dbmod.db().exec(`
    CREATE TRIGGER fixture_reject_commit BEFORE UPDATE OF state ON imports
    WHEN NEW.state = 'committed'
    BEGIN SELECT RAISE(ABORT, 'the fixture rejected the final state'); END;
  `);

  const outcome = await persist.recordImport(recordInput(store, "import-rollback", { decisionId }));

  assert.equal(outcome.failure?.code, "import-failed");
  assert.match(outcome.failure?.reason ?? "", /fixture rejected the final state/);
  assert.deepEqual(library.listLibraryEntries().entries, []);
  assert.equal((await store.getImport("import-rollback"))?.state, "failed");
  assert.equal((await store.getFiles("import-rollback"))[0]?.state, "placed");
});

/** The process stops after marking a real placement and before its database settlement. */
async function interruptAfterPlacement(label: string) {
  const root = freshState(label);
  migrations.migrate();
  const { planImport, placeImport } = await import("../src/import/index.js");
  const downloadRoot = path.join(root, "downloads");
  const libraryRoot = path.join(root, "library");
  fs.mkdirSync(downloadRoot);
  fs.mkdirSync(libraryRoot);
  const name = "episode.mkv";
  const bytes = "the actual bytes";
  const sourcePath = path.join(downloadRoot, name);
  fs.writeFileSync(sourcePath, bytes);
  const plan = await planImport({
    downloadRoot,
    libraryRoot,
    files: [{ sourcePath, relativeName: name, sizeBytes: Buffer.byteLength(bytes) }],
    targetPath: () => name,
  });
  const store = new persist.SqlImportStore();
  const id = "import-interrupted";
  const decisionId = seedDecision(label);
  await store.recordIntent({ id, targetRoot: libraryRoot, decisionId, plan });
  const placement = await placeImport(plan);
  assert.deepEqual(placement.refused, []);
  assert.equal(placement.placed.length, 1);
  await store.markPlaced(id, resultOf(plan, placement.placed));
  dbmod.closeDb();
  return { id, decisionId, bytes, libraryRoot, sourcePath, target: path.join(libraryRoot, name) };
}

test("a verified placed import settles after restart without replaying placement", async () => {
  const { id, decisionId, bytes, target, sourcePath } = await interruptAfterPlacement("resume-placed");
  // The library inode is still the verified original even if the downloader
  // no longer has another name for it.
  fs.unlinkSync(sourcePath);
  const reopened = new persist.SqlImportStore();

  const resumed = await persist.resumePlacedImport(reopened, id);

  assert.equal(resumed.status, "committed");
  assert.equal((await reopened.getImport(id))?.state, "committed");
  assert.equal(library.getLibraryEntryByPath(target)?.decisionId, decisionId);
  assert.equal(fs.readFileSync(target, "utf8"), bytes);
  assert.equal(fs.existsSync(sourcePath), false, "the restart did not replay the plan");
  assert.deepEqual(await persist.resumePlacedImport(reopened, id), { status: "skipped" });
});

test("restart leaves a changed destination unverified rather than recording the wrong bytes", async () => {
  const { id, bytes, target, sourcePath } = await interruptAfterPlacement("resume-changed");
  const different = bytes.toUpperCase();
  // In-place editing changes the source and the target of a hardlink. Even
  // matching paths, size and current inode do not prove the planned file.
  fs.writeFileSync(target, different);
  const editedAt = new Date("2000-01-01T00:00:00Z");
  fs.utimesSync(target, editedAt, editedAt);
  const reopened = new persist.SqlImportStore();

  const resumed = await persist.resumePlacedImport(reopened, id);

  assert.equal(resumed.status, "unverified");
  assert.equal((await reopened.getImport(id))?.state, "placed");
  assert.equal(library.getLibraryEntryByPath(target), null);
  assert.equal(fs.readFileSync(target, "utf8"), different);
  assert.equal(fs.readFileSync(sourcePath, "utf8"), different);
});

test("a refusal is terminal, keeps its code, and is never committable", async () => {
  freshState("terminal-refusal");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 5_000 });
  await seedGrab(new persist.SqlGrabStore({ now: () => 5_000 }));

  const refusedPlan: ImportPlan = {
    steps: [],
    refusals: [
      {
        path: "/downloads/Show/episode.mkv",
        code: "target-exists",
        message: "the target already holds a different file",
      },
    ],
    roots: { downloadRoot: "/downloads/Show", libraryRoot: "/library/Show" },
  };

  const outcome = await persist.recordImport(
    recordInput(store, "import-1", {
      decisionId: seedDecision("terminal-refusal"),
      plan: refusedPlan,
      place: async () => ({ placed: [], refused: [] }),
    }),
  );

  assert.equal(outcome.failure?.code, "target-exists");
  assert.equal(outcome.record.state, "refused");
  assert.equal(outcome.record.reasonCode, "target-exists");
  assert.match(outcome.record.reason ?? "", /target-exists/);
  // A plan-time refusal never became a step, so it has no file row; the
  // evidence is the result the row keeps.
  assert.deepEqual(await store.getFiles("import-1"), []);
  assert.deepEqual(
    outcome.record.result?.refused.map((refusal) => [refusal.path, refusal.code]),
    [["/downloads/Show/episode.mkv", "target-exists"]],
  );

  // The next tick reads the row and skips the grab; and even a direct caller
  // cannot turn a refusal into a commit.
  assert.deepEqual(
    (await store.listImports()).map((row) => [row.id, row.state, row.reasonCode]),
    [["import-1", "refused", "target-exists"]],
  );
  await assert.rejects(
    store.commit("import-1"),
    (error: unknown) => error instanceof persist.PersistTransitionError,
  );
});

test("a manual row may not claim a grab, and a grab row may not omit one", async () => {
  freshState("source-validation");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  await assert.rejects(
    store.recordIntent({
      id: "import-1",
      grabId: null,
      source: "grab",
      targetRoot: "/library/Show",
      plan: planOf(["episode.mkv"]),
    }),
    /must name the grab/,
  );
  await assert.rejects(
    store.recordIntent({
      id: "import-2",
      grabId: "grab-1",
      source: "manual",
      targetRoot: "/library/Show",
      plan: planOf(["episode.mkv"]),
    }),
    /has no grab/,
  );

  // The default is inferred from the grab, so no caller has to restate it.
  const manual = await store.recordIntent({
    id: "import-3",
    targetRoot: "/library/Show",
    plan: planOf(["episode.mkv"]),
  });
  assert.equal(manual.source, "manual");
  assert.equal(manual.grabId, null);

  const grabbed = await store.recordIntent({
    id: "import-4",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan: planOf(["episode.mkv"]),
  });
  assert.equal(grabbed.source, "grab");
  assert.equal(grabbed.grabId, "grab-1");
});

test("fail stores its code beside the reason", async () => {
  freshState("fail-code");
  migrations.migrate();
  const store = new persist.SqlImportStore();
  await seedGrab(new persist.SqlGrabStore());

  await store.recordIntent({
    id: "import-1",
    grabId: "grab-1",
    targetRoot: "/library/Show",
    plan: planOf(["episode.mkv"]),
  });

  const failed = await store.fail("import-1", "interrupted before placement was recorded", {
    code: "interrupted",
  });
  assert.equal(failed.state, "failed");
  assert.equal(failed.reasonCode, "interrupted");

  await assert.rejects(
    store.fail("import-1", "bad code", { code: "NOT A CODE" as never }),
    /token/,
  );
});

test("a committed import and a refusal reach the event stream with the decision link", async () => {
  freshState("events");
  migrations.migrate();
  const store = new persist.SqlImportStore({ now: () => 1_000 });
  const decisionId = seedDecision("events");

  const placed = await persist.recordImport(
    recordInput(store, "import-event-placed", {
      decisionId,
      record: recordingFromLibrary(decisionId),
    }),
  );
  assert.equal(placed.record.state, "committed");

  const refused = await persist.recordImport(
    recordInput(store, "import-event-refused", {
      decisionId,
      place: async () => ({
        placed: [],
        refused: [
          { path: "/downloads/Show/episode.mkv", code: "target-exists", message: "already there" },
        ],
      }),
    }),
  );
  assert.equal(refused.record.state, "refused");

  const rows = dbmod
    .db()
    .prepare(
      "SELECT type, subject_id, payload_json FROM events WHERE type LIKE 'import.%' ORDER BY id",
    )
    .all() as unknown as { type: string; subject_id: string; payload_json: string }[];
  assert.deepEqual(
    rows.map((row) => [row.type, row.subject_id]),
    [
      ["import.placed", "import-event-placed"],
      ["import.refused", "import-event-refused"],
    ],
  );

  const placedPayload = JSON.parse(rows[0]?.payload_json ?? "{}") as Record<string, unknown>;
  assert.equal(placedPayload.decisionId, decisionId);
  assert.equal(placedPayload.state, "committed");
  assert.equal(placedPayload.files, 1);

  const refusedPayload = JSON.parse(rows[1]?.payload_json ?? "{}") as Record<string, unknown>;
  assert.equal(refusedPayload.code, "target-exists");
  assert.equal(refusedPayload.state, "refused");
});

test("latestForGrabs reads only the grabs the poll asked about", async () => {
  freshState("latest-for-grabs");
  migrations.migrate();
  let now = 10_000;
  const clock = () => now++;
  const store = new persist.SqlImportStore({ now: clock });
  const grabs = new persist.SqlGrabStore({ now: clock });
  await seedGrab(grabs, "grab-1");
  await seedGrab(grabs, "grab-2");

  await store.recordIntent({
    id: "old",
    grabId: "grab-1",
    targetRoot: "/library/A",
    plan: planOf(["a.mkv"]),
  });
  await store.recordIntent({
    id: "new",
    grabId: "grab-1",
    targetRoot: "/library/B",
    plan: planOf(["b.mkv"]),
  });
  await store.recordIntent({
    id: "other",
    grabId: "grab-2",
    targetRoot: "/library/C",
    plan: planOf(["c.mkv"]),
  });

  const latest = await store.latestForGrabs(["grab-1", "grab-not-recorded"]);
  assert.equal(latest.size, 1, "a grab with no import is absent, not an empty record");
  assert.equal(latest.get("grab-1")?.id, "new", "the newest row for the grab wins");
  assert.equal((await store.latestForGrabs([])).size, 0);
});
