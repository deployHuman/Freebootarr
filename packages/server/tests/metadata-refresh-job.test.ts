import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  closeDb,
  migrate,
  NOOP_LOGGER,
  type JobContext,
  type MetadataRefreshReport,
  type MetadataWriteReport,
} from "@freebootarr/core";
import {
  createMetadataRefreshHandler,
  type MetadataRefreshJobSummary,
} from "../src/metadata-refresh-job.js";
import {
  beginMetadataRefreshActivity,
  currentMetadataRefreshActivity,
  endMetadataRefreshActivity,
} from "../src/metadata-refresh-activity.js";
import { createJobsDeps } from "../src/jobs.js";

const NOW = "2026-12-17T03:00:00.000Z";
const state = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-refresh-job-"));
process.env.OVERTURE_DB = path.join(state, "app.db");
after(() => {
  closeDb();
  fs.rmSync(state, { recursive: true, force: true });
});
migrate();

function refreshReport(scanned: number, overrides: Partial<MetadataRefreshReport> = {}): MetadataRefreshReport {
  return {
    dryRun: false,
    scanned,
    written: scanned,
    local: scanned,
    online: 0,
    review: 0,
    missing: 0,
    skipped: 0,
    errors: 0,
    items: [],
    ...overrides,
  };
}

function writeReport(overrides: Partial<MetadataWriteReport> = {}): MetadataWriteReport {
  return {
    runId: "write-run",
    dryRun: false,
    writeMetadata: true,
    includeArtwork: true,
    scanned: 1,
    matched: 1,
    planned: 0,
    written: 1,
    skipped: 0,
    refused: 0,
    failed: 0,
    complete: true,
    nextOffset: null,
    items: [],
    ...overrides,
  };
}

function context(signal = new AbortController().signal): JobContext {
  return {
    now: Date.parse(NOW),
    signal,
    log: NOOP_LOGGER,
    emit: () => undefined,
  };
}

test("the metadata-refresh job sweeps refresh pages then writes when the write switch is on", async () => {
  const refreshOffsets: number[] = [];
  const writeOffsets: number[] = [];
  const recorded: unknown[] = [];
  const events: unknown[] = [];
  const handler = createMetadataRefreshHandler({
    composition: {
      refresh: async (options) => {
        refreshOffsets.push(options.offset ?? 0);
        assert.equal(options.dryRun, false);
        assert.equal(options.force, false);
        assert.ok(options.signal instanceof AbortSignal);
        return options.offset === 0
          ? refreshReport(25, { local: 20, online: 5 })
          : refreshReport(3, { local: 2, online: 1 });
      },
      write: async (options) => {
        writeOffsets.push(options.offset ?? 0);
        assert.equal(options.dryRun, false);
        assert.equal(options.confirm, true);
        assert.equal(options.includeArtwork, true);
        assert.equal(options.actor, "job:metadata-refresh");
        return options.offset === 0
          ? writeReport({ scanned: 2, written: 2, complete: false, nextOffset: 2 })
          : writeReport({ scanned: 1, written: 1, complete: true, nextOffset: null });
      },
    },
    writeEnabled: () => true,
    recordRefreshRun: (input) => {
      recorded.push(input);
    },
    appendEvent: (input) => {
      events.push(input);
    },
    now: () => NOW,
  });

  const summary = (await handler(context())) as MetadataRefreshJobSummary;
  assert.deepEqual(refreshOffsets, [0, 25]);
  assert.deepEqual(writeOffsets, [0, 2]);
  assert.deepEqual(summary.refreshed, {
    scanned: 28,
    written: 28,
    local: 22,
    online: 6,
    review: 0,
    missing: 0,
    skipped: 0,
    errors: 0,
    pages: 2,
  });
  assert.equal(summary.written.enabled, true);
  assert.equal(summary.written.written, 3);
  assert.equal(summary.complete, true);
  assert.equal(summary.nextOffset, null);
  assert.equal((recorded[0] as { state: string }).state, "done");
  assert.equal((events[0] as { type: string }).type, "library.metadata.refreshed");
});

