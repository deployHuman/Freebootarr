/**
 * `logs.level` and the file sink are settings, not boot constants.
 *
 * The root logger is built before a settings row can be read, so the risk this
 * spec covers is a dashboard that shows `error` while every line at `info` is
 * still being stored. Each case drives the route a person would use and then
 * reads the effect back through `/api/logs` or the JSONL file itself.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, patchJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

interface LogRow {
  readonly at: string;
  readonly level: string;
  readonly module: string;
  readonly message: string;
}

/** Serve one request, which is the cheapest way to make the app log at info. */
async function request(): Promise<void> {
  const response = await callJson(app, "/health");
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

async function storedRows(): Promise<LogRow[]> {
  const response = await callJson(app, "/api/logs?limit=200");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.logs as LogRow[];
}

/** Poll until `check` returns a value, or fail with the last reply. */
async function waitFor<T>(label: string, check: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const found = await check();
    if (found !== null) return found;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Row counts, not ids: `/api/logs` does not project the primary key, and the
 * reader is a *second* route over the same table rather than a peek at it.
 */
async function rowCount(): Promise<number> {
  return (await storedRows()).length;
}

test("development posture: debug is the default level and an info line is stored", async () => {
  const settings = await callJson(app, "/api/settings");
  assert.equal(settings.body.values.logs.level, "debug");
  assert.equal(settings.body.values.logs.file_enabled, true);

  await request();
  const row = await waitFor("a stored access line", async () => {
    const rows = await storedRows();
    return rows.find((entry) => entry.message === "request served") ?? null;
  });
  assert.equal(row.module, "http");
});

test("raising the level stops new lines, and lowering it lets them back in", async () => {
  // A short flush keeps the assertions about *storage* quick; it is also the
  // second live knob this route reconciles.
  const patched = await patchJson(app, "/api/settings", {
    updates: [
      { key: "logs.flush_interval_ms", value: 100 },
      { key: "logs.level", value: "error" },
    ],
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));

  // Let anything queued before the write reach the database, then take a mark.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const mark = await rowCount();

  await request();
  await request();
  await request();
  await new Promise((resolve) => setTimeout(resolve, 600));

  assert.equal(await rowCount(), mark, "a line below the new threshold was still stored");

  const lowered = await patchJson(app, "/api/settings", {
    updates: [{ key: "logs.level", value: "debug" }],
  });
  assert.equal(lowered.status, 200, JSON.stringify(lowered.body));

  await request();
  const back = await waitFor("a line after the level was lowered", async () => {
    const rows = await storedRows();
    return rows.length > mark ? rows[0] ?? null : null;
  });
  assert.equal(back.level, "info");
  assert.equal(back.message, "request served");

  // The override equals the default, so the sparse store drops it; the value in
  // force is the same either way.
  const read = await callJson(app, "/api/settings");
  assert.equal(read.body.values.logs.level, "debug");
});

test("the file sink is on by default and writes the same records as JSONL", async () => {
  const file = path.join(app.stateDir, "logs.jsonl");
  const lines = await waitFor("a written JSONL line", async () => {
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, "utf8");
    return text.trim().length > 0 ? text.trim().split("\n") : null;
  });

  const records = lines.map((line) => JSON.parse(line) as { message: string; module: string });
  assert.ok(
    records.some((record) => record.message === "request served"),
    "the file holds the access line the database has",
  );
});
