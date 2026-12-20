import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const bootstrapDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-migrations-"));
process.env.OVERTURE_STATE_DIR = bootstrapDir;
const dirs: string[] = [bootstrapDir];

type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");

let dbmod: DbModule;
let migrationsmod: MigrationsModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrationsmod = await import("../src/migrations.js");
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

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `freebootarr-${label}-`));
  dirs.push(dir);
  process.env.OVERTURE_STATE_DIR = dir;
  return dir;
}

function objectNames(type: string): string[] {
  const rows = dbmod
    .db()
    .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'")
    .all(type) as { name: string }[];
  return rows.map((row) => row.name);
}

test("migrate upgrades a fresh database from v0 to the latest version", () => {
  freshState("fresh");

  const latest = migrationsmod.LATEST_VERSION;
  assert.ok(latest >= 1, `expected at least one migration, got ${latest}`);
  assert.equal(migrationsmod.MIGRATIONS[0]?.name, "initial schema");
  assert.equal(dbmod.userVersion(), 0);

  assert.deepEqual(migrationsmod.migrate(), { from: 0, to: latest });
  assert.equal(dbmod.userVersion(), latest);
});

test("a second migrate is a no-op and does not create another backup", () => {
  freshState("noop");

  const latest = migrationsmod.LATEST_VERSION;
  assert.deepEqual(migrationsmod.migrate(), { from: 0, to: latest });
  assert.deepEqual(migrationsmod.migrate(), { from: latest, to: latest });
  assert.equal(fs.existsSync(`${dbmod.dbPath()}.bak-v1`), false);
});

test("the production baseline is strict, identifiable and checks its history on reopen", () => {
  freshState("identity");
  migrationsmod.migrate();
  const database = dbmod.db();
  assert.deepEqual(database.prepare(
    "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND strict = 0",
  ).all(), []);
  assert.equal(database.prepare("PRAGMA application_id").get()?.application_id, dbmod.APPLICATION_ID);
  for (const suffix of ["", "-shm", "-wal", ".bak-v0"]) {
    assert.equal(fs.statSync(dbmod.dbPath() + suffix).mode & 0o777, 0o600);
  }
  database.exec("UPDATE schema_migrations SET checksum = hex(zeroblob(32)) WHERE version = 1");
  dbmod.closeDb();
  assert.throws(() => migrationsmod.migrate(), /history mismatch/);
});

test("a development v1 is not mistaken for the new initial schema", () => {
  freshState("legacy");
  const file = dbmod.dbPath();
  const legacy = new DatabaseSync(file);
  legacy.exec("CREATE TABLE legacy(id INTEGER); PRAGMA user_version = 1");
  legacy.close();
  assert.throws(() => migrationsmod.migrate(), /development database/);
  assert.equal(fs.existsSync(`${file}.bak-v1`), false);
});

test("migration failure after a successful step rolls back the whole pending chain", () => {
  freshState("multi-step");
  assert.throws(() => migrationsmod.applyMigrations(dbmod.db(), [
    { version: 1, name: "one", sql: "CREATE TABLE first(id INTEGER PRIMARY KEY) STRICT" },
    { version: 2, name: "two", sql: "INSERT INTO missing VALUES (1)" },
  ], 0), /no such table/);
  assert.equal(dbmod.userVersion(), 0);
  assert.deepEqual(objectNames("table"), []);
});

