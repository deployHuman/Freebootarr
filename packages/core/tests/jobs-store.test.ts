/**
 * The run history store: round-trip, cap, pruning and the refusal that makes a
 * corrupt file a stop rather than a silent reset.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_RUN_CAP,
  INTERRUPTED_RUN_ERROR,
  JobRunStore,
  JobStoreError,
} from "../src/jobs/store.js";
import type { JobRun } from "../src/jobs/types.js";

const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-store-"));

process.on("exit", () => {
  fs.rmSync(root, { recursive: true, force: true });
});

let files = 0;
function fileFor(name: string): string {
  files += 1;
  return path.join(root, `${name}-${files}.json`);
}

function run(jobId: string, index: number, status: JobRun["status"] = "ok"): JobRun {
  const at = new Date(Date.UTC(2026, 11, 4, 12, 0, index)).toISOString();
  return {
    id: `run-${jobId}-${index}`,
    jobId,
    startedAt: at,
    finishedAt: status === "running" ? null : at,
    status,
    durationMs: status === "running" ? 0 : index,
    error: status === "failed" ? "boom" : null,
    summary: status === "ok" ? { index } : null,
  };
}

test("runs round-trip newest first and are looked up per job", () => {
  const file = fileFor("roundtrip");
  const store = new JobRunStore({ file });

  store.save(run("rss", 1));
  store.save(run("poll", 2));
  store.save(run("rss", 3));

  const reopened = new JobRunStore({ file });
  const listed = reopened.list();
  assert.deepEqual(listed.map((entry) => entry.id), ["run-rss-3", "run-poll-2", "run-rss-1"]);

  assert.equal(reopened.last("rss")?.id, "run-rss-3");
  assert.equal(reopened.last("poll")?.id, "run-poll-2");
  assert.equal(reopened.last("never"), null);

  assert.deepEqual(reopened.list({ jobId: "rss" }).map((entry) => entry.id), ["run-rss-3", "run-rss-1"]);
  assert.deepEqual(reopened.list({ limit: 1 }).map((entry) => entry.id), ["run-rss-3"]);
  assert.deepEqual(reopened.list({ jobId: "rss", limit: 1 }).map((entry) => entry.id), ["run-rss-3"]);
});

test("saving the same run id updates it instead of duplicating it", () => {
  const file = fileFor("update");
  const store = new JobRunStore({ file });

  const running = run("rss", 1, "running");
  store.save(running);
  assert.equal(store.last("rss")?.status, "running");
  assert.equal(store.last("rss")?.finishedAt, null);

  const finished: JobRun = {
    ...running,
    status: "ok",
    finishedAt: "2026-12-04T12:00:01.000Z",
    durationMs: 1_000,
    summary: { written: 2 },
  };
  store.save(finished);

  const reopened = new JobRunStore({ file });
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.last("rss")?.status, "ok");
  assert.deepEqual(reopened.last("rss")?.summary, { written: 2 });
});

test("the history is capped and the oldest runs are pruned", () => {
  const file = fileFor("cap");
  const store = new JobRunStore({ file, cap: 3 });

  for (let index = 0; index < 5; index += 1) store.save(run("rss", index));

  assert.deepEqual(store.list().map((entry) => entry.id), ["run-rss-4", "run-rss-3", "run-rss-2"]);

  const document = JSON.parse(fs.readFileSync(file, "utf8")) as { version: number; runs: JobRun[] };
  assert.equal(document.version, 1);
  assert.equal(document.runs.length, 3);
  assert.equal(fs.existsSync(`${file}.tmp`), false, "the temporary file must not survive a write");

  assert.equal(DEFAULT_RUN_CAP, 500);
  assert.equal(new JobRunStore({ file: fileFor("default") }).cap, 500);
});

test("a corrupt document is a typed refusal and is never reset", () => {
  const file = fileFor("corrupt");
  fs.writeFileSync(file, "{ this is not json", "utf8");

  assert.throws(
    () => new JobRunStore({ file }),
    (error: unknown) => JobStoreError.is(error) && error.file === file,
  );
  assert.equal(fs.readFileSync(file, "utf8"), "{ this is not json");

  const wrongShape = fileFor("shape");
  fs.writeFileSync(wrongShape, JSON.stringify({ version: 99, runs: [] }), "utf8");
  assert.throws(
    () => new JobRunStore({ file: wrongShape }),
    (error: unknown) => JobStoreError.is(error) && /unsupported version/.test(error.message),
  );

  const badRun = fileFor("badrun");
  fs.writeFileSync(
    badRun,
    JSON.stringify({ version: 1, runs: [{ ...run("rss", 1), status: "finished" }] }),
    "utf8",
  );
  assert.throws(
    () => new JobRunStore({ file: badRun }),
    (error: unknown) => JobStoreError.is(error) && /not a job run status/.test(error.message),
  );
});

test("a missing file is an empty history, not an error", () => {
  const file = path.join(root, "does-not-exist", "runs.json");
  const store = new JobRunStore({ file });
  assert.deepEqual(store.list(), []);
  assert.equal(store.last("rss"), null);
});

test("a run left running by a dead process is failed as interrupted, once", () => {
  const file = fileFor("interrupted");
  const first = new JobRunStore({ file });
  const running = run("rss", 9, "running");
  first.save(running);

  const reopenedAt = Date.parse("2026-12-04T12:10:00.000Z");
  const reopened = new JobRunStore({ file, clock: () => reopenedAt });

  assert.equal(reopened.reconciledOnOpen.length, 1);
  const closed = reopened.last("rss");
  assert.equal(closed?.id, running.id);
  assert.equal(closed?.status, "failed");
  assert.equal(closed?.error, INTERRUPTED_RUN_ERROR);
  assert.equal(closed?.finishedAt, "2026-12-04T12:10:00.000Z");
  assert.equal(closed?.durationMs, 591_000, "the row keeps how long it was in flight");

  const secondOpen = new JobRunStore({ file, clock: () => reopenedAt + 60_000 });
  assert.equal(secondOpen.reconciledOnOpen.length, 0, "reconciliation is idempotent");
  assert.equal(secondOpen.list().length, 1, "the run is rewritten, never removed");
  assert.equal(secondOpen.last("rss")?.finishedAt, closed?.finishedAt);
});

test("a planned slot and its claim round-trip and are overwritten in place", () => {
  const file = fileFor("due");
  const store = new JobRunStore({ file });
  assert.equal(store.dueOf("rss"), null);

  store.planDue("rss", 1_000);
  assert.deepEqual(store.dueOf("rss"), { dueAt: 1_000, claimedAt: null, runId: null });

  store.claimDue("rss", 1_000, "run-1", "2026-12-04T12:00:01.000Z");
  const reopened = new JobRunStore({ file });
  assert.deepEqual(reopened.dueOf("rss"), {
    dueAt: 1_000,
    claimedAt: "2026-12-04T12:00:01.000Z",
    runId: "run-1",
  });

  reopened.planDue("rss", 2_000);
  assert.deepEqual(reopened.dueOf("rss"), { dueAt: 2_000, claimedAt: null, runId: null });
  assert.equal(reopened.list().length, 0, "schedule state is not a run");
});

test("clearDue forgets one job's slot and leaves the others and the history alone", () => {
  const file = fileFor("clear-due");
  const store = new JobRunStore({ file, clock: () => Date.parse("2026-12-04T12:00:00Z") });
  store.planDue("rss", 1_000);
  store.planDue("poll", 2_000);
  store.save(run("rss", 1));

  store.clearDue("rss");
  assert.equal(store.dueOf("rss"), null);
  assert.equal(store.dueOf("poll")?.dueAt, 2_000);
  assert.equal(store.last("rss")?.id, "run-rss-1");

  const reopened = new JobRunStore({ file });
  assert.equal(reopened.dueOf("rss"), null);
  assert.equal(reopened.dueOf("poll")?.dueAt, 2_000);
  assert.equal(reopened.last("rss")?.id, "run-rss-1");
});
