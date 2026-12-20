import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LogLevel, LogRecord, Logger } from "../src/logs/index.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-logwiring-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_LOG_FILE;
delete process.env.FREEBOOTARR_LOG_LEVEL;

const dirs: string[] = [stateDir];
const START = 1_700_000_000_000;

type LogsModule = typeof import("../src/logs/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type DownloadsModule = typeof import("../src/downloads/index.js");
type ClientsModule = typeof import("../src/clients/index.js");
type ImportModule = typeof import("../src/import/index.js");
type SettingsModule = typeof import("../src/settings.js");

let logs: LogsModule;
let dbmod: DbModule;
let migrations: MigrationsModule;
let downloads: DownloadsModule;
let clients: ClientsModule;
let importMod: ImportModule;
let settings: SettingsModule;

before(async () => {
  migrations = await import("../src/migrations.js");
  migrations.migrate();
  dbmod = await import("../src/db.js");
  logs = await import("../src/logs/index.js");
  downloads = await import("../src/downloads/index.js");
  clients = await import("../src/clients/index.js");
  importMod = await import("../src/import/index.js");
  settings = await import("../src/settings.js");
});

after(async () => {
  logs?.resetRootLogger();
  dbmod?.closeDb();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  // Closing the root flushes its sink, so truncate afterwards: every test
  // starts from an empty log table and a fresh root.
  logs.resetRootLogger();
  dbmod.db().exec("DELETE FROM logs");
});

interface Capture {
  readonly logger: Logger;
  readonly records: LogRecord[];
}

function makeCapture(level: LogLevel = "debug"): Capture {
  const records: LogRecord[] = [];
  const sink = {
    write(batch: readonly LogRecord[]): void {
      records.push(...batch);
    },
  };
  const logger = logs.createLogger({
    module: "test.capture",
    level,
    sinks: [sink],
    flushIntervalMs: 0,
  });
  return { logger, records };
}

function countLogs(module?: string): number {
  const statement =
    module === undefined
      ? dbmod.db().prepare("SELECT COUNT(*) AS n FROM logs")
      : dbmod.db().prepare("SELECT COUNT(*) AS n FROM logs WHERE module = ?");
  const row = (
    module === undefined ? statement.get() : statement.get(module)
  ) as unknown as { n: number };
  return Number(row.n);
}

async function withCapturedStderr(run: () => unknown): Promise<string> {
  const original = process.stderr.write.bind(process.stderr);
  let text = "";
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  });
  try {
    await run();
  } finally {
    process.stderr.write = original;
  }
  return text;
}

test("loggerFor gives every module a child of one root and one flush covers both", async () => {
  const registered = logs.registrySize();
  const a = logs.loggerFor("a");
  const b = logs.loggerFor("b");
  assert.equal(logs.registrySize(), registered + 1, "two children share one registered core");
  assert.notEqual(a, b, "each call hands out its own child");
  assert.notEqual(a, logs.NOOP_LOGGER);

  a.info("alpha");
  b.info("beta");
  // One flush, no timer: both records were in the same queue.
  await logs.flushLogs();

  const rows = logs.queryLogs({ limit: 50 });
  const alpha = rows.find((row) => row.message === "alpha");
  const beta = rows.find((row) => row.message === "beta");
  assert.ok(alpha, "the first module's line was written");
  assert.ok(beta, "the second module's line came with the same flush");
  assert.equal(alpha.module, "a");
  assert.equal(beta.module, "b");
  assert.equal(alpha.level, "info");
});

