/**
 * A token's scope has to mean something.
 *
 * The guard proves a token is valid. Whether it may *do* the thing asked is a
 * second question, and for a while the composition asked only the first: a token
 * minted `read` could POST settings, which makes the scope vocabulary decorative
 * and the `read` label a lie to whoever minted it.
 *
 * The rule this pins: a route in `ROUTE_SCOPES` requires its fine grant, or
 * the blanket grant for the method; a route outside the table requires the
 * method's blanket grant alone. The fallback is the compatibility rule: a
 * token minted `read` before the fine vocabulary existed still reads a fine
 * read route, and a `write` token still writes one. Route-specific object
 * rules (which token row a caller may name) live with the route, in
 * `tokens.ts`.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-auth-scope-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;
process.env.FREEBOOTARR_SKIP_MIGRATIONS = "0";

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;
let readToken: string;
let writeToken: string;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  // Auth on: the point is what the guard does, not what it does when idle.
  const enabled = core.writeSettings([{ key: "auth.enabled", value: true }], "test:scope");
  assert.equal(enabled.ok, true, "could not enable auth for the test");

  const store = new core.TokenStore();
  // `.secret` is the bearer string and exists only here; `.token` is the record.
  readToken = store.create({ name: "reader", scopes: ["read"] }, "test:scope").secret;
  writeToken = store.create({ name: "writer", scopes: ["read", "write"] }, "test:scope").secret;

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(stateDir, { recursive: true, force: true });
});

async function call(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: any }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text.length === 0 ? null : JSON.parse(text) };
}

test("a request with no token is refused now that auth is on", async () => {
  const result = await call("GET", "/api/features");
  assert.equal(result.status, 401);
});

test("a read token can read", async () => {
  const result = await call("GET", "/api/features", readToken);
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.json.features) || Array.isArray(result.json));
});

test("a read token cannot write", async () => {
  // The whole point: valid token, insufficient scope, refused.
  const result = await call("POST", "/api/settings", readToken, { updates: [] });
  assert.equal(result.status, 403, `expected 403, got ${result.status}: ${JSON.stringify(result.json)}`);
  assert.match(JSON.stringify(result.json), /scope/);
});

test("a write token can write", async () => {
  const result = await call("PATCH", "/api/settings", writeToken, { updates: [] });
  assert.notEqual(result.status, 403);
  assert.notEqual(result.status, 401);
});

test("flipping the switch takes effect without a restart", async () => {
  // A security switch that needs a redeploy is a switch an operator believes is
  // on while every guarded route is still open.
  const off = core.writeSettings([{ key: "auth.enabled", value: false }], "test:scope");
  assert.equal(off.ok, true);
  assert.equal((await call("GET", "/api/features")).status, 200, "auth off should allow");

  const on = core.writeSettings([{ key: "auth.enabled", value: true }], "test:scope");
  assert.equal(on.ok, true);
  assert.equal(
    (await call("GET", "/api/features")).status,
    401,
    "auth on must refuse a tokenless request on the next request, not the next process",
  );
});

test("the health route stays public", async () => {
  const result = await call("GET", "/health");
  assert.equal(result.status, 200);
});

test("a bogus token is refused and never echoed", async () => {
  const result = await call("GET", "/api/features", "fbk_000000000000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(result.status, 401);
  assert.ok(!JSON.stringify(result.json).includes("fbk_000000000000"));
});

test("the route table names a fine grant per area and falls back to the method", async () => {
  // Imported here, after the state directory is set, so a pure table lookup
  // does not pull the core module in before the test's environment exists.
  const { fineScopeFor, requiredScope } = await import("../src/auth.js");

  assert.equal(requiredScope("/api/logs", "GET"), "logs");
  assert.equal(requiredScope("/api/logs/stats", "GET"), "logs");
  assert.equal(requiredScope("/api/settings", "GET"), "settings");
  assert.equal(requiredScope("/api/settings/history", "GET"), "settings");
  assert.equal(requiredScope("/api/plugins", "GET"), "plugins");
  assert.equal(requiredScope("/api/plugins/host", "POST"), "plugins");
  assert.equal(requiredScope("/api/tokens", "GET"), "tokens");
  assert.equal(requiredScope("/api/tokens/abc", "DELETE"), "tokens");

  // A route with no fine grant falls back to the method: GET and HEAD read,
  // everything else writes. The prefix must be a whole segment, so a route
  // that merely starts with the same characters is not captured.
  assert.equal(requiredScope("/api/features", "GET"), "read");
  assert.equal(requiredScope("/api/features", "HEAD"), "read");
  assert.equal(requiredScope("/api/features", "POST"), "write");
  assert.equal(requiredScope("/api/settingsx", "GET"), "read");
  assert.equal(fineScopeFor("/api/auth/status"), undefined);
  assert.equal(fineScopeFor("/api/logs"), "logs");
  assert.equal(fineScopeFor("/api/logs/"), "logs");
});
