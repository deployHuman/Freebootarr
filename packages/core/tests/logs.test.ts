import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { CONFIG } from "../src/config/index.js";
import type { LogRecord, Logger } from "../src/logs/index.js";

const testFile = fileURLToPath(import.meta.url);
const packageRoot = path.resolve(path.dirname(testFile), "..");

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-logs-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type LogsModule = typeof import("../src/logs/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
/** A rotated archive is gzip; the tests read it the way a person would. */
function gunzipText(file: string): string {
  return gunzipSync(fs.readFileSync(file)).toString("utf8");
}

type LoggerOptions = Parameters<LogsModule["createLogger"]>[0];

let logs: LogsModule;
let dbmod: DbModule;
let migrations: MigrationsModule;

before(async () => {
  migrations = await import("../src/migrations.js");
  migrations.migrate();
  dbmod = await import("../src/db.js");
  logs = await import("../src/logs/index.js");
});

after(async () => {
  await logs?.closeLogs();
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function logger(options: LoggerOptions): Logger {
  return logs.createLogger(options);
}

interface RawRow {
  id: number;
  at: string;
  level: string;
  module: string;
  method: string | null;
  file: string | null;
  line: number | null;
  message: string;
  context_json: string | null;
  error_json: string | null;
  run_id: string | null;
  media_type: string | null;
  subject_kind: string | null;
  subject_id: string | null;
}

function countAll(): number {
  const row = dbmod.db().prepare("SELECT COUNT(*) AS n FROM logs").get() as unknown as { n: number };
  return Number(row.n);
}

function countFor(module: string): number {
  const row = dbmod
    .db()
    .prepare("SELECT COUNT(*) AS n FROM logs WHERE module = ?")
    .get(module) as unknown as { n: number };
  return Number(row.n);
}

function latestRaw(module: string): RawRow {
  const row = dbmod
    .db()
    .prepare("SELECT * FROM logs WHERE module = ? ORDER BY id DESC LIMIT 1")
    .get(module) as unknown as RawRow;
  assert.ok(row, `expected a logs row for ${module}`);
  return row;
}

function parse(json: string | null): Record<string, any> | null {
  return json === null ? null : (JSON.parse(json) as Record<string, any>);
}

async function withCapturedStderr(run: () => Promise<void> | void): Promise<string> {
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

test("a record below the configured level is never written", async () => {
  const module = "logs:threshold";
  const log = logger({ module, level: "info", flushIntervalMs: 0 });

  log.trace("trace should vanish");
  log.debug("debug should vanish");
  log.info("info survives");
  await logs.flushLogs();

  const rows = logs.queryLogs({ module });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.message, "info survives");
});

test("info records the caller's file and line", async () => {
  const module = "logs:source";
  const log = logger({ module, level: "info", flushIntervalMs: 0, rootDir: packageRoot });

  const marker = "SOURCE" + "_MARKER";
  const expectedLine =
    fs
      .readFileSync(testFile, "utf8")
      .split("\n")
      .findIndex((line) => line.includes(marker)) + 1;

  log.info("captured from the test file"); // SOURCE_MARKER
  await logs.flushLogs();

  const row = latestRaw(module);
  assert.equal(row.message, "captured from the test file");
  assert.equal(row.file, "tests/logs.test.ts");
  assert.equal(row.line, expectedLine);
  assert.ok(typeof row.method === "string" && row.method.endsWith("logs.test.ts"));
});

test("child merges bound fields into every following record", async () => {
  const log = logger({ module: "logs:child", flushIntervalMs: 0 });
  const child = log.child("logs:child:worker", { runId: "child-run", tenant: "alpha" });

  child.info("first", { step: 1 });
  child.warn("second");
  await logs.flushLogs();

  const rows = logs.queryLogs({ module: "logs:child:worker" });
  assert.equal(rows.length, 2);

  const second = rows.find((row) => row.message === "second");
  const first = rows.find((row) => row.message === "first");
  assert.ok(first && second);
  assert.equal(first.context?.tenant, "alpha");
  assert.equal(first.context?.step, 1);
  assert.equal(second.context?.tenant, "alpha");
  assert.equal(second.context?.step, undefined);
  assert.equal(second.runId, "child-run");
});

test("sensitive keys are redacted deeply and the input object is untouched", async () => {
  const input = {
    password: "hunter2",
    keep: "visible",
    nested: {
      apiKey: "key-123",
      Authorization: "Bearer abc",
      cookie: "session=1",
      list: [{ secret: "s3cr3t", note: "ok" }],
    },
  };
  const snapshot = structuredClone(input);

  const output = logs.redact(input) as Record<string, any>;
  assert.deepEqual(input, snapshot, "redact must not mutate its input");
  assert.equal(output.password, "[redacted]");
  assert.equal(output.keep, "visible");
  assert.equal(output.nested.apiKey, "[redacted]");
  assert.equal(output.nested.Authorization, "[redacted]");
  assert.equal(output.nested.cookie, "[redacted]");
  assert.equal(output.nested.list[0].secret, "[redacted]");
  assert.equal(output.nested.list[0].note, "ok");

  const module = "logs:redact";
  const log = logger({ module, flushIntervalMs: 0 });
  log.info("credentials in context", input);
  await logs.flushLogs();

  const row = latestRaw(module);
  assert.ok(row.context_json !== null);
  for (const secret of ["hunter2", "key-123", "Bearer abc", "session=1", "s3cr3t"]) {
    assert.ok(!row.context_json.includes(secret), `context_json leaked ${secret}`);
  }
  const context = parse(row.context_json);
  assert.equal(context?.nested.apiKey, "[redacted]");
  assert.equal(context?.keep, "visible");
  assert.deepEqual(input, snapshot);
});

test("an error's message, stack and code are redacted like any other field", async () => {
  const module = "logs:redact-error";
  const log = logger({ module, flushIntervalMs: 0 });
  const failure = Object.assign(
    new Error("GET https://indexer.test/api?apikey=SECRET123&t=1 failed with Bearer abc.def"),
    { code: "EHTTP" },
  );
  log.logError(failure, "the indexer refused the request");
  await logs.flushLogs();

  const row = latestRaw(module);
  const raw = `${row.error_json ?? ""}${row.context_json ?? ""}`;
  assert.ok(!raw.includes("SECRET123"), "an error message must not carry the key through");
  assert.ok(!raw.includes("Bearer abc.def"), "an error message must not carry the token through");
  const error = parse(row.error_json);
  assert.equal(error?.code, "EHTTP");
  assert.match(String(error?.message), /apikey=\[redacted\]/);
});

test("a cycle and an over-deep object are marked instead of throwing", async () => {
  const cycle: Record<string, unknown> = { name: "cycle" };
  cycle.self = cycle;
  const deep = { l1: { l2: { l3: { l4: { l5: { l6: { l7: { leaf: "too deep" } } } } } } } };

  const output = logs.redact({ cycle, deep }) as Record<string, any>;
  assert.equal(output.cycle.self, "[circular]");
  // The root object is depth 1, so the sixth nesting level is the cap and the
  // value one level below it is replaced.
  assert.equal(output.deep.l1.l2.l3.l4.l5, "[truncated]");
  assert.ok(!JSON.stringify(output).includes("too deep"));

  const wide = logs.redact({ list: new Array(150).fill("entry") }) as Record<string, any>;
  assert.equal(wide.list.length, 101, "100 entries survive, plus the marker");
  assert.equal(wide.list[100], "[truncated]");
  assert.equal(wide.list[99], "entry");

  const module = "logs:cycle";
  const log = logger({ module, flushIntervalMs: 0 });
  assert.doesNotThrow(() => log.info("cycle in context", { cycle, deep }));
  await logs.flushLogs();

  const context = parse(latestRaw(module).context_json);
  assert.equal(context?.cycle.self, "[circular]");
  assert.equal(context?.deep.l1.l2.l3.l4.l5, "[truncated]");
});

test("logError stores the flattened exception and never the raw object", async () => {
  const module = "logs:error";
  const log = logger({ module, flushIntervalMs: 0 });
  const boom = Object.assign(new Error("kaboom"), {
    code: "E_BOOM",
    secretPayload: "leak-me-not",
  });

  log.logError(boom, "operation failed", { op: "test" });
  await logs.flushLogs();

  const row = latestRaw(module);
  assert.equal(row.message, "operation failed");
  assert.ok(row.error_json !== null);
  assert.ok(!row.error_json.includes("leak-me-not"));

  const error = parse(row.error_json);
  assert.ok(error);
  assert.deepEqual(Object.keys(error).sort(), ["code", "message", "name", "stack"]);
  assert.equal(error.name, "Error");
  assert.equal(error.message, "kaboom");
  assert.match(error.stack, /kaboom/);
  assert.equal(error.code, "E_BOOM");
  assert.equal(parse(row.context_json)?.op, "test");

  const [queried] = logs.queryLogs({ module });
  assert.equal(queried?.error?.code, "E_BOOM");
  assert.equal(queried?.error?.message, "kaboom");
});

test("hostile context values never escape as an exception", async () => {
  const module = "logs:hostile";
  const log = logger({ module, flushIntervalMs: 0 });

  const values: Record<string, unknown> = { big: 42n, fn: () => "x", sym: Symbol("sym") };
  assert.doesNotThrow(() => log.info("hostile values", values));

  const hostile: Record<string, unknown> = { before: 1 };
  Object.defineProperty(hostile, "bang", {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error("getter exploded");
    },
  });
  assert.doesNotThrow(() => log.info("throwing getter", hostile));
  await logs.flushLogs();

  const rows = logs.queryLogs({ module });
  assert.equal(rows.length, 2);
  const throwing = rows.find((row) => row.message === "throwing getter");
  assert.equal(throwing?.context?.bang, "[unreadable]");
  assert.equal(throwing?.context?.before, 1);
  const hostileValues = rows.find((row) => row.message === "hostile values");
  assert.equal(hostileValues?.context?.big, "42n");
});

test("250 records are written in batches and flushLogs empties the queue", async () => {
  const module = "logs:batch";
  const log = logger({ module, flushIntervalMs: 0 });

  const before = countAll();
  for (let index = 0; index < 250; index += 1) log.info("batch record", { index });
  await logs.flushLogs();

  const after = countAll();
  assert.equal(after - before, 250);
  const rows = logs.queryLogs({ module, limit: 1000 });
  assert.equal(rows.length, 250);
  assert.equal(rows[0]?.context?.index, 249);
  assert.equal(rows[249]?.context?.index, 0);

  await logs.flushLogs();
  assert.equal(countAll(), after, "a second flush must not add or duplicate rows");
});

test("a full queue drops the oldest records and reports it once", async () => {
  const module = "logs:overflow";
  const log = logger({ module, maxQueue: 5, flushIntervalMs: 0 });

  for (let index = 0; index < 10; index += 1) log.info(`overflow ${index}`);
  await logs.flushLogs();

  const rows = logs.queryLogs({ module });
  assert.deepEqual(
    rows.map((row) => row.message),
    ["overflow 9", "overflow 8", "overflow 7", "overflow 6", "overflow 5"],
  );

  const warnings = logs
    .queryLogs({ module: "logs", level: "warn", limit: 100 })
    .filter((row) => row.context?.dropped === 5);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]?.message ?? "", /dropped 5 log records/);
});