test("NOOP_LOGGER discards everything and a manager built with it writes no rows", async () => {
  assert.doesNotThrow(() => logs.NOOP_LOGGER.info("ignored", { marker: "noop" }));
  assert.doesNotThrow(() => logs.NOOP_LOGGER.logError(new Error("ignored"), "ignored"));
  assert.doesNotThrow(() => logs.NOOP_LOGGER.child("child", { runId: "x" }).warn("ignored"));

  const manager = new downloads.GrabManager({
    clients: [new clients.MemoryClient({ id: "qbit", protocol: "torrent" })],
    store: new downloads.MemoryGrabStore(),
    now: () => START,
    protocolOf: () => "torrent",
    logger: logs.NOOP_LOGGER,
  });

  const record = await manager.grab({ releaseId: "rel-noop", link: "magnet:?xt=urn:btih:noop" });
  assert.equal(record.state, "sent");
  await logs.flushLogs();
  assert.equal(countLogs(), 0);
});

test("a grab logs one info line and a failover logs one warn", async () => {
  const capture = makeCapture();
  const manager = new downloads.GrabManager({
    clients: [new clients.MemoryClient({ id: "qb", protocol: "torrent" })],
    store: new downloads.MemoryGrabStore(),
    now: () => START,
    protocolOf: () => "torrent",
    logger: capture.logger,
  });

  const sent = await manager.grab({ releaseId: "rel-sent", link: "magnet:?xt=urn:btih:sent" });
  assert.equal(sent.state, "sent");
  await logs.flushLogs();

  const sentLines = capture.records.filter((record) => record.message === "grab sent");
  assert.equal(sentLines.length, 1);
  assert.equal(sentLines[0]?.level, "info");
  assert.equal(sentLines[0]?.context?.releaseId, "rel-sent");
  assert.equal(sentLines[0]?.context?.clientId, "qb");
  assert.equal(sentLines[0]?.context?.attempts, 1);

  // A definite refusal on the first client, accepted by the second.
  capture.records.length = 0;
  const refusing = new clients.MemoryClient({ id: "refuser", protocol: "torrent" });
  refusing.failWith("auth", "credentials refused");
  const accepting = new clients.MemoryClient({ id: "accept", protocol: "torrent" });
  const failing = new downloads.GrabManager({
    clients: [refusing, accepting],
    store: new downloads.MemoryGrabStore(),
    now: () => START,
    protocolOf: () => "torrent",
    logger: capture.logger,
  });

  const failedOver = await failing.grab({
    releaseId: "rel-failover",
    link: "magnet:?xt=urn:btih:failover",
  });
  assert.equal(failedOver.state, "sent");
  assert.equal(failedOver.clientId, "accept");
  await logs.flushLogs();

  const refusals = capture.records.filter(
    (record) => record.message === "client refused, trying the next",
  );
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0]?.level, "warn");
  assert.equal(refusals[0]?.context?.clientId, "refuser");
  assert.equal(refusals[0]?.context?.kind, "auth");
  assert.equal(refusals[0]?.context?.attempts, 1);
  assert.equal(
    capture.records.filter((record) => record.message === "grab sent").length,
    1,
  );
});

test("a refused import is one warn naming the count, not one line per file", async () => {
  const bed = path.join(stateDir, "import-bed");
  const download = path.join(bed, "downloads");
  const library = path.join(bed, "library");
  fs.mkdirSync(download, { recursive: true });
  fs.mkdirSync(library, { recursive: true });

  const candidate = (name: string) => {
    const sourcePath = path.join(download, name);
    fs.writeFileSync(sourcePath, "payload");
    return { sourcePath, relativeName: name, sizeBytes: 7 };
  };
  const files = [candidate("one.iso"), candidate("two.iso")];
  const capture = makeCapture();

  const result = await importMod.importFiles(
    {
      downloadRoot: download,
      libraryRoot: library,
      files,
      targetPath: (name) => path.basename(name),
      mode: "apply",
    },
    { logger: capture.logger },
  );
  assert.equal(result.refused.length, 2, "both files were refused at plan time");
  assert.equal(result.placed.length, 0);
  await logs.flushLogs();

  const warned = capture.records.filter((record) => record.message === "files refused");
  assert.equal(warned.length, 1, "one batch line, not one line per file");
  assert.equal(warned[0]?.level, "warn");
  assert.equal(warned[0]?.context?.refused, 2);
  assert.deepEqual(warned[0]?.context?.codes, ["extension-not-allowed"]);
  assert.equal(
    capture.records.filter((record) => record.message === "file refused").length,
    0,
    "a refusal decided at plan time never reaches place()",
  );
});

