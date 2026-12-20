/**
 * The token routes, mounted the way `app.ts` will mount them.
 *
 * `app.ts` belongs to another workstream, so this test builds the same router
 * around `handleTokens` that the app will: the same URL parsing, the same
 * error envelope, and — the point of the file — the same guard. Two loopback
 * servers use one real `TokenStore` over a migrated `mkdtemp` database: one
 * with `auth.enabled` on and one with it off, because the bootstrap rule only
 * exists in one of them.
 *
 * It covers the promise the module makes: the secret appears in the create
 * response and nowhere else (not in the list, not in an event payload), a
 * revoked token dies inside the guard, scopes are enforced, expiry is read
 * from the row, and the bootstrap window is exactly "loopback, no credential,
 * no live token".
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

// Kept inside the repository rather than `os.tmpdir()`: the suite writes only
// where the repository already expects state, and `.state/` is ignored.
const STATE_ROOT = path.join(process.cwd(), ".state");
fs.mkdirSync(STATE_ROOT, { recursive: true });
const stateDir = fs.mkdtempSync(path.join(STATE_ROOT, "tokens-test-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type TokensModule = typeof import("../src/tokens.js");
type AuthModule = typeof import("../src/auth.js");
type HttpModule = typeof import("../src/http.js");
type TokenStore = import("@freebootarr/core").TokenStore;

interface Reply {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
  text: string;
}

interface TokenJson {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

/** The listable shape, field for field: nothing else may appear. */
const TOKEN_FIELDS = [
  "createdAt",
  "expiresAt",
  "id",
  "lastUsedAt",
  "name",
  "prefix",
  "revokedAt",
  "scopes",
];

const SECRET_PATTERN = /^fbk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;
/** Fixed so an expiry crosses on purpose rather than after a sleep. */
const BASE_MS = Date.parse("2026-12-04T12:00:00.000Z");

let core: Core;
let tokens: TokensModule;
let authModule: AuthModule;
let httpModule: HttpModule;

let store: TokenStore;
let clockMs = BASE_MS;

let enabledServer: http.Server;
let disabledServer: http.Server;
let enabled: string;
let disabled: string;

let writeSecret: string;
let writeId: string;
let readSecret: string;
let adminSecret: string;

function listen(guardEnabled: boolean): Promise<{ server: http.Server; base: string }> {
  const deps: import("../src/tokens.js").TokenDeps = {
    store,
    auth: authModule.createAuth({ authority: store, enabled: guardEnabled }),
    enabled: guardEnabled,
  };

  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void tokens
      .handleTokens(request, response, url, url.pathname, request.method ?? "GET", deps)
      .then((handled) => {
        if (!handled) httpModule.send(response, 404, { error: { message: "not found" } });
      })
      .catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof httpModule.HttpError) {
          httpModule.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        httpModule.send(response, 500, { error: { message: "internal error" } });
      });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as { port: number };
      resolve({ server, base: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function call(
  base: string,
  method: string,
  route: string,
  options: { token?: string; body?: unknown; rawBody?: string } = {},
): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;

  const init: RequestInit = { method, headers };
  if (options.rawBody !== undefined) {
    headers["content-type"] = "application/json";
    init.body = options.rawBody;
  } else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  const response = await fetch(`${base}${route}`, init);
  const text = await response.text();
  const body = text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>);
  return { status: response.status, headers: response.headers, body, text };
}

function tokenJson(value: unknown): TokenJson {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), "a token object");
  return value as TokenJson;
}

function secretOf(reply: Reply): string {
  const secret = reply.body.secret;
  assert.equal(typeof secret, "string", "the create response must carry the secret");
  return secret as string;
}

function revokeAllLive(): void {
  for (const token of store.list()) {
    if (token.revokedAt === null) store.revoke(token.id, "test:setup");
  }
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  tokens = await import("../src/tokens.js");
  authModule = await import("../src/auth.js");
  httpModule = await import("../src/http.js");

  store = new core.TokenStore({ clock: () => clockMs, lastUsedCoalesceMs: 0 });

  const withGuard = await listen(true);
  const withoutGuard = await listen(false);
  enabledServer = withGuard.server;
  disabledServer = withoutGuard.server;
  enabled = withGuard.base;
  disabled = withoutGuard.base;
});