test("a rejecting sink falls back to stderr and does not throw", async () => {
  const module = "logs:failing";
  const log = logger({
    module,
    flushIntervalMs: 0,
    sinks: [{ write: () => Promise.reject(new Error("sink is down")) }],
  });

  const captured = await withCapturedStderr(async () => {
    assert.doesNotThrow(() => log.info("still safe"));
    await logs.flushLogs();
  });
  assert.match(captured, /sink is down/);
  assert.equal(countFor(module), 0, "the rejecting sink is the only destination");

  await withCapturedStderr(async () => {
    log.warn("the logger keeps working");
    await logs.flushLogs();
  });
});

test("the stderr fallback redacts an error before it reaches the terminal", async () => {
  const log = logs.stderrLogger("logs:stderr-redact", "debug");
  const captured = await withCapturedStderr(async () => {
    log.logError(
      new Error("GET https://indexer.test/api?apikey=SECRET123 failed with Bearer abc.def"),
      "the indexer refused the request",
    );
  });
  assert.ok(!captured.includes("SECRET123"), "the query secret must not reach stderr");
  assert.ok(!captured.includes("Bearer abc.def"), "the bearer token must not reach stderr");
  assert.match(captured, /apikey=\[redacted\]/);
});

test("a live file deleted under the sink is reopened instead of written to nothing", async () => {
  const directory = path.join(stateDir, "jsonl-deleted");
  const filePath = path.join(directory, "app.log.jsonl");
  const sink = logs.createFileSink({
    filePath,
    maxBytes: 10_000_000,
    maxFiles: 5,
    rotateDays: 3_650,
    retentionDays: 3_650,
  });
  const log = logger({ module: "logs:deleted", flushIntervalMs: 0, sinks: [sink] });

  log.info("before the delete");
  await logs.flushLogs();
  assert.ok(fs.existsSync(filePath));

  // What logrotate, an operator or a restore does while the descriptor is open.
  fs.rmSync(filePath);
  log.info("after the delete");
  await logs.flushLogs();

  assert.ok(fs.existsSync(filePath), "the sink opened a new file");
  assert.match(fs.readFileSync(filePath, "utf8"), /after the delete/);
});