test("migrate speaks on stderr and never writes to the log table", async () => {
  logs.resetRootLogger();
  dbmod.closeDb();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-logwiring-migrate-"));
  dirs.push(dir);
  process.env.OVERTURE_STATE_DIR = dir;
  try {
    const first = await withCapturedStderr(() => migrations.migrate());
    assert.match(first, /"message":"migrations applied"/);
    assert.equal(countLogs(), 0, "an empty logs table proves the db sink was never used");

    const second = await withCapturedStderr(() => migrations.migrate());
    assert.match(second, /"message":"migrations already current"/);
    assert.equal(countLogs(), 0);

    assert.doesNotThrow(() => migrations.migrate());
  } finally {
    dbmod.closeDb();
    process.env.OVERTURE_STATE_DIR = stateDir;
    logs.resetRootLogger();
  }
});

test("a settings write is one debug line at the development default, and the environment still overrides it", async () => {
  const first = settings.writeSettings([{ key: "min_score", value: 0.42 }], "test:actor");
  assert.equal(first.ok, true);
  await logs.flushLogs();

  const rows = logs.queryLogs({ module: "settings", level: "debug" });
  assert.equal(rows.length, 1, "the development default keeps the debug line");
  assert.equal(rows[0]?.message, "settings written");
  assert.equal(rows[0]?.context?.actor, "test:actor");
  assert.deepEqual(rows[0]?.context?.keys, ["min_score"]);
  assert.equal(rows[0]?.context?.changed, 1);

  // The environment still wins over the stored setting: a level set before the
  // root is built filters the same line out.
  process.env.FREEBOOTARR_LOG_LEVEL = "warn";
  try {
    logs.resetRootLogger();
    const second = settings.writeSettings([{ key: "lookback_days", value: 11 }], "test:actor");
    assert.equal(second.ok, true);
    await logs.flushLogs();

    assert.equal(
      logs.queryLogs({ module: "settings", level: "debug" }).length,
      1,
      "the warned-about line stayed out of the table",
    );
  } finally {
    delete process.env.FREEBOOTARR_LOG_LEVEL;
    logs.resetRootLogger();
  }
});

test("resetRootLogger makes the next loggerFor build a new root", async () => {
  const beforeReset = logs.loggerFor("reset.old");
  beforeReset.info("written before the reset");
  await logs.flushLogs();

  logs.resetRootLogger();

  const afterReset = logs.loggerFor("reset.new");
  assert.notEqual(afterReset, beforeReset);
  afterReset.info("written after the reset");
  await logs.flushLogs();

  // The old root's sinks were closed with it, so a stale child can no longer
  // reach the database even though its queue still accepts lines.
  beforeReset.info("a closed root must not write");
  await logs.flushLogs();

  const messages = logs.queryLogs({ limit: 100 }).map((row) => row.message);
  assert.ok(messages.includes("written before the reset"));
  assert.ok(messages.includes("written after the reset"));
  assert.ok(!messages.includes("a closed root must not write"));
});

test("FREEBOOTARR_LOG_FILE adds a JSONL sink beside the database", async () => {
  const filePath = path.join(stateDir, "logs", "freebootarr.jsonl");
  process.env.FREEBOOTARR_LOG_FILE = filePath;
  try {
    logs.resetRootLogger();
    logs.loggerFor("file.sink").info("written to the file", { marker: "file-sink" });
    await logs.flushLogs();

    assert.equal(countLogs("file.sink"), 1, "the database sink still receives it");
    const text = fs.readFileSync(filePath, "utf8");
    assert.match(text, /"message":"written to the file"/);
    assert.match(text, /"module":"file.sink"/);
  } finally {
    delete process.env.FREEBOOTARR_LOG_FILE;
    logs.resetRootLogger();
  }
});