test("catalog keys fold TV episodes and audit rows cannot be changed or replaced", () => {
  freshState("immutable");
  migrationsmod.migrate();
  const database = dbmod.db();
  const insert = database.prepare(`INSERT INTO decisions
    (at_ms, media_type, subject_kind, subject_id, action, outcome)
    VALUES (epoch_ms(?), 'tv', 'episode', ?, 'grab', 'approved')`);
  insert.run("2026-01-01T02:00:00+02:00", "tmdb:123:s01e01");
  insert.run("2026-01-01T00:00:00Z", "tmdb:123:s01e02");
  assert.deepEqual(database.prepare("SELECT catalog_key FROM subjects").all().map(row => row.catalog_key),
    ["tv:series:tmdb:123"]);
  assert.equal(database.prepare("SELECT COUNT(DISTINCT at_ms) AS n FROM decisions").get()?.n, 1);
  assert.throws(() => database.exec("UPDATE decisions SET reason = 'changed'"), /append-only/);
  assert.throws(() => database.exec("DELETE FROM decisions"), /append-only/);
  assert.throws(() => database.exec(`INSERT OR REPLACE INTO decisions
    (id, at_ms, media_type, subject_kind, subject_id, action, outcome)
    VALUES (1, 0, 'music', 'release', 'changed', 'grab', 'approved')`), /append-only/);
  assert.throws(() => database.exec("INSERT INTO catalog_state(version, built_version) VALUES (0, -1)"), /constraint/);
  assert.throws(() => database.exec("DELETE FROM catalog_state"), /required/);
  assert.throws(() => database.exec(`INSERT INTO subtitle_runs (id, actor, dry_run, started_at_ms, finished_at_ms)
    VALUES ('bad','job',0,10,11)`), /constraint/);
  migrationsmod.checkIntegrity(database);
});

test("timestamps reject ambiguous clocks and preserve distinct fractional file mtimes", async () => {
  freshState("clocks");
  migrationsmod.migrate();
  const database = dbmod.db();
  const parse = database.prepare("SELECT epoch_ms(?)");
  assert.throws(() => parse.get("2026-02-30T00:00:00Z"), /ISO timestamp/);
  assert.throws(() => parse.get("2026-01-01T00:00:00"), /timezone/);
  assert.throws(() => database.exec(`INSERT INTO media_playlists
    (integration_id,kind,period,name,created_at_ms,updated_at_ms)
    VALUES ('a','discovery_month','2026-13','bad',0,1)`), /constraint/);
  const { selectFingerprint, upsertFingerprint } = await import("../src/persist/library-fingerprints.js");
  const identity = { dev: 1, ino: 2, sizeBytes: 3 };
  const times = [1_700_000_000_000.1235, 1_700_000_000_000.124];
  for (const mtimeMs of times) {
    upsertFingerprint({
      dev: 1, ino: 2, size_bytes: 3, mtime_ms: mtimeMs, duration_seconds: 7,
      fingerprint: String(mtimeMs), recording_id: null, score: null, fetched_at: "2026-01-01T01:00:00+01:00",
    });
  }
  for (const mtimeMs of times) {
    const row = selectFingerprint({ ...identity, mtimeMs });
    assert.equal(row?.mtime_ms, mtimeMs);
    assert.equal(row.fingerprint, String(mtimeMs));
    assert.equal(row.fetched_at, "2026-01-01T00:00:00.000Z");
  }
  const plan = database.prepare("EXPLAIN QUERY PLAN SELECT path FROM library_entries WHERE catalog_key = ? ORDER BY id DESC")
    .all("tv:series:tmdb:123");
  assert.match(plan.map(row => row.detail).join(" "), /SEARCH library_entries USING INDEX idx_library_catalog/);
});

test("operational retention keeps the cutoff, live work and newest attempt per wanted item", async () => {
  freshState("history");
  migrationsmod.migrate();
  const { maintainDatabase } = await import("../src/persist/maintenance.js");
  const database = dbmod.db();
  database.exec(`
    INSERT INTO wanted_acquire_attempts(wanted_id, subject_id, media_type, at_ms, outcome)
    VALUES ('a','s','movie',1,'error'), ('a','s','movie',1,'no_match'), ('b','s','movie',0,'error');
    INSERT INTO subtitle_runs(id, actor, dry_run, state, started_at_ms, finished_at_ms)
    VALUES ('old','job',0,'done',0,1), ('boundary','job',0,'done',0,2), ('live','job',0,'running',0,NULL);
    INSERT INTO subtitle_writes(run_id,catalog_key,media_type,media_path,language,target_path,outcome,code,reason,at_ms)
    SELECT id,'movie:movie:123','movie','/film','en','/film.srt','refused','skip','skip',1
    FROM subtitle_runs WHERE id <> 'boundary';
  `);
  const now = 120 * 86_400_000 + 2;
  const result = maintainDatabase(now);
  assert.equal(result.attempts, 1);
  assert.deepEqual(database.prepare("SELECT id FROM wanted_acquire_attempts ORDER BY id").all().map(row => row.id), [2, 3]);
  assert.deepEqual(database.prepare("SELECT id FROM runs ORDER BY id").all().map(row => row.id), ["boundary", "live"]);
  assert.deepEqual(database.prepare("SELECT run_id FROM file_writes").all().map(row => row.run_id), ["live"]);
  assert.ok(Object.values(maintainDatabase(now)).every(count => count === 0));
});