after(async () => {
  if (core === undefined) return;
  if (enabledServer !== undefined) await close(enabledServer);
  if (disabledServer !== undefined) await close(disabledServer);
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
  // Only succeeds if this test created `.state` and nothing else lives there.
  try {
    fs.rmdirSync(STATE_ROOT);
  } catch {
    // Another test or a dev run owns the directory; leave it alone.
  }
});

test("the scope vocabulary is public: a constant, not a record", async () => {
  const reply = await call(enabled, "GET", "/api/tokens/scopes");
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body.scopes, [
    "read",
    "write",
    "logs",
    "settings",
    "plugins",
    "tokens",
  ]);
  const definitions = reply.body.definitions as { name: string; kind: string; group: string }[];
  assert.deepEqual(
    definitions.map((entry) => entry.name),
    reply.body.scopes,
    "every published scope has a definition",
  );
  assert.equal(definitions.find((entry) => entry.name === "read")?.kind, "blanket");
  assert.equal(definitions.find((entry) => entry.name === "logs")?.kind, "fine");
});

test("a disabled guard mints a token and returns the secret exactly once", async () => {
  const reply = await call(disabled, "POST", "/api/tokens", {
    body: { name: "dashboard", scopes: ["read", "write"] },
  });
  assert.equal(reply.status, 201);

  const secret = secretOf(reply);
  assert.match(secret, SECRET_PATTERN);
  assert.equal(reply.body.shownOnce, true);
  assert.equal(typeof reply.body.notice, "string");

  const token = tokenJson(reply.body.token);
  writeSecret = secret;
  writeId = token.id;

  assert.equal(token.name, "dashboard");
  assert.deepEqual(token.scopes, ["read", "write"]);
  assert.equal(token.expiresAt, null);
  assert.equal(token.revokedAt, null);
  assert.ok(secret.startsWith(`${token.prefix}_`), "the prefix identifies the secret");
  assert.deepEqual(Object.keys(token).sort(), TOKEN_FIELDS, "the record carries no hash and no secret");
});

test("the list never carries the secret or the hash, and the hash is what is stored", async () => {
  const reply = await call(disabled, "GET", "/api/tokens");
  assert.equal(reply.status, 200);
  assert.equal(reply.body.scope, "all", "no guard means no identity to filter against");

  const list = reply.body.tokens as unknown[];
  assert.ok(list.some((entry) => tokenJson(entry).id === writeId));
  assert.equal(reply.text.includes(writeSecret), false, "the plaintext must not be listable");

  const row = core
    .db()
    .prepare("SELECT hash FROM api_tokens WHERE id = ?")
    .get(writeId) as unknown as { hash: string } | undefined;
  assert.ok(row, "the row exists");
  assert.match(row.hash, /^[0-9a-f]{64}$/);
  assert.equal(reply.text.includes(row.hash), false, "the hash must not be listable");
  assert.notEqual(row.hash, writeSecret);
});

test("the issuance event records the id and prefix, never the secret", async () => {
  const events = core.listEvents({ type: "auth.token.created" });
  const event = events.find((entry) => entry.payload.id === writeId);
  assert.ok(event, "a token creation appends an event");
  assert.equal(event.actor, "ui:local", "no credential can only mean the guard is off");
  assert.equal(event.payload.prefix, writeSecret.slice(0, 16));
  assert.equal(JSON.stringify(event).includes(writeSecret), false);
});

