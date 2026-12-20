import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { LogRecord } from "@freebootarr/core";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-access-log-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_LOG_FILE;

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;

const records: LogRecord[] = [];
const sink = {
  write(batch: readonly LogRecord[]): void {
    records.push(...batch);
  },
};

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  const logger = core.createLogger({
    module: "http.test",
    level: "info",
    sinks: [sink],
    flushIntervalMs: 0,
  });

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null, logger });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

beforeEach(() => {
  records.length = 0;
});

function accessLines(): LogRecord[] {
  return records.filter((record) => record.message === "request served");
}

test("one request writes exactly one access line with method, path, status and ms", async () => {
  const response = await fetch(`${base}/health`);
  assert.equal(response.status, 200);
  await response.text();
  await core.flushLogs();

  const lines = accessLines();
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.ok(line);
  assert.equal(line.level, "info");
  assert.equal(line.context?.method, "GET");
  assert.equal(line.context?.path, "/health");
  assert.equal(line.context?.status, 200);
  assert.equal(typeof line.context?.ms, "number");
  assert.ok(Number.isFinite(line.context?.ms));
});

test("a 404 still produces one access line", async () => {
  const response = await fetch(`${base}/no-such-route`);
  assert.equal(response.status, 404);
  await response.text();
  await core.flushLogs();

  const lines = accessLines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.context?.path, "/no-such-route");
  assert.equal(lines[0]?.context?.status, 404);
});

test("the access line records the pathname and never the query string", async () => {
  const response = await fetch(`${base}/api/logs?level=secret`);
  assert.equal(response.status, 400);
  await response.text();
  await core.flushLogs();

  const lines = accessLines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.context?.path, "/api/logs");
  assert.ok(!String(lines[0]?.context?.path).includes("?"));
  assert.ok(!JSON.stringify(lines[0]?.context).includes("secret"));
});