test("migrate backs the database up as .bak-v0 before any DDL", () => {
  freshState("backup");

  migrationsmod.migrate();

  const backupPath = `${dbmod.dbPath()}.bak-v0`;
  assert.ok(fs.existsSync(backupPath), "v0 backup must exist");

  const backup = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const table = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'decisions'")
      .get();
    assert.equal(table, undefined, "backup must predate migration 1");
  } finally {
    backup.close();
  }
});

test("skip migrations refuses pending migrations before creating schema", () => {
  freshState("skip");
  process.env.OVERTURE_SKIP_MIGRATIONS = "1";

  try {
    assert.throws(() => migrationsmod.migrate(), /OVERTURE_SKIP_MIGRATIONS=1/);
  } finally {
    delete process.env.OVERTURE_SKIP_MIGRATIONS;
  }

  assert.equal(dbmod.userVersion(), 0);
  assert.equal(objectNames("table").includes("decisions"), false);
  assert.equal(fs.existsSync(`${dbmod.dbPath()}.bak-v0`), false, "no backup before the refusal");
});

test("force applies migrations despite the skip variable", () => {
  freshState("force");
  process.env.OVERTURE_SKIP_MIGRATIONS = "1";

  try {
    assert.deepEqual(migrationsmod.migrate({ force: true }), {
      from: 0,
      to: migrationsmod.LATEST_VERSION,
    });
  } finally {
    delete process.env.OVERTURE_SKIP_MIGRATIONS;
  }

  assert.equal(dbmod.userVersion(), migrationsmod.LATEST_VERSION);
});

test("migrate refuses a database schema newer than this build", () => {
  freshState("ahead");
  const ahead = migrationsmod.LATEST_VERSION + 1;
  dbmod.db().exec(`PRAGMA user_version = ${ahead}`);

  assert.throws(() => migrationsmod.migrate(), /newer than this build/);
  assert.equal(dbmod.userVersion(), ahead);
  assert.equal(fs.existsSync(`${dbmod.dbPath()}.bak-v${ahead}`), false);
});

test("applyMigrations rolls a failing migration back and leaves user_version unchanged", () => {
  freshState("rollback");
  const broken = [
    {
      version: 1,
      name: "broken",
      sql: "CREATE TABLE should_not_survive (id INTEGER);\nPRAGMA user_version = 1;\nCREATE TABLE (;",
    },
  ];

  assert.throws(() => migrationsmod.applyMigrations(dbmod.db(), broken, 0), /syntax error/i);

  assert.equal(dbmod.userVersion(), 0);
  assert.equal(objectNames("table").includes("should_not_survive"), false);
});

test("applyMigrations rejects a gapped or duplicate migration list", () => {
  freshState("validate");

  assert.throws(
    () =>
      migrationsmod.applyMigrations(
        dbmod.db(),
        [{ version: 2, name: "gap", sql: "CREATE TABLE gap (id INTEGER)" }],
        0,
      ),
    /contiguous/,
  );

  assert.throws(
    () =>
      migrationsmod.applyMigrations(
        dbmod.db(),
        [
          { version: 1, name: "one", sql: "CREATE TABLE one (id INTEGER)" },
          { version: 1, name: "duplicate", sql: "CREATE TABLE duplicate (id INTEGER)" },
        ],
        0,
      ),
    /contiguous/,
  );

  assert.equal(dbmod.userVersion(), 0);
  assert.equal(objectNames("table").includes("gap"), false);
});

