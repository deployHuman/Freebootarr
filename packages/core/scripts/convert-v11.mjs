/**
 * One-time development cutover. Only operate on a cold state copy; the server
 * never runs this code. Build core first. No output is published on failure.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { collectState } from "../dist/backup/state/collect.js";
import { closeDb, db, tx } from "../dist/db.js";
import { checkIntegrity, migrate, verifyMigrationHistory } from "../dist/migrations.js";
import { defaultSecretStore, inspectSecrets, sealPendingSettings } from "../dist/secrets/index.js";

const { values: { apply }, positionals } = parseArgs({
  options: { apply: { type: "boolean", default: false } },
  allowPositionals: true,
});
if (positionals.length !== 2) throw new Error("Usage: convert-v11.mjs OLD_STATE_COPY NEW_STATE [--apply]");
const source = fs.realpathSync(positionals[0]);
const parent = fs.realpathSync(path.dirname(positionals[1]));
const destination = path.join(parent, path.basename(positionals[1]));
const original = path.join(source, "app.db");
if (source === parent || parent.startsWith(source + path.sep) || fs.existsSync(destination)) {
  throw new Error("Choose a new destination outside the source state directory");
}
if (!fs.lstatSync(original).isFile() || ["-wal", "-journal"].some(suffix =>
  fs.existsSync(original + suffix) && fs.statSync(original + suffix).size !== 0)) {
  throw new Error("Supply a cold, checkpointed copy of the state directory with a regular app.db");
}

process.umask(0o077);
const staging = fs.mkdtempSync(path.join(parent, ".freebootarr-conversion-"));
process.env.OVERTURE_STATE_DIR = staging;
process.env.OVERTURE_DB = path.join(staging, "app.db");
const scratch = path.join(staging, ".freebootarr-v11.db");

// The projection is disposable. Rebuilding it also invalidates the old wanted
// revision. Use only identifiers from the newly created, trusted schema.
const derived = new Set(["schema_migrations", "subjects", "decision_gates", "download_states",
  "metadata_write_kinds", "catalog_state", "catalog_titles"]);

const partialLogSubject = "(subject_kind IS NULL) <> (subject_id IS NULL)";
const logSubjectPath = "CASE WHEN subject_kind IS NOT NULL THEN '$.subjectKind' ELSE '$.subjectId' END";

function copyTable(database, table) {
  const legacy = new Set(database.prepare(`PRAGMA legacy.table_info(${table})`).all().map(row => row.name));
  const columns = database.prepare(`PRAGMA main.table_info(${table})`).all().map(row => row.name);
  const used = new Set();
  const expressions = columns.map(column => {
    if (table === "subtitle_runs" && column === "state") return "CASE WHEN finished_at IS NULL THEN 'running' ELSE 'done' END";
    if (table === "subtitle_runs" && column === "reason") return "NULL";
    const previous = column === "mtime_ns" ? "mtime_ms" : legacy.has(column) ? column : column.replace(/_ms$/, "");
    if (!legacy.has(previous)) throw new Error(`Missing v11 column for ${table}.${column}`);
    used.add(previous);
    if (table === "logs") {
      if (column === "subject_kind" || column === "subject_id") {
        return `CASE WHEN ${partialLogSubject} THEN NULL ELSE ${column} END`;
      }
      if (column === "context_json") {
        // Like the live log sink, keep incomplete subjects in the context, not the indexed pair.
        return `CASE WHEN ${partialLogSubject}
          THEN json_insert(coalesce(context_json, '{}'), ${logSubjectPath}, coalesce(subject_kind, subject_id))
          ELSE context_json END`;
      }
    }
    if (table === "send_intents" && column === "link") return "seal_link(id, link)";
    if (table === "imports" && column === "state") return "CASE WHEN state = 'committed' THEN 'placed' ELSE state END";
    if (column === "mtime_ns") return "mtime_ns(mtime_ms)";
    return previous === column ? column : `epoch_ms(${previous})`;
  });
  if (used.size !== legacy.size) throw new Error(`Unexpected v11 columns in ${table}`);
  if (table === "logs" && database.prepare(`SELECT 1 FROM legacy.logs WHERE ${partialLogSubject}
    AND json_type(context_json, ${logSubjectPath}) IS NOT NULL
    AND json_extract(context_json, ${logSubjectPath}) IS NOT coalesce(subject_kind, subject_id)
    LIMIT 1`).get()) {
    throw new Error("Partial log subject conflicts with its existing context");
  }
  const count = database.prepare(`SELECT count(*) AS n FROM legacy.${table}`).get().n;
  database.exec(`INSERT INTO main.${table} (${columns.join(",")})
    SELECT ${expressions.join(",")} FROM legacy.${table} ORDER BY rowid`);
  if (database.prepare(`SELECT count(*) AS n FROM main.${table}`).get().n !== count) {
    throw new Error(`Row count mismatch in ${table}`);
  }
  return count;
}

function convert() {
  const state = collectState(source, staging, original, path.join(source, "artwork"));
  if (state.omitted.some(entry => entry.endsWith("(symlink)") || entry.endsWith("(not a regular file)"))) {
    throw new Error("Supply a state copy with regular files only; external links cannot be migrated");
  }
  fs.copyFileSync(original, scratch, fs.constants.COPYFILE_EXCL);
  migrate();
  const database = db();
  database.prepare("ATTACH DATABASE ? AS legacy").run(scratch);
  if (database.prepare("PRAGMA legacy.user_version").get().user_version !== 11 ||
      database.prepare("PRAGMA legacy.application_id").get().application_id !== 0) {
    throw new Error("Only a Freebootarr development v11 snapshot can be converted");
  }
  if (database.prepare("PRAGMA legacy.integrity_check").get().integrity_check !== "ok" ||
      database.prepare("PRAGMA legacy.foreign_key_check").get()) throw new Error("Invalid source database");
  const store = defaultSecretStore();
  if (store.keyring.currentIfPresent() === null) {
    throw new Error("Supply the original key file or environment key before converting");
  }
  database.function("seal_link", { directOnly: true }, (id, link) => store.seal("intent", id, link));
  const tables = database.prepare(`SELECT name FROM main.sqlite_schema
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid`).all()
    .map(row => row.name).filter(name => !derived.has(name));
  const expected = new Set([...tables, "catalog_state", "catalog_titles"]);
  const old = database.prepare(`SELECT name FROM legacy.sqlite_schema
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all();
  if (old.length !== expected.size || old.some(row => !expected.has(row.name))) {
    throw new Error("Source tables differ from Freebootarr v11; refusing a partial conversion");
  }
  const counts = tx(() => {
    database.exec("PRAGMA defer_foreign_keys = ON; DELETE FROM main.notification_cursor");
    const copied = {};
    for (const table of tables) {
      try {
        copied[table] = copyTable(database, table);
      } catch (cause) {
        throw new Error(`Conversion failed in ${table}; no output published`, { cause });
      }
    }
    if (copied.notification_cursor !== 1) throw new Error("Missing notification cursor");
    database.exec(`UPDATE main.imports SET state = 'committed'
        WHERE id IN (SELECT id FROM legacy.imports WHERE state = 'committed');
      INSERT INTO main.sqlite_sequence(name, seq)
        SELECT 'events', 0 WHERE NOT EXISTS (SELECT 1 FROM main.sqlite_sequence WHERE name = 'events');
      UPDATE main.sqlite_sequence SET seq = max(seq, (SELECT last_event_id FROM main.notification_cursor))
        WHERE name = 'events'`);
    sealPendingSettings();
    const report = inspectSecrets();
    if (report.problem || report.coverage.unreadable || report.coverage.plaintext) {
      throw new Error("Secret verification failed; check the original key source and archived keys");
    }
    verifyMigrationHistory(database);
    checkIntegrity(database);
    return copied;
  });
  database.exec("DETACH DATABASE legacy");
  closeDb();
  for (const suffix of ["", "-shm", "-wal", "-journal"]) fs.rmSync(scratch + suffix, { force: true });
  return { applied: apply, counts, copiedFiles: state.files.length, omittedFiles: state.omitted.length };
}

let published = false;
try {
  const result = convert();
  if (apply) {
    if (fs.existsSync(destination)) throw new Error("Destination already exists");
    fs.renameSync(staging, destination);
    published = true;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally {
  closeDb();
  if (!published) fs.rmSync(staging, { recursive: true, force: true });
}