test("two rotations in the same second keep separate archives", async () => {
  const directory = path.join(stateDir, "jsonl-collision");
  const filePath = path.join(directory, "app.log.jsonl");
  const fixed = Date.parse("2026-03-04T05:06:07Z");
  const sink = logs.createFileSink({
    filePath,
    maxBytes: 60,
    maxFiles: 10,
    rotateDays: 3_650,
    retentionDays: 3_650,
    now: () => fixed,
  });
  const log = logger({ module: "logs:collision", flushIntervalMs: 0, sinks: [sink] });
  const pad = "y".repeat(80);

  log.info("one", { pad });
  await logs.flushLogs();
  log.info("two", { pad });
  await logs.flushLogs();
  log.info("three", { pad });
  await logs.flushLogs();

  const archives = fs
    .readdirSync(directory)
    .filter((name) => name.endsWith(".gz"))
    .sort();
  assert.equal(archives.length, 2, "neither rotation overwrote the other");
  const text = archives
    .map((name) => gunzipText(path.join(directory, name)))
    .join("\n");
  assert.match(text, /"one"/);
  assert.match(text, /"two"/);
});

test("a file that is already a week old rotates on the first append of a new process", async () => {
  const directory = path.join(stateDir, "jsonl-inherited");
  const filePath = path.join(directory, "app.log.jsonl");
  const day = 86_400_000;
  const t0 = Date.parse("2026-05-01T00:00:00Z");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify({ message: "left by the previous process" })}\n`);
  fs.utimesSync(filePath, new Date(t0), new Date(t0));

  const sink = logs.createFileSink({
    filePath,
    maxBytes: 10_000_000,
    maxFiles: 10,
    rotateDays: 7,
    retentionDays: 30,
    now: () => t0 + 8 * day,
  });
  const log = logger({ module: "logs:inherited", flushIntervalMs: 0, sinks: [sink] });

  log.info("first line of the new process");
  await logs.flushLogs();

  const archives = fs.readdirSync(directory).filter((name) => name.endsWith(".gz"));
  assert.deepEqual(archives, ["app.log.jsonl.2026-05-01.gz"]);
  assert.match(gunzipText(path.join(directory, "app.log.jsonl.2026-05-01.gz")), /previous process/);
  assert.match(fs.readFileSync(filePath, "utf8"), /new process/);
});

test("queryLogs filters, orders newest first and clamps the limit", async () => {
  const module = "logs:query";
  const log = logger({
    module,
    flushIntervalMs: 0,
    fields: { runId: "run-q", mediaType: "movie", subjectKind: "film", subjectId: "subject-1" },
  });

  log.info("first line");
  log.warn("second line");
  log.error("third line");
  await logs.flushLogs();

  const all = logs.queryLogs({ module });
  assert.deepEqual(
    all.map((row) => row.message),
    ["third line", "second line", "first line"],
  );
  assert.equal(all[0]?.runId, "run-q");
  assert.equal(all[0]?.mediaType, "movie");
  assert.equal(all[0]?.subjectId, "subject-1");

  assert.equal(logs.queryLogs({ module, level: "warn" }).length, 1);
  assert.equal(logs.queryLogs({ module, minLevel: "warn" }).length, 2);
  assert.equal(logs.queryLogs({ runId: "run-q" }).length, 3);
  assert.equal(logs.queryLogs({ mediaType: "movie", subjectId: "subject-1" }).length, 3);
  assert.equal(logs.queryLogs({ module, limit: 0 }).length, 1, "limit is clamped up to 1");

  const counts = logs.logCounts();
  assert.equal((counts.byLevel.info ?? 0) >= 1, true);
  assert.equal((counts.byLevel.warn ?? 0) >= 1, true);
  assert.equal(counts.total, countAll());
  assert.ok((counts.byModule[module] ?? 0) === 3);

  const clampModule = "logs:clamp";
  const clampLog = logger({ module: clampModule, level: "debug", maxQueue: 5000, flushIntervalMs: 0 });
  for (let index = 0; index < 1001; index += 1) clampLog.debug("clamp line", { index });
  await logs.flushLogs();

  const defaulted = logs.queryLogs({ module: clampModule });
  assert.equal(
    defaulted.length,
    CONFIG.list.defaultLimit.default,
    "an omitted limit is config.list.defaultLimit",
  );

  const clamped = logs.queryLogs({ module: clampModule, limit: 10_000 });
  assert.equal(
    clamped.length,
    CONFIG.list.maxLimit.default,
    "a limit far above the max clamps to config.list.maxLimit",
  );
  assert.equal(clamped[0]?.context?.index, 1000);
  assert.equal(clamped[999]?.context?.index, 1);
});

test("the logs table refuses UPDATE but allows DELETE", async () => {
  const module = "logs:trigger";
  const log = logger({ module, flushIntervalMs: 0 });
  log.info("immutable row");
  await logs.flushLogs();

  const row = latestRaw(module);
  const database = dbmod.db();
  assert.throws(
    () => database.prepare("UPDATE logs SET message = 'changed' WHERE id = ?").run(row.id),
    /immutable/i,
  );
  assert.equal(latestRaw(module).message, "immutable row");

  database.prepare("DELETE FROM logs WHERE id = ?").run(row.id);
  assert.equal(countFor(module), 0);
});

test("the file sink rotates on size into gzip archives and honours maxFiles", async () => {
  const directory = path.join(stateDir, "jsonl");
  const filePath = path.join(directory, "app.log.jsonl");
  assert.ok(!fs.existsSync(directory), "the sink creates the directory lazily");

  const sink = logs.createFileSink({
    filePath,
    maxBytes: 80,
    maxFiles: 2,
    rotateDays: 3_650,
    retentionDays: 3_650,
  });
  const log = logger({ module: "logs:file", flushIntervalMs: 0, sinks: [sink] });
  // Longer than maxBytes, so every append after the first rotates.
  const pad = "x".repeat(120);

  log.info("first", { pad });
  await logs.flushLogs();
  log.info("second", { pad });
  await logs.flushLogs();
  log.info("third", { pad });
  await logs.flushLogs();

  assert.ok(fs.existsSync(filePath));
  const archives = (): string[] =>
    fs.readdirSync(directory).filter((name) => name.endsWith(".gz"));
  assert.equal(archives().length, 2, "maxFiles bounds the rotations");

  const messagesIn = (text: string): string[] =>
    text
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { message: string }).message);

  assert.deepEqual(messagesIn(fs.readFileSync(filePath, "utf8")), ["third"]);
  const archived = archives()
    .map((name) => gunzipText(path.join(directory, name)))
    .flatMap((text) => messagesIn(text));
  assert.deepEqual(archived.sort(), ["first", "second"]);

  log.info("fourth", { pad });
  await logs.flushLogs();
  assert.equal(archives().length, 2, "maxFiles still bounds the rotations");
});

test("a file older than its rotation window is closed into a dated gzip archive", async () => {
  const directory = path.join(stateDir, "jsonl-age");
  const filePath = path.join(directory, "app.log.jsonl");
  const day = 86_400_000;
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  let clock = t0;

  const sink = logs.createFileSink({
    filePath,
    maxBytes: 10_000_000,
    maxFiles: 10,
    rotateDays: 7,
    retentionDays: 30,
    now: () => clock,
  });
  const log = logger({ module: "logs:age", flushIntervalMs: 0, sinks: [sink] });
  const names = (): string[] => fs.readdirSync(directory).sort();

  log.info("day zero");
  await logs.flushLogs();

  clock = t0 + 8 * day;
  log.info("day eight");
  await logs.flushLogs();
  assert.deepEqual(names(), ["app.log.jsonl", "app.log.jsonl.2026-01-01.gz"]);
  assert.match(
    gunzipText(path.join(directory, "app.log.jsonl.2026-01-01.gz")),
    /day zero/,
  );

  clock = t0 + 20 * day;
  log.info("day twenty");
  await logs.flushLogs();
  assert.deepEqual(names(), [
    "app.log.jsonl",
    "app.log.jsonl.2026-01-01.gz",
    "app.log.jsonl.2026-01-09.gz",
  ]);

  // Forty days on: the archives from day 0 and day 8 are past the thirty-day
  // retention, and only the twenty-day one survives alongside the new one.
  clock = t0 + 40 * day;
  log.info("day forty");
  await logs.flushLogs();
  assert.deepEqual(names(), ["app.log.jsonl", "app.log.jsonl.2026-01-21.gz"]);
});

test("retention prunes by age and then by row count", async () => {
  const day = 86_400_000;
  const t0 = Date.parse("2026-01-01T00:00:00.000Z");

  const old = logger({
    module: "logs:retention:old",
    flushIntervalMs: 0,
    now: () => t0,
    sinks: [logs.createDbSink({ now: () => t0, flushIntervalMs: 0, retention: false })],
  });
  old.info("ancient one");
  old.info("ancient two");
  await logs.flushLogs();
  assert.equal(countFor("logs:retention:old"), 2);

  const fresh = logger({
    module: "logs:retention:fresh",
    flushIntervalMs: 0,
    sinks: [logs.createDbSink({ flushIntervalMs: 0, retention: false })],
  });
  fresh.info("recent");
  await logs.flushLogs();
  assert.equal(countFor("logs:retention:fresh"), 1);

  // A fixed clock thirty days later makes the January rows older than the
  // fourteen-day window while the December rows survive.
  const pruner = logger({
    module: "logs:retention:pruner",
    flushIntervalMs: 0,
    now: () => t0 + 30 * day,
    sinks: [
      logs.createDbSink({
        now: () => t0 + 30 * day,
        flushIntervalMs: 0,
        retention: { retentionDays: 14, retentionIntervalMs: 0 },
      }),
    ],
  });
  pruner.info("trigger the age sweep");
  await logs.flushLogs();

  assert.equal(countFor("logs:retention:old"), 0, "rows older than retentionDays are pruned");
  assert.ok(countFor("logs:retention:fresh") >= 1, "recent rows survive");

  // The sweep is rate-limited: a second flush inside retentionIntervalMs must
  // not delete the stale row it just wrote.
  const later = t0 + 30 * day;
  const interval = logger({
    module: "logs:retention:interval",
    flushIntervalMs: 0,
    now: () => t0,
    sinks: [
      logs.createDbSink({
        now: () => later,
        flushIntervalMs: 0,
        retention: { retentionDays: 14, retentionIntervalMs: 60_000 },
      }),
    ],
  });
  interval.info("stale row one");
  await logs.flushLogs();
  assert.equal(countFor("logs:retention:interval"), 0, "the first flush prunes");

  interval.info("stale row two");
  await logs.flushLogs();
  assert.equal(countFor("logs:retention:interval"), 1, "the interval has not elapsed");

  const before = (
    dbmod.db().prepare("SELECT id FROM logs ORDER BY id DESC LIMIT 3").all() as unknown as {
      id: number;
    }[]
  ).map((row) => Number(row.id));

  const capped = logger({
    module: "logs:retention:cap",
    flushIntervalMs: 0,
    sinks: [
      logs.createDbSink({
        flushIntervalMs: 0,
        retention: { retentionDays: 3650, maxRows: 3, retentionIntervalMs: 0 },
      }),
    ],
  });
  capped.info("prune to three");
  await logs.flushLogs();

  assert.equal(countAll(), 3);
  const after = (
    dbmod.db().prepare("SELECT id FROM logs ORDER BY id DESC").all() as unknown as { id: number }[]
  ).map((row) => Number(row.id));
  assert.equal(countFor("logs:retention:cap"), 1);
  assert.deepEqual(after.slice(1), before.slice(0, 2), "the row cap deletes oldest first");
});

test("the schema installs the logs table, indexes and immutable trigger", () => {
  assert.equal(dbmod.userVersion(), migrations.LATEST_VERSION);
  assert.equal(migrations.MIGRATIONS.length, migrations.LATEST_VERSION, "versions stay contiguous");

  const names = (
    dbmod
      .db()
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'logs%' OR name LIKE 'idx_logs%'")
      .all() as unknown as { name: string }[]
  ).map((row) => row.name);

  assert.ok(names.includes("logs"));
  assert.ok(names.includes("logs_immutable_update"));
  for (const index of ["idx_logs_level", "idx_logs_module", "idx_logs_run", "idx_logs_subject"]) {
    assert.ok(names.includes(index), `missing index ${index}`);
  }

  const columns = (
    dbmod.db().prepare("PRAGMA table_info(logs)").all() as unknown as { name: string }[]
  ).map((row) => row.name);
  for (const column of ["at_ms", "level", "module", "message", "context_json", "media_type"]) {
    assert.ok(columns.includes(column), `missing column ${column}`);
  }
});

test("a failed DB flush is dropped and reported once on the next flush", async () => {
  const module = "logs:dbfail";
  const database = dbmod.db();
  const sink = logs.createDbSink({ batchSize: 1000, flushIntervalMs: 0, retention: false });
  const log = logger({ module, flushIntervalMs: 0, sinks: [sink] });

  const captured = await withCapturedStderr(async () => {
    // Renaming the table is the least invasive way to make a write fail on the
    // real connection; the sink must survive it and keep the process alive.
    database.exec("ALTER TABLE logs RENAME TO logs_outage");
    try {
      log.info("lost in the outage");
      await logs.flushLogs();
    } finally {
      database.exec("ALTER TABLE logs_outage RENAME TO logs");
    }

    log.info("delivered after recovery");
    await logs.flushLogs();
  });

  assert.match(captured, /db sink flush failed/);
  assert.equal(countFor(module), 1);
  assert.equal(latestRaw(module).message, "delivered after recovery");

  const warning = logs
    .queryLogs({ module: "logs", level: "warn", limit: 100 })
    .find((row) => row.context?.dropped === 1);
  assert.ok(warning, "the dropped batch is reported after recovery");
  assert.match(warning.message, /failed flush/);
});

test("a sink that logs through the logger does not recurse", async () => {
  const module = "logs:reentrant";
  let writes = 0;
  let fromSink: Logger | null = null;

  const log = logger({
    module,
    flushIntervalMs: 0,
    sinks: [
      {
        write() {
          writes += 1;
          fromSink?.info("logged from inside the sink");
        },
      },
    ],
  });
  fromSink = log;

  log.info("outer record");
  await logs.flushLogs();

  assert.equal(writes, 1, "the nested call is dropped instead of re-entering the sink");
  assert.equal(logs.queryLogs({ module: "logs:reentrant" }).length, 0, "no DB sink was configured");
});

test("a rotated file is compressed as a stream and arrives whole", async () => {
  const directory = path.join(stateDir, "jsonl-stream");
  const filePath = path.join(directory, "app.log.jsonl");
  const day = 86_400_000;
  const t0 = Date.parse("2026-02-01T00:00:00Z");
  fs.mkdirSync(directory, { recursive: true });

  // A megabyte of real lines: enough that the archive content is a meaningful
  // proof that the streamed pipeline kept every byte, including the tail.
  const lines: string[] = [];
  for (let index = 0; index < 20_000; index += 1) {
    lines.push(JSON.stringify({ message: `line ${index}`, pad: "z".repeat(32) }));
  }
  const live = `${lines.join("\n")}\n`;
  fs.writeFileSync(filePath, live);
  fs.utimesSync(filePath, new Date(t0), new Date(t0));

  const sink = logs.createFileSink({
    filePath,
    maxBytes: 10_000_000,
    maxFiles: 5,
    rotateDays: 7,
    retentionDays: 30,
    now: () => t0 + 8 * day,
  });
  const log = logger({ module: "logs:stream", flushIntervalMs: 0, sinks: [sink] });
  log.info("the new process writes here");
  await logs.flushLogs();

  assert.deepEqual(
    fs.readdirSync(directory).sort(),
    ["app.log.jsonl", "app.log.jsonl.2026-02-01.gz"],
    "the staging file was renamed, not left behind",
  );
  assert.equal(
    gunzipText(path.join(directory, "app.log.jsonl.2026-02-01.gz")),
    live,
    "the archive is the whole live file, byte for byte",
  );
  assert.match(fs.readFileSync(filePath, "utf8"), /the new process writes here/);
});

test("a sink closed immediately after a write still lands the queued record", async () => {
  const directory = path.join(stateDir, "jsonl-close-race");
  const filePath = path.join(directory, "app.log.jsonl");
  const sink = logs.createFileSink({
    filePath,
    maxBytes: 10_000_000,
    maxFiles: 5,
    rotateDays: 3_650,
    retentionDays: 3_650,
  });
  const record: LogRecord = {
    at: "2026-12-12T00:00:00.000Z",
    level: "info",
    module: "logs:close-race",
    message: "written just before close",
    source: { file: null, line: null, method: null },
  };

  // Not awaited: closing is the only thing that can drain the batch, which is
  // exactly the window the streamed write opened.
  void sink.write([record]);
  await sink.close();

  assert.match(fs.readFileSync(filePath, "utf8"), /written just before close/);

  // A write after close is the deliberate drop and touches nothing.
  const before = fs.readFileSync(filePath, "utf8");
  void sink.write([{ ...record, message: "after close" }]);
  await logs.flushLogs();
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
});