test("the baseline schema creates the three record tables, indexes and append-only triggers", () => {
  freshState("schema");
  migrationsmod.migrate();

  const tables = objectNames("table");
  for (const table of ["decisions", "settings", "events"]) {
    assert.ok(tables.includes(table), `missing table ${table}`);
  }

  const indexes = objectNames("index");
  for (const index of [
    "idx_decisions_subject",
    "idx_decisions_outcome",
    "idx_decisions_run",
    "idx_decisions_at",
    "idx_events_type",
    "idx_events_subject",
    "idx_events_run",
    "idx_events_at",
  ]) {
    assert.ok(indexes.includes(index), `missing index ${index}`);
  }

  const triggers = objectNames("trigger");
  for (const trigger of ["events_append_only_update", "events_append_only_delete"]) {
    assert.ok(triggers.includes(trigger), `missing trigger ${trigger}`);
  }
});

test("SQLite refuses a decision with an unknown gate", () => {
  freshState("unknown-gate");
  migrationsmod.migrate();

  const insert = dbmod.db().prepare(
    `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, gate)
     VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?)`,
  );

  assert.throws(
    () =>
      insert.run(
        "2026-12-04T00:00:00Z",
        "music",
        "artist",
        "mbid-1",
        "search",
        "rejected",
        "not_a_gate",
      ),
    /FOREIGN KEY constraint failed/i,
  );
});

test("SQLite refuses a rejected decision without a gate and a non-rejected one with a gate", () => {
  freshState("gate-required");
  migrationsmod.migrate();

  const insert = dbmod.db().prepare(
    `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, gate)
     VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?)`,
  );

  assert.throws(
    () =>
      insert.run(
        "2026-12-04T00:00:00Z",
        "music",
        "artist",
        "mbid-1",
        "search",
        "rejected",
        null,
      ),
    /CHECK constraint failed/i,
  );

  assert.throws(
    () =>
      insert.run(
        "2026-12-04T00:00:00Z",
        "music",
        "artist",
        "mbid-1",
        "search",
        "published",
        "already_owned",
      ),
    /CHECK constraint failed/i,
  );
});

test("the baseline schema carries reasons_json and refuses a non-array", () => {
  freshState("reasons-column");
  migrationsmod.migrate();

  const columns = dbmod.db().prepare("PRAGMA table_info(decisions)").all() as {
    name: string;
  }[];
  assert.ok(columns.some((column) => column.name === "reasons_json"));

  const insert = dbmod.db().prepare(
    `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, gate, reasons_json)
     VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?, ?)`,
  );
  assert.throws(
    () =>
      insert.run(
        "2026-12-04T00:00:00Z",
        "music",
        "release",
        "mbid-1",
        "search",
        "rejected",
        "identity",
        "{}",
      ),
    /CHECK constraint failed/i,
  );
  insert.run(
    "2026-12-04T00:00:00Z",
    "music",
    "release",
    "mbid-2",
    "search",
    "rejected",
    "identity",
    "[]",
  );
});



test("the newest schema accepts every current vocabulary value and refuses an unknown one", async () => {
  freshState("vocabulary");
  migrationsmod.migrate();
  const domain = await import("../src/domain.js");

  const insert = dbmod.db().prepare(
    `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, gate, reasons_json)
     VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?, ?)`,
  );
  const at = "2026-12-04T00:00:00Z";
  let sequence = 0;

  for (const mediaType of domain.MEDIA_TYPES) {
    insert.run(at, mediaType, "subject", `media-${sequence++}`, "search", "approved", null, null);
  }
  for (const action of domain.ACTIONS) {
    insert.run(at, "music", "subject", `action-${sequence++}`, action, "approved", null, null);
  }
  for (const gate of domain.GATES) {
    insert.run(
      at,
      "music",
      "subject",
      `gate-${sequence++}`,
      "grab",
      "rejected",
      gate,
      JSON.stringify([{ code: gate, severity: "reject", message: "probe", source: "test" }]),
    );
  }
  for (const outcome of domain.OUTCOMES) {
    const gateless =
      outcome === "approved" || outcome === "published" || outcome === "below_floor";
    insert.run(
      at,
      "music",
      "subject",
      `outcome-${sequence++}`,
      "grab",
      outcome,
      gateless ? null : "identity",
      null,
    );
  }

  assert.throws(
    () =>
      insert.run(
        at,
        "music",
        "subject",
        `unknown-${sequence++}`,
        "grab",
        "rejected",
        "not_a_gate",
        null,
      ),
    /FOREIGN KEY constraint failed/i,
  );
});