test("enableFileSink writes the derived <stateDir>/logs.jsonl beside the database", async () => {
  const filePath = logs.fileLogPath();
  fs.rmSync(filePath, { force: true });
  try {
    const result = logs.enableFileSink();
    assert.equal(result.enabled, true);
    assert.equal(result.filePath, path.join(stateDir, "logs.jsonl"));

    logs.loggerFor("file.setting").info("enabled by settings", { marker: "setting-sink" });
    await logs.flushLogs();

    assert.equal(countLogs("file.setting"), 1, "the database is still the record");
    const text = fs.readFileSync(filePath, "utf8");
    assert.match(text, /"message":"enabled by settings"/);
    assert.match(text, /"module":"file.setting"/);
  } finally {
    logs.resetRootLogger();
  }
});

test("enableFileSink installed after lines were written keeps the tree working", async () => {
  const filePath = logs.fileLogPath();
  fs.rmSync(filePath, { force: true });
  try {
    const log = logs.loggerFor("file.late");
    log.info("written before the sink");
    await logs.flushLogs();

    const result = logs.enableFileSink();
    assert.equal(result.enabled, true);

    log.info("written after the sink");
    await logs.flushLogs();

    const text = fs.readFileSync(filePath, "utf8");
    assert.ok(
      !text.includes("written before the sink"),
      "records already flushed are not replayed into the new sink",
    );
    assert.match(text, /"message":"written after the sink"/);
    assert.equal(countLogs("file.late"), 2, "both lines are in the database");
  } finally {
    logs.resetRootLogger();
  }
});

test("a second enableFileSink adds no second file and says why", async () => {
  const firstPath = path.join(stateDir, "first.jsonl");
  const secondPath = path.join(stateDir, "second.jsonl");
  fs.rmSync(firstPath, { force: true });
  fs.rmSync(secondPath, { force: true });
  try {
    const first = logs.enableFileSink({ filePath: firstPath });
    assert.equal(first.enabled, true);

    const log = logs.loggerFor("file.twice");
    log.info("first write");
    await logs.flushLogs();

    const second = logs.enableFileSink({ filePath: secondPath });
    assert.equal(second.enabled, true);
    assert.equal(second.reason, "already enabled");
    assert.equal(second.filePath, first.filePath);

    log.info("second write");
    await logs.flushLogs();

    const text = fs.readFileSync(firstPath, "utf8");
    assert.match(text, /"message":"first write"/);
    assert.match(text, /"message":"second write"/);
    assert.ok(!fs.existsSync(secondPath), "the second path was never opened");
  } finally {
    logs.resetRootLogger();
  }
});

test("enableFileSink does not double-install over FREEBOOTARR_LOG_FILE", async () => {
  const envPath = path.join(stateDir, "env.jsonl");
  const derivedPath = logs.fileLogPath();
  fs.rmSync(envPath, { force: true });
  fs.rmSync(derivedPath, { force: true });
  process.env.FREEBOOTARR_LOG_FILE = envPath;
  try {
    logs.resetRootLogger();
    logs.loggerFor("file.env").info("through the environment");
    await logs.flushLogs();

    const result = logs.enableFileSink();
    assert.equal(result.enabled, true);
    assert.equal(result.reason, "already enabled");
    assert.equal(result.filePath, path.resolve(envPath));

    logs.loggerFor("file.env").info("still one file");
    await logs.flushLogs();

    const lines = fs.readFileSync(envPath, "utf8").trim().split("\n");
    assert.equal(
      lines.filter((line) => line.includes("through the environment")).length,
      1,
      "the record is written once, not once per installer",
    );
    assert.ok(
      !fs.existsSync(derivedPath),
      "the settings default path was not opened beside the environment's",
    );
  } finally {
    delete process.env.FREEBOOTARR_LOG_FILE;
    logs.resetRootLogger();
  }
});
