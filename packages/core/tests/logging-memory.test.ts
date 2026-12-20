import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord, LogSink, Logger } from "../src/logs/index.js";

type LogsModule = typeof import("../src/logs/index.js");

let logs: LogsModule;

before(async () => {
  // No database: every logger in this file is given its own sink, so the
  // default db sink (and the migration it would need) is never constructed.
  logs = await import("../src/logs/index.js");
});

after(async () => {
  await logs?.closeLogs();
});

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

test("ten thousand per-work loggers, released one by one, leave the registry empty", async () => {
  assert.equal(logs.registrySize(), 0, "the file starts from an empty registry");
  const sink: LogSink = { write() {} };
  const created: Logger[] = [];

  const stderr = await withCapturedStderr(() => {
    for (let index = 0; index < 10_000; index += 1) {
      created.push(
        logs.createLogger({ module: `work.${index}`, sinks: [sink], flushIntervalMs: 0 }),
      );
    }
  });

  assert.equal(logs.registrySize(), logs.MAX_REGISTRY_CORES, "the registry stops at its constant");
  assert.equal(
    (stderr.match(/log registry is full/g) ?? []).length,
    1,
    "one warning for the overflow, not one per logger",
  );

  for (const logger of created) {
    assert.equal(await logs.releaseLogger(logger), true);
  }
  assert.equal(logs.registrySize(), 0, "every released tree was unregistered");
});

test("release flushes buffered lines, closes the sinks and drops later lines", async () => {
  const records: LogRecord[] = [];
  let closed = 0;
  const sink: LogSink = {
    write(batch) {
      records.push(...batch);
    },
    close() {
      closed += 1;
    },
  };

  const logger = logs.createLogger({
    module: "work.flush",
    level: "info",
    sinks: [sink],
    flushIntervalMs: 0,
  });
  logger.info("before release", { marker: "release" });
  assert.equal(records.length, 0, "the record is queued, not written");

  assert.equal(await logs.releaseLogger(logger), true);
  assert.equal(records.length, 1, "release wrote the queue before closing");
  assert.equal(records[0]?.message, "before release");
  assert.equal(closed, 1);
  assert.equal(logs.registrySize(), 0);

  logger.info("after release");
  await logs.flushLogs();
  assert.equal(records.length, 1, "a released tree drops later lines");
  assert.equal(await logs.releaseLogger(logger), false, "a second release is a no-op");
});

test("closeLogs is safe after a release and still drains the trees that remain", async () => {
  const records: LogRecord[] = [];
  const sink: LogSink = {
    write(batch) {
      records.push(...batch);
    },
  };

  const released = logs.createLogger({ module: "work.one", sinks: [sink], flushIntervalMs: 0 });
  const kept = logs.createLogger({ module: "work.two", sinks: [sink], flushIntervalMs: 0 });
  released.info("released line");
  kept.info("kept line");

  assert.equal(await logs.releaseLogger(released), true);
  await logs.closeLogs();

  assert.deepEqual(
    records.map((record) => record.message).sort(),
    ["kept line", "released line"],
  );
  assert.equal(logs.registrySize(), 0);
});

test("a line logged while a sink is draining is queued for the next flush, not dropped", async () => {
  const wrote: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sink: LogSink = {
    async write(records: readonly LogRecord[]) {
      for (const record of records) wrote.push(record.message);
      if (wrote.length === 1) await gate;
    },
  };
  const logger = logs.createLogger({
    module: "work.slow-sink",
    sinks: [sink],
    flushIntervalMs: 0,
  });
  try {
    logger.info("first");
    const flushing = logs.flushLogs();
    // This arrives while the first batch is still inside `sink.write`.
    logger.info("second");
    release();
    await flushing;
    await logs.flushLogs();
    assert.deepEqual(
      wrote,
      ["first", "second"],
      "the flush guard must not swallow a line emitted during a slow write",
    );
  } finally {
    await logs.releaseLogger(logger);
  }
});