test("loadMigrations reads NNNN-name.sql files and rejects a naming or numbering error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-migrations-dir-"));
  dirs.push(dir);

  fs.writeFileSync(path.join(dir, "0001-one.sql"), "CREATE TABLE one (id INTEGER);");
  assert.deepEqual(
    migrationsmod.loadMigrations(dir).map((migration) => [migration.version, migration.name]),
    [[1, "one"]],
  );

  fs.writeFileSync(path.join(dir, "bad.sql"), "SELECT 1;");
  assert.throws(() => migrationsmod.loadMigrations(dir), /expected NNNN-name\.sql/);
  fs.rmSync(path.join(dir, "bad.sql"));

  fs.rmSync(path.join(dir, "0001-one.sql"));
  fs.writeFileSync(path.join(dir, "0002-two.sql"), "SELECT 1;");
  assert.throws(() => migrationsmod.loadMigrations(dir), /contiguous/);
});

test("the baseline schema carries quality_json and refuses a non-object", () => {
  freshState("quality-column");
  migrationsmod.migrate();

  const columns = dbmod.db().prepare("PRAGMA table_info(decisions)").all() as {
    name: string;
  }[];
  assert.ok(columns.some((column) => column.name === "quality_json"));

  assert.throws(
    () =>
      dbmod
        .db()
        .prepare(
          `INSERT INTO decisions (at_ms, media_type, subject_kind, subject_id, action, outcome, quality_json)
           VALUES (epoch_ms(?), ?, ?, ?, ?, ?, ?)`,
        )
        .run("2026-12-04T00:00:00Z", "tv", "episode", "e1", "grab", "approved", "[]"),
    /CHECK constraint failed/i,
  );
});

