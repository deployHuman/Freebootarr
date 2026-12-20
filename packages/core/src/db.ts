/**
 * The process-wide SQLite connection.
 *
 * SQLite modifies a database file in place, so a second writer — another
 * process across a different uid — can corrupt it. Everything else in `src/`
 * goes through these helpers; this is the only module allowed to import
 * `node:sqlite`.
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isMediaType } from "./domain.js";
import { catalogKeyOf } from "./library/catalog.js";
import { artworkDir, dbPath, stateDir } from "./paths.js";

export type { DatabaseSync } from "node:sqlite";

let singleton: DatabaseSync | null = null;

/** Transaction nesting depth per connection, so independent connections do not confuse each other. */
const depths = new WeakMap<DatabaseSync, number>();

// The location of the state directory is `paths.ts`'s, not this module's: six
// callers need the path and never the connection, and while it lived here they
// all imported the one module that opens the writer. Re-exported so no caller
// changes, and so `stateDir()` keeps working from either import.
export { dbPath, stateDir, artworkDir };

export const APPLICATION_ID = 0x46424152; // FBAR

export function registerDatabaseFunctions(database: DatabaseSync): void {
  database.function("epoch_ms", { deterministic: true }, (value) => {
    if (value === null) return null;
    if (typeof value === "string") {
      const date = value.slice(0, 10);
      if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value) ||
          !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
        throw new TypeError("expected an ISO timestamp with a timezone or a calendar date");
      }
    }
    const ms = typeof value === "string" ? Date.parse(value) : value;
    if (typeof ms !== "number" || !Number.isSafeInteger(ms)) {
      throw new TypeError("expected an ISO timestamp or integer Unix milliseconds");
    }
    return ms;
  });
  database.function("mtime_ns", { deterministic: true }, (value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError("invalid file mtime");
    // Multiplying the entire epoch by a million would exceed Number's precision.
    const whole = Math.trunc(value);
    const ns = BigInt(whole) * 1_000_000n + BigInt(Math.round((value - whole) * 1_000_000));
    if (BigInt.asIntN(64, ns) !== ns) throw new RangeError("file mtime exceeds SQLite integer range");
    return ns;
  });
  database.function("catalog_key_of", { deterministic: true }, (media, kind, id) => {
    if (media === null || kind === null || id === null) return null;
    if (!isMediaType(media) || typeof kind !== "string" || typeof id !== "string") {
      throw new TypeError("invalid catalog identity");
    }
    return catalogKeyOf(media, kind, id);
  });
}

export function checkApplication(database: DatabaseSync, allowEmpty = false): void {
  const id = database.prepare("PRAGMA application_id").get()?.application_id;
  if (id === APPLICATION_ID && userVersion(database) > 0) return;
  if (allowEmpty && id === 0 && userVersion(database) === 0 &&
      !database.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) return;
  throw new Error("Not a Freebootarr production database. Convert a copy of the development database or start with a new state directory.");
}

function configure(database: DatabaseSync, file: string): void {
  registerDatabaseFunctions(database);
  checkApplication(database, true);
  for (const name of [file, `${file}-wal`, `${file}-shm`]) {
    if (fs.existsSync(name) && (fs.statSync(name).mode & 0o777) !== 0o600) fs.chmodSync(name, 0o600);
  }
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA recursive_triggers = ON");
  database.exec("PRAGMA synchronous = NORMAL");
}

export function db(): DatabaseSync {
  if (singleton) return singleton;

  const file = dbPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, "wx", 0o600));
  const database = new DatabaseSync(file);
  try {
    configure(database, file);
  } catch (error) {
    database.close();
    throw error;
  }

  singleton = database;
  return database;
}

export function closeDb(): void {
  if (!singleton) return;
  const database = singleton;
  singleton = null;
  try {
    database.exec("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    database.close();
  }
}

export function userVersion(database: DatabaseSync = db()): number {
  const row = database.prepare("PRAGMA user_version").get() as
    | { user_version: number }
    | undefined;
  return row?.user_version ?? 0;
}

/**
 * Write one consistent SQLite copy for a state backup and return its schema
 * version. `VACUUM INTO` snapshots through the process connection; a live
 * database file is never copied with its WAL/SHM sidecars.
 */
export function snapshotDatabase(destination: string): number {
  const database = db();
  const schema = userVersion(database);
  fs.closeSync(fs.openSync(destination, "wx", 0o600));
  database.prepare("VACUUM INTO ?").run(destination);
  return schema;
}

/**
 * Validate a staged backup database with a read-only connection before it can
 * replace state. This never opens a second writer.
 */
export function inspectDatabaseSnapshot(file: string, verify?: (database: DatabaseSync) => void): number {
  let database: DatabaseSync | null = null;
  try {
    database = new DatabaseSync(file, { readOnly: true });
    registerDatabaseFunctions(database);
    checkApplication(database);
    verify?.(database);
    const row = database.prepare("PRAGMA user_version").get() as
      | { user_version?: unknown }
      | undefined;
    const version = Number(row?.user_version ?? 0);
    if (!Number.isInteger(version) || version < 0) throw new Error("user_version is not an integer");
    const check = database.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const value = check === undefined ? null : Object.values(check)[0];
    if (value !== "ok") throw new Error("PRAGMA quick_check did not return ok");
    if (database.prepare("PRAGMA foreign_key_check").get()) throw new Error("backup has foreign key violations");
    return version;
  } finally {
    database?.close();
  }
}

/**
 * Run `fn` inside a transaction on an explicit connection.
 *
 * Nested calls use savepoints: an inner failure rolls back only the inner
 * work, so callers can catch it and let the outer transaction commit.
 */
export function txWith<T>(
  database: DatabaseSync,
  fn: (database: DatabaseSync) => T,
): T {
  const depth = depths.get(database) ?? 0;
  if (depth === 0) database.exec("BEGIN IMMEDIATE");
  else database.exec(`SAVEPOINT freebootarr_tx_${depth}`);

  depths.set(database, depth + 1);
  try {
    const result = fn(database);
    depths.set(database, depth);
    if (depth === 0) database.exec("COMMIT");
    else database.exec(`RELEASE freebootarr_tx_${depth}`);
    return result;
  } catch (error) {
    depths.set(database, depth);
    try {
      if (depth === 0) {
        database.exec("ROLLBACK");
      } else {
        database.exec(`ROLLBACK TO freebootarr_tx_${depth}`);
        database.exec(`RELEASE freebootarr_tx_${depth}`);
      }
    } catch {
      // The callback's failure is the one worth surfacing.
    }
    throw error;
  }
}

export function tx<T>(fn: (database: DatabaseSync) => T): T {
  return txWith(db(), fn);
}
