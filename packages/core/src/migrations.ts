/**
 * Numbered migrations loaded from `migrations/*.sql`.
 *
 * SQL lives in files, not in this module: a migration is immutable history, so
 * the useful diff between two releases is the diff of a `.sql` file. This
 * runner owns ordering, the pre-migration backup, the transaction and the
 * `user_version` stamp; the SQL owns the schema.
 *
 * The directory resolves to the package root from both `src/` (tsx tests) and
 * `dist/` (build output), because both sit one level below it.
 */

import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "./config/index.js";
import {
  APPLICATION_ID, checkApplication, db, dbPath, registerDatabaseFunctions,
  snapshotDatabase, txWith, userVersion, type DatabaseSync,
} from "./db.js";
// The stderr logger, never the root: before the first migration there is no
// `logs` table, so a database sink would fail on every line it tried to write.
import { stderrLogger } from "./logs/root.js";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const FILENAME = /^(\d{4})-([a-z0-9]+(?:-[a-z0-9]+)*)\.sql$/;

export function migrationsDir(): string {
  return fileURLToPath(new URL("../migrations/", import.meta.url));
}

function assertContiguous(migrations: readonly Migration[]): void {
  let expected = 1;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      throw new Error(
        `invalid migration version ${migration.version}: versions must be positive integers`,
      );
    }
    if (migration.version !== expected) {
      throw new Error(
        `invalid migration list: expected version ${expected}, found ${migration.version}; ` +
          `migrations must be contiguous from 1, unique and ascending`,
      );
    }
    expected += 1;
  }
}

export function loadMigrations(directory: string = migrationsDir()): Migration[] {
  if (!fs.existsSync(directory)) {
    throw new Error(`migrations directory not found: ${directory}`);
  }

  const files = fs
    .readdirSync(directory)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  const migrations = files.map((file) => {
    const match = FILENAME.exec(file);
    if (!match) {
      throw new Error(`invalid migration filename "${file}": expected NNNN-name.sql`);
    }
    const sql = fs.readFileSync(path.join(directory, file), "utf8").trim();
    if (sql.length === 0) throw new Error(`migration ${file} is empty`);
    // `FILENAME` has one capture for the number and one for the slug, and the
    // throw above means both matched; the fallbacks keep that a fact rather than
    // an assertion.
    return {
      version: Number(match[1] ?? "0"),
      name: (match[2] ?? "").replaceAll("-", " "),
      sql,
    };
  });

  assertContiguous(migrations);
  return migrations;
}

export const MIGRATIONS: readonly Migration[] = loadMigrations();

export const LATEST_VERSION =
  MIGRATIONS.length === 0 ? 0 : Math.max(...MIGRATIONS.map((migration) => migration.version));

function skipMigrations(): boolean {
  return (
    process.env.OVERTURE_SKIP_MIGRATIONS === "1" ||
    process.env.FREEBOOTARR_SKIP_MIGRATIONS === "1"
  );
}

function checksum(migration: Migration): string {
  return createHash("sha256").update(migration.sql.replaceAll("\r\n", "\n")).digest("hex");
}

export function verifyMigrationHistory(database: DatabaseSync, migrations = MIGRATIONS): void {
  const version = userVersion(database);
  checkApplication(database, version === 0);
  if (version === 0) return;
  const rows = database.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all();
  if (rows.length !== version) throw new Error("migration history disagrees with user_version");
  for (const [i, row] of rows.entries()) {
    const migration = migrations[i];
    if (!migration || row.version !== migration.version || row.name !== migration.name ||
        row.checksum !== checksum(migration)) {
      throw new Error(`migration history mismatch at v${i + 1}; refusing to run`);
    }
  }
}

export function checkIntegrity(database: DatabaseSync): void {
  if (database.prepare("PRAGMA foreign_key_check").get()) throw new Error("database foreign key check failed");
  if (database.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
    throw new Error("database integrity check failed");
  }
}

export function applyMigrations(
  database: DatabaseSync,
  migrations: readonly Migration[],
  fromVersion: number,
): number {
  assertContiguous(migrations);

  registerDatabaseFunctions(database);
  if (fromVersion !== userVersion(database)) throw new Error("migration start version does not match the database");
  verifyMigrationHistory(database, migrations);
  return txWith(database, (connection) => {
    if (fromVersion === 0) {
      connection.exec(`PRAGMA application_id = ${APPLICATION_ID};
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY CHECK (version > 0),
          name TEXT NOT NULL,
          checksum TEXT NOT NULL CHECK (length(checksum) = 64),
          applied_at_ms INTEGER NOT NULL
        ) STRICT`);
    }
    for (const migration of migrations) {
      if (migration.version <= fromVersion) continue;
      connection.exec(migration.sql);
      connection.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?, ?)")
        .run(migration.version, migration.name, checksum(migration), Date.now());
      connection.exec(`PRAGMA user_version = ${migration.version}`);
    }
    verifyMigrationHistory(connection, migrations);
    checkIntegrity(connection);
    return userVersion(connection);
  });
}

function backupBeforeMigration(file: string, version: number): void {
  const backup = `${file}.bak-v${version}`;
  const temporary = `${backup}.${randomUUID()}`;
  try {
    snapshotDatabase(temporary);
    fs.renameSync(temporary, backup);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function rotateMigrationBackups(file: string): void {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.bak-v`;
  const copies = fs.readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.startsWith(prefix) && /^\d+$/.test(item.name.slice(prefix.length)))
    .sort((a, b) => Number(b.name.slice(prefix.length)) - Number(a.name.slice(prefix.length)));
  for (const copy of copies.slice(CONFIG.backup.migrationCopies.default)) fs.unlinkSync(path.join(dir, copy.name));
}

export function migrate(options: { force?: boolean } = {}): { from: number; to: number } {
  const log = stderrLogger("migrations");
  const database = db();
  const from = userVersion(database);
  if (from > LATEST_VERSION) {
    throw new Error(
      `database schema is v${from}, newer than this build's v${LATEST_VERSION}; ` +
        `refusing to run because it may carry migrations this build does not know`,
    );
  }
  if (from === LATEST_VERSION) {
    verifyMigrationHistory(database);
    log.info("migrations already current", { version: from });
    return { from, to: from };
  }

  if (skipMigrations() && !options.force) {
    log.warn("migrations refused because the skip switch is set", {
      from,
      to: LATEST_VERSION,
    });
    throw new Error(
      `database schema is v${from} but v${LATEST_VERSION} is required; migrations are skipped ` +
        `(OVERTURE_SKIP_MIGRATIONS=1). Unset the variable or migrate deliberately with force.`,
    );
  }

  const file = dbPath();
  verifyMigrationHistory(database);
  backupBeforeMigration(file, from);

  try {
    applyMigrations(database, MIGRATIONS, from);
  } catch (error) {
    log.logError(error, "migration failed, database left at the previous version", { from });
    throw error;
  }

  const to = userVersion(database);
  rotateMigrationBackups(file);
  database.exec("PRAGMA optimize");
  log.info("migrations applied", { from, to });
  return { from, to };
}