test("the baseline schema gives grabs a decision link with a foreign key", () => {
  freshState("grab-decision");
  migrationsmod.migrate();

  const columns = dbmod.db().prepare("PRAGMA table_info(grabs)").all() as { name: string }[];
  assert.ok(columns.some((column) => column.name === "decision_id"));
  assert.ok(columns.some((column) => column.name === "title"));
  assert.ok(objectNames("index").includes("idx_grabs_decision"));

  dbmod
    .db()
    .prepare(
      `INSERT INTO grabs (id, release_id, state, last_seen_at_ms, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run("grab-1", "release-1", "sent", 1_000, 1_000, 1_000);

  const row = dbmod
    .db()
    .prepare("SELECT id, decision_id FROM grabs WHERE id = ?")
    .get("grab-1") as { id: string; decision_id: number | null };
  assert.deepEqual({ ...row }, { id: "grab-1", decision_id: null });

  dbmod
    .db()
    .prepare(
      `INSERT INTO decisions (id, at_ms, media_type, subject_kind, subject_id, action, outcome)
       VALUES (?, epoch_ms(?), ?, ?, ?, ?, ?)`,
    )
    .run(21, "2026-12-04T00:00:00Z", "music", "release", "release-1", "grab", "approved");
  dbmod.db().prepare("UPDATE grabs SET decision_id = ? WHERE id = ?").run(21, "grab-1");

  assert.throws(
    () => dbmod.db().prepare("UPDATE grabs SET decision_id = ? WHERE id = ?").run(999, "grab-1"),
    /FOREIGN KEY constraint failed/i,
    "the link is a reference to decisions(id)",
  );
});



test("the baseline schema carries outside_matches and its wanted index", () => {
  freshState("outside-matches");
  migrationsmod.migrate();

  assert.ok(objectNames("table").includes("outside_matches"));
  assert.ok(objectNames("index").includes("idx_outside_matches_wanted"));
});

test("the baseline schema creates recovery_actions and refuses an unknown action", () => {
  freshState("recovery");
  migrationsmod.migrate();

  assert.ok(objectNames("table").includes("recovery_actions"));
  assert.ok(objectNames("index").includes("idx_recovery_actions_at"));
  assert.throws(
    () =>
      dbmod
        .db()
        .prepare(
          `INSERT INTO recovery_actions (at_ms, actor, action, kind, item_id, outcome)
           VALUES (epoch_ms('2026-12-14T00:00:00Z'), 'test', 'delete', 'import-hold', 'x', 'pruned')`,
        )
        .run(),
    /CHECK constraint failed/i,
  );
});



test("the baseline schema stores favourite candidates with evidence and cascades deletes", () => {
  freshState("taste-candidates");
  migrationsmod.migrate();
  const mbid = "00000000-0000-0000-0000-000000000001";

  const inserted = dbmod
    .db()
    .prepare(
      `INSERT INTO taste_candidates
         (source, instance_id, media_type, subject_kind, provider, subject_id, name,
          disambiguation, status, reason, created_at_ms, updated_at_ms, decided_at_ms, decided_by)
       VALUES ('jellyfin', 'jf-1', 'music', 'artist', 'musicbrainz', ?, 'Test Artist',
               NULL, 'pending', NULL, epoch_ms('2026-12-13T00:00:00Z'), epoch_ms('2026-12-13T00:00:00Z'), NULL, NULL)`,
    )
    .run(mbid);
  const candidateId = Number(inserted.lastInsertRowid);
  dbmod
    .db()
    .prepare(
      `INSERT INTO taste_candidate_evidence
         (candidate_id, user_id, item_id, item_type, item_name, album_name, observed_at_ms)
       VALUES (?, 'user-1', 'track-1', 'track', 'Test Track', 'Test Album',
               epoch_ms('2026-12-13T00:00:00Z'))`,
    )
    .run(candidateId);

  const row = dbmod
    .db()
    .prepare(
      `SELECT id, media_type, subject_kind, provider, subject_id, name
       FROM taste_candidates WHERE id = ?`,
    )
    .get(candidateId) as Record<string, unknown>;
  assert.deepEqual({ ...row }, {
    id: candidateId,
    media_type: "music",
    subject_kind: "artist",
    provider: "musicbrainz",
    subject_id: mbid,
    name: "Test Artist",
  });

  const evidence = dbmod
    .db()
    .prepare(
      `SELECT item_type, item_name FROM taste_candidate_evidence WHERE candidate_id = ?`,
    )
    .all(candidateId) as Record<string, unknown>[];
  assert.deepEqual(evidence.map((entry) => ({ ...entry })), [
    { item_type: "track", item_name: "Test Track" },
  ]);

  const movie = dbmod
    .db()
    .prepare(
      `INSERT INTO taste_candidates
         (source, instance_id, media_type, subject_kind, provider, subject_id, name,
          disambiguation, status, reason, created_at_ms, updated_at_ms, decided_at_ms, decided_by)
       VALUES ('jellyfin', 'jf-1', 'movie', 'movie', 'tmdb', '81234', 'Test Movie',
               NULL, 'pending', NULL, epoch_ms('2026-12-14T00:00:00Z'), epoch_ms('2026-12-14T00:00:00Z'), NULL, NULL)`,
    )
    .run();
  const movieId = Number(movie.lastInsertRowid);
  dbmod
    .db()
    .prepare(
      `INSERT INTO taste_candidate_evidence
         (candidate_id, user_id, item_id, item_type, item_name, album_name, observed_at_ms)
       VALUES (?, 'user-1', 'movie-1', 'movie', 'Test Movie', NULL, epoch_ms('2026-12-14T00:00:00Z'))`,
    )
    .run(movieId);

  assert.throws(
    () =>
      dbmod
        .db()
        .prepare(
          `INSERT INTO taste_candidates
             (source, instance_id, media_type, subject_kind, provider, subject_id, name,
              disambiguation, status, reason, created_at_ms, updated_at_ms, decided_at_ms, decided_by)
           VALUES ('jellyfin', 'jf-1', 'movie', 'movie', 'tmdb', '81234', 'Duplicate key',
                   NULL, 'pending', NULL, epoch_ms('2026-12-14T00:00:00Z'), epoch_ms('2026-12-14T00:00:00Z'), NULL, NULL)`,
        )
        .run(),
    /UNIQUE constraint failed/i,
  );

  dbmod.db().prepare("DELETE FROM taste_candidates WHERE id = ?").run(movieId);
  const remaining = dbmod
    .db()
    .prepare("SELECT count(*) AS count FROM taste_candidate_evidence WHERE candidate_id = ?")
    .get(movieId) as { count: number };
  assert.equal(Number(remaining.count), 0, "the evidence foreign key still cascades");
});
