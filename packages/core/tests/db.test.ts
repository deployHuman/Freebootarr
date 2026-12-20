import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const bootstrapDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-db-"));
process.env.OVERTURE_STATE_DIR = bootstrapDir;
const dirs: string[] = [bootstrapDir];

type DbModule = typeof import("../src/db.js");

let dbmod: DbModule;

before(async () => {
  dbmod = await import("../src/db.js");
  dbmod.db().exec("CREATE TABLE IF NOT EXISTS probe (value TEXT NOT NULL)");
});

after(() => {
  dbmod?.closeDb();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function srcDir(): string {
  const local = path.resolve(process.cwd(), "src");
  if (fs.existsSync(path.join(local, "db.ts"))) return local;
  return path.resolve(process.cwd(), "packages/core/src");
}

test("db() applies WAL, busy_timeout, foreign_keys and synchronous", () => {
  const database = dbmod.db();

  const journal = database.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
  assert.equal(journal.journal_mode, "wal");

  const busy = database.prepare("PRAGMA busy_timeout").get() as { timeout: number };
  assert.equal(busy.timeout, 5000);

  const foreignKeys = database.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
  assert.equal(foreignKeys.foreign_keys, 1);

  const synchronous = database.prepare("PRAGMA synchronous").get() as { synchronous: number };
  assert.equal(synchronous.synchronous, 1);
});

test("db() returns one process-wide connection", () => {
  assert.equal(dbmod.db(), dbmod.db());
});

test("tx commits when the callback succeeds", () => {
  dbmod.tx((database) => {
    database.prepare("INSERT INTO probe (value) VALUES (?)").run("committed");
  });

  const row = dbmod.db().prepare("SELECT value FROM probe WHERE value = ?").get("committed");
  assert.ok(row, "committed row should be visible");
});

test("tx rolls back when the callback throws", () => {
  assert.throws(
    () => {
      dbmod.tx((database) => {
        database.prepare("INSERT INTO probe (value) VALUES (?)").run("rolled-back");
        throw new Error("boom");
      });
    },
    /boom/,
  );

  const row = dbmod.db().prepare("SELECT value FROM probe WHERE value = ?").get("rolled-back");
  assert.equal(row, undefined, "rolled-back row must not be visible");
});

test("nested tx keeps outer work while rolling back the inner savepoint", () => {
  dbmod.tx((database) => {
    database.prepare("INSERT INTO probe (value) VALUES (?)").run("outer");

    assert.throws(() => {
      dbmod.tx((inner) => {
        inner.prepare("INSERT INTO probe (value) VALUES (?)").run("inner");
        throw new Error("inner-boom");
      });
    }, /inner-boom/);

    database.prepare("INSERT INTO probe (value) VALUES (?)").run("after-inner");
  });

  const rows = dbmod
    .db()
    .prepare("SELECT value FROM probe WHERE value IN ('outer', 'inner', 'after-inner') ORDER BY value")
    .all() as { value: string }[];

  assert.deepEqual(
    rows.map((row) => row.value),
    ["after-inner", "outer"],
  );
});

test("only db.ts imports node:sqlite or constructs DatabaseSync", () => {
  const directory = srcDir();
  const files = fs.readdirSync(directory).filter((name) => name.endsWith(".ts"));
  assert.ok(files.includes("db.ts"), "db.ts should live in src/");

  // Match import/construction syntax rather than the bare module name, so
  // prose like "the `node:sqlite` handle stays behind db()" is not flagged.
  const nodeSqliteImport =
    /\bfrom\s*["']node:sqlite["']|\brequire\s*\(\s*["']node:sqlite["']\s*\)|\bimport\s*\(\s*["']node:sqlite["']\s*\)|\bimport\s*["']node:sqlite["']/;
  const databaseSyncConstruction = /\bnew\s+DatabaseSync\b/;

  for (const name of files) {
    if (name === "db.ts") continue;
    const source = fs.readFileSync(path.join(directory, name), "utf8");
    assert.doesNotMatch(source, nodeSqliteImport, `${name} must not import node:sqlite`);
    assert.doesNotMatch(source, databaseSyncConstruction, `${name} must not construct DatabaseSync`);
  }
});