test("a malformed body is a 400 that names the field", async () => {
  const noName = await call(disabled, "POST", "/api/tokens", {
    body: { name: "   ", scopes: ["read"] },
  });
  assert.equal(noName.status, 400);
  assert.match(String((noName.body.error as Record<string, unknown>).message), /name/);

  const badScope = await call(disabled, "POST", "/api/tokens", {
    body: { name: "root", scopes: ["root"] },
  });
  assert.equal(badScope.status, 400);
  assert.match(String((badScope.body.error as Record<string, unknown>).message), /unknown scope/);

  const pastExpiry = await call(disabled, "POST", "/api/tokens", {
    body: { name: "late", scopes: ["read"], expiresAt: "2020-01-01T00:00:00.000Z" },
  });
  assert.equal(pastExpiry.status, 400);
  assert.match(String((pastExpiry.body.error as Record<string, unknown>).message), /future/);

  const notAnObject = await call(disabled, "POST", "/api/tokens", { rawBody: '"nope"' });
  assert.equal(notAnObject.status, 400);
  assert.match(String((notAnObject.body.error as Record<string, unknown>).message), /object/);
});

test("with the guard on, a read token may list its own row but cannot mint", async () => {
  const created = await call(disabled, "POST", "/api/tokens", {
    body: { name: "monitor", scopes: ["read"] },
  });
  assert.equal(created.status, 201);
  readSecret = secretOf(created);

  const list = await call(enabled, "GET", "/api/tokens", { token: readSecret });
  assert.equal(list.status, 200);
  assert.equal(list.body.scope, "own", "read is not the tokens grant");
  assert.equal((list.body.tokens as unknown[]).length, 1);

  const mint = await call(enabled, "POST", "/api/tokens", {
    token: readSecret,
    body: { name: "escalation", scopes: ["write"] },
  });
  assert.equal(mint.status, 403);
  const error = mint.body.error as Record<string, unknown>;
  assert.deepEqual(error.details, { required: "tokens" });
});

test("with the guard on and a token in the store, no credential is a 401", async () => {
  const list = await call(enabled, "GET", "/api/tokens");
  assert.equal(list.status, 401);
  assert.deepEqual(list.body, {
    error: { message: "unauthorized; a valid API token is required" },
  });

  const mint = await call(enabled, "POST", "/api/tokens", {
    body: { name: "stranger", scopes: ["read"] },
  });
  assert.equal(mint.status, 401, "an existing token closes the bootstrap window");
});

test("a write token mints through the guarded route and the new token works", async () => {
  const reply = await call(enabled, "POST", "/api/tokens", {
    token: writeSecret,
    body: { name: "automation", scopes: ["write"] },
  });
  assert.equal(reply.status, 201);
  const secret = secretOf(reply);
  const token = tokenJson(reply.body.token);

  const list = await call(enabled, "GET", "/api/tokens", { token: secret });
  assert.equal(list.status, 200);

  const issued = core
    .listEvents({ type: "auth.token.created" })
    .find((entry) => entry.payload.id === token.id);
  assert.ok(issued, "the mint is audited");
  assert.equal(
    issued.actor,
    `token:${writeSecret.slice(0, 16)}`,
    "the actor is the token that minted it, by prefix",
  );

  // Mint an enumerator while the guard is off; the `tokens` grant is what the
  // object rule needs to touch another row.
  const admin = await call(disabled, "POST", "/api/tokens", {
    body: { name: "enumerator", scopes: ["tokens", "write"] },
  });
  assert.equal(admin.status, 201);
  adminSecret = secretOf(admin);

  // The minted token revokes itself: own row, blanket write, allowed.
  const revoke = await call(enabled, "DELETE", `/api/tokens/${token.id}`, { token: secret });
  assert.equal(revoke.status, 200);
  const revoked = tokenJson(revoke.body.token);
  assert.equal(typeof revoked.revokedAt, "string");

  // Self-revocation records the caller's own prefix, not the row id and not
  // `ui:local`.
  const revocation = core
    .listEvents({ type: "auth.token.revoked" })
    .find((entry) => entry.payload.id === token.id);
  assert.ok(revocation, "the revocation is audited");
  assert.equal(revocation.actor, `token:${secret.slice(0, 16)}`);

  const after = await call(enabled, "GET", "/api/tokens", { token: secret });
  assert.equal(after.status, 401, "a revoked token fails verification inside the guard");
});

