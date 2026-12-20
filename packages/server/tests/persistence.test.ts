import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-persistence-routes-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server | null = null;
let base = "";
const logged: string[] = [];

function listen(instance: http.Server): Promise<string> {
  return new Promise((resolve) => {
    instance.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(instance.address() as { port: number }).port}`);
    });
  });
}

async function start(): Promise<void> {
  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null, log: (line) => logged.push(line) });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  base = await listen(server);
}

async function stop(): Promise<void> {
  if (server === null) return;
  const instance = server;
  server = null;
  await new Promise<void>((resolve) => instance.close(() => resolve()));
}

interface Reply {
  status: number;
  data: any;
  text: string;
}

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const text = await response.text();
  return {
    status: response.status,
    data: text === "" ? null : (JSON.parse(text) as unknown),
    text,
  };
}

function post(route: string, body: unknown): Promise<Reply> {
  return call(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
});

after(async () => {
  await stop();
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("a decision, a wanted item and a settings override survive a restart", async () => {
  await start();

  const decision = await post("/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "persist-movie",
    subjectName: "Persist Movie",
    action: "grab",
    outcome: "approved",
  });
  assert.equal(decision.status, 201);

  const wanted = await post("/api/wanted", {
    domainId: "movie.feature",
    subjectId: "persist-wanted",
    subjectName: "Persist Wanted",
  });
  assert.equal(wanted.status, 201);

  const settings = await call("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updates: [{ key: "min_score", value: 0.42, note: "restart" }] }),
  });
  assert.equal(settings.status, 200);

  await stop();
  core.closeDb();
  (await import("../src/wanted.js")).resetWantedStore();

  await start();

  const decisions = await call("/api/decisions?subjectId=persist-movie");
  assert.equal(decisions.status, 200);
  assert.equal(decisions.data.decisions.length, 1);
  assert.equal(decisions.data.decisions[0].id, decision.data.decision.id);
  assert.equal(decisions.data.decisions[0].outcome, "approved");

  const wantedList = await call("/api/wanted?domainId=movie.feature");
  assert.equal(wantedList.status, 200);
  const restored = wantedList.data.items.find(
    (item: any) => item.subjectId === "persist-wanted",
  );
  assert.ok(restored, "the wanted item must survive");
  assert.equal(restored.id, wanted.data.item.id);
  assert.equal(restored.subjectName, "Persist Wanted");

  const settingsAfter = await call("/api/settings");
  const minScore = settingsAfter.data.settings.find(
    (setting: any) => setting.key === "min_score",
  );
  assert.equal(minScore.isOverride, true);
  assert.equal(minScore.value, 0.42);
  assert.equal(minScore.updatedBy, "ui:local");

  await stop();
});

test("a corrupt wanted file is a generic 500 with the detail only in the log", async () => {
  const wantedFile = path.join(stateDir, "wanted", "items.json");
  assert.ok(fs.existsSync(wantedFile), "the previous test must have written a wanted file");
  fs.writeFileSync(wantedFile, "{ this is not json");
  (await import("../src/wanted.js")).resetWantedStore();

  await start();
  const reply = await call("/api/wanted/domains");

  assert.equal(reply.status, 500);
  assert.deepEqual(reply.data, { error: { message: "internal error" } });
  assert.equal(reply.text.includes("corrupt"), false, "the response must not explain the file");
  assert.equal(reply.text.includes(wantedFile), false, "the response must not name the file");
  assert.ok(
    logged.some((line) => line.includes("corrupt") && line.includes(wantedFile)),
    "the detail must reach the log",
  );
  assert.equal((await call("/api/setup")).status, 200, "other routes do not open the Wanted store");

  await stop();
});