test("the metadata-refresh job waits for another refresh to release the slot", async () => {
  const busy = beginMetadataRefreshActivity({
    source: "request",
    startedAt: NOW,
    total: 1,
  });
  assert.ok(busy);
  let ran = false;
  const handler = createMetadataRefreshHandler({
    composition: {
      refresh: async () => {
        ran = true;
        assert.equal(currentMetadataRefreshActivity()?.source, "job");
        return refreshReport(1);
      },
      write: async () => writeReport(),
    },
    writeEnabled: () => false,
    recordRefreshRun: () => undefined,
    appendEvent: () => undefined,
    now: () => NOW,
  });

  const pending = Promise.resolve(handler(context()));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(ran, false, "the job waits while another refresh owns the slot");
  endMetadataRefreshActivity(busy.id);
  const summary = (await pending) as MetadataRefreshJobSummary;
  assert.equal(ran, true);
  assert.equal(summary.complete, true);
});

test("the metadata-refresh job skips the writer when library.write_metadata is off", async () => {
  let writeCalls = 0;
  const handler = createMetadataRefreshHandler({
    composition: {
      refresh: async () => refreshReport(1, { local: 0, online: 0, missing: 1 }),
      write: async () => {
        writeCalls += 1;
        return writeReport();
      },
    },
    writeEnabled: () => false,
    recordRefreshRun: () => undefined,
    appendEvent: () => undefined,
    now: () => NOW,
  });

  const summary = (await handler(context())) as MetadataRefreshJobSummary;
  assert.equal(writeCalls, 0);
  assert.equal(summary.written.enabled, false);
  assert.equal(summary.written.written, 0);
  assert.equal(summary.complete, true);
});

test("an aborted metadata-refresh job records a cancelled run and stops before more work", async () => {
  const controller = new AbortController();
  const recorded: { state: string }[] = [];
  let calls = 0;
  const handler = createMetadataRefreshHandler({
    composition: {
      refresh: async () => {
        calls += 1;
        controller.abort();
        return refreshReport(25);
      },
      write: async () => {
        throw new Error("writer must not run after an abort");
      },
    },
    writeEnabled: () => true,
    recordRefreshRun: (input) => recorded.push(input),
    appendEvent: () => undefined,
    now: () => NOW,
  });

  const summary = (await handler(context(controller.signal))) as MetadataRefreshJobSummary;
  assert.equal(calls, 1);
  assert.equal(recorded[0]?.state, "cancelled");
  assert.equal(summary.complete, false);
  assert.equal(summary.nextOffset, 25);
});

test("a metadata-refresh failure is recorded and rethrown", async () => {
  const recorded: { state: string; reason: string | null }[] = [];
  const handler = createMetadataRefreshHandler({
    composition: {
      refresh: async () => {
        throw new Error("provider exploded");
      },
      write: async () => writeReport(),
    },
    recordRefreshRun: (input) => recorded.push(input),
    appendEvent: () => undefined,
    now: () => NOW,
  });

  await assert.rejects(() => Promise.resolve(handler(context())), /provider exploded/);
  assert.equal(recorded[0]?.state, "failed");
  assert.match(recorded[0]?.reason ?? "", /provider exploded/);
});

test("the scheduler skips a force-run while the metadata-refresh job is already running", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-metadata-job-"));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  let calls = 0;
  const deps = createJobsDeps({
    file: path.join(root, "runs.json"),
    emit: () => undefined,
    setTimer: () => 1,
    clearTimer: () => undefined,
    jobs: [
      {
        id: "metadata-refresh",
        label: "Metadata refresh",
        description: "test",
        everyMs: 60_000,
        handler: async () => {
          calls += 1;
          started();
          await gate;
          return { done: true };
        },
      },
    ],
  });

  const first = deps.scheduler.runNow("metadata-refresh");
  await running;
  const second = await deps.scheduler.runNow("metadata-refresh");
  assert.equal(second.status, "skipped");
  assert.match(second.error ?? "", /previous attempt is still running/);
  assert.equal(calls, 1);
  release();
  assert.equal((await first).status, "ok");
  deps.scheduler.stop();
  fs.rmSync(root, { recursive: true, force: true });
});