test("revocation is one-way in the route too: a second delete leaves the timestamp", async () => {
  const id = (store.list().find((token) => token.name === "automation") ?? { id: "" }).id;
  assert.notEqual(id, "");

  const first = tokenJson((await call(enabled, "DELETE", `/api/tokens/${id}`, { token: adminSecret })).body.token);
  const second = await call(enabled, "DELETE", `/api/tokens/${id}`, { token: adminSecret });
  assert.equal(second.status, 200);
  assert.equal(tokenJson(second.body.token).revokedAt, first.revokedAt);
});

test("an unknown id revokes nothing and says so", async () => {
  const reply = await call(enabled, "DELETE", "/api/tokens/not-a-token", { token: adminSecret });
  assert.equal(reply.status, 404);
  assert.deepEqual((reply.body.error as Record<string, unknown>).details, { tokenId: "not-a-token" });
});

test("a blanket write token may not revoke another client's row", async () => {
  const other = (store.list().find((token) => token.name === "monitor") ?? { id: "" }).id;
  assert.notEqual(other, "");

  const refused = await call(enabled, "DELETE", `/api/tokens/${other}`, { token: writeSecret });
  assert.equal(refused.status, 403);
  assert.deepEqual((refused.body.error as Record<string, unknown>).details, { required: "tokens" });
});

test("a known path with the wrong verb is a 405 with an Allow header", async () => {
  const collection = await call(disabled, "PUT", "/api/tokens");
  assert.equal(collection.status, 405);
  assert.equal(collection.headers.get("allow"), "GET, POST");

  const vocabulary = await call(disabled, "DELETE", "/api/tokens/scopes");
  assert.equal(vocabulary.status, 405);
  assert.equal(vocabulary.headers.get("allow"), "GET");
});

test("an unknown sub-route is a 404, not the parent's answer", async () => {
  const reply = await call(disabled, "GET", "/api/tokens/one/two");
  assert.equal(reply.status, 404);
});

test("an expired token authenticated once and is refused after the clock passes it", async () => {
  const created = await call(disabled, "POST", "/api/tokens", {
    body: {
      name: "short-lived",
      scopes: ["read"],
      expiresAt: new Date(clockMs + 60_000).toISOString(),
    },
  });
  assert.equal(created.status, 201);
  const secret = secretOf(created);

  const before = await call(enabled, "GET", "/api/tokens", { token: secret });
  assert.equal(before.status, 200);

  clockMs += 120_000;
  const expired = await call(enabled, "GET", "/api/tokens", { token: secret });
  assert.equal(expired.status, 401);
});

test("bootstrap: loopback plus no credential plus no live token mints the first one", async () => {
  revokeAllLive();
  assert.deepEqual(
    store.list().filter((token) => token.revokedAt === null && token.expiresAt === null),
    [],
    "the setup leaves no live token",
  );

  // A presented credential is checked, never ignored: a bad one cannot bootstrap.
  const bad = await call(enabled, "POST", "/api/tokens", {
    token: `fbk_${"0".repeat(12)}_${"0".repeat(43)}`,
    body: { name: "intruder", scopes: ["write"] },
  });
  assert.equal(bad.status, 401);

  // Listing is not part of the bootstrap: only the mint that ends it is.
  const list = await call(enabled, "GET", "/api/tokens");
  assert.equal(list.status, 401);

  const minted = await call(enabled, "POST", "/api/tokens", {
    body: { name: "first", scopes: ["read", "write"] },
  });
  assert.equal(minted.status, 201);
  const secret = secretOf(minted);
  assert.equal(minted.body.shownOnce, true);

  const works = await call(enabled, "GET", "/api/tokens", { token: secret });
  assert.equal(works.status, 200);

  const event = core
    .listEvents({ type: "auth.token.created" })
    .find((entry) => entry.payload.id === tokenJson(minted.body.token).id);
  assert.ok(event);
  assert.equal(event.actor, "bootstrap:loopback");

  const closed = await call(enabled, "POST", "/api/tokens", {
    body: { name: "second", scopes: ["read"] },
  });
  assert.equal(closed.status, 401, "one live token closes the window");
});
