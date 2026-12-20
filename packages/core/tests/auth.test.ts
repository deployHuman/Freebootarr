import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-auth-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type AuthModule = typeof import("../src/auth/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type EventsModule = typeof import("../src/events/index.js");

let auth: AuthModule;
let dbmod: DbModule;
let migrations: MigrationsModule;
let events: EventsModule;

const BASE_MS = Date.parse("2026-12-04T12:00:00.000Z");
let nowMs = BASE_MS;

function storeAt(options: { coalesceMs?: number } = {}): InstanceType<AuthModule["TokenStore"]> {
  return new auth.TokenStore({
    clock: () => nowMs,
    ...(options.coalesceMs === undefined ? {} : { lastUsedCoalesceMs: options.coalesceMs }),
  });
}

function advance(ms: number): void {
  nowMs += ms;
}

function rowOf(id: string): Record<string, unknown> {
  const row = dbmod
    .db()
    .prepare("SELECT * FROM api_tokens WHERE id = ?")
    .get(id) as unknown as Record<string, unknown> | undefined;
  assert.ok(row, "token row should exist");
  return row;
}

/** An obvious dummy, never a real secret: valid shape, no server ever issued it. */
function dummyToken(marker: string): string {
  return `fbk_${marker.padStart(12, "0")}_${"0".repeat(43)}`;
}

before(async () => {
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  auth = await import("../src/auth/index.js");
  events = await import("../src/events/index.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

beforeEach(() => {
  nowMs = BASE_MS;
});

test("a generated token verifies, and the secret is returned exactly once", () => {
  const store = storeAt();
  const issued = store.create({ name: "monitoring", scopes: ["read"] }, "test:auth");

  assert.match(issued.secret, /^fbk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  assert.equal(issued.token.prefix, issued.secret.slice(0, 16));
  assert.equal("hash" in issued.token, false);

  const verified = store.verify(issued.secret);
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  assert.equal(verified.token.id, issued.token.id);
  assert.equal(verified.token.name, "monitoring");
  assert.deepEqual(verified.token.scopes, ["read"]);
});

test("a wrong secret and an unknown prefix are refused with the same answer", () => {
  const store = storeAt();
  const issued = store.create({ name: "monitoring", scopes: ["read"] }, "test:auth");

  const wrongSecret = `${issued.token.prefix}_${"A".repeat(43)}`;
  assert.deepEqual(store.verify(wrongSecret), { ok: false, reason: "unknown" });
  assert.deepEqual(store.verify(dummyToken("ffffffffffff")), { ok: false, reason: "unknown" });
  assert.deepEqual(store.verify("not-a-token"), { ok: false, reason: "malformed" });
  assert.deepEqual(store.verify(""), { ok: false, reason: "malformed" });
  assert.deepEqual(store.verify(undefined as unknown as string), { ok: false, reason: "malformed" });
});

test("an expired token is refused, and an unreadable expiry fails closed", () => {
  const store = storeAt();
  const issued = store.create(
    { name: "temporary", scopes: ["read"], expiresAt: new Date(nowMs + 3_600_000).toISOString() },
    "test:auth",
  );

  assert.equal(store.verify(issued.secret).ok, true);
  advance(3_600_000);
  assert.deepEqual(store.verify(issued.secret), { ok: false, reason: "expired" });

  // An invalid expiry must not become a non-expiring token.
  const plaintext = dummyToken("00000000000b");
  assert.throws(() => dbmod
    .db()
    .prepare(
      `INSERT INTO api_tokens (id, name, prefix, hash, scopes_json, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))`,
    )
    .run(
      "legacy-unreadable-expiry",
      "legacy",
      plaintext.slice(0, 16),
      auth.hashToken(plaintext),
      '["read"]',
      new Date(nowMs).toISOString(),
      "not-a-date",
    ), /expected an ISO timestamp/);
  assert.deepEqual(store.verify(plaintext), { ok: false, reason: "unknown" });
});

test("a revoked token fails on the next verification, and revocation is one-way", () => {
  const store = storeAt();
  const issued = store.create({ name: "cli", scopes: ["read", "write"] }, "test:auth");
  assert.equal(store.verify(issued.secret).ok, true);

  const revoked = store.revoke(issued.token.id, "test:auth");
  assert.equal(revoked?.revokedAt, new Date(nowMs).toISOString());
  assert.deepEqual(store.verify(issued.secret), { ok: false, reason: "revoked" });

  advance(60_000);
  const again = store.revoke(issued.token.id, "test:auth");
  assert.equal(again?.revokedAt, revoked?.revokedAt);

  assert.throws(
    () =>
      dbmod
        .db()
        .prepare("UPDATE api_tokens SET revoked_at_ms = NULL WHERE id = ?")
        .run(issued.token.id),
    /one-way/,
  );
  assert.equal(store.revoke("no-such-token", "test:auth"), null);
});

test("scopes deny by default and write implies read", () => {
  const store = storeAt();
  const read = store.create({ name: "monitor", scopes: ["read"] }, "test:auth");
  const write = store.create({ name: "cli", scopes: ["write"] }, "test:auth");

  assert.deepEqual(store.authorize(read.secret, "write"), { ok: false, reason: "scope" });
  assert.equal(store.authorize(read.secret, "read").ok, true);
  assert.equal(store.authorize(write.secret, "read").ok, true);
  assert.equal(store.authorize(write.secret, "write").ok, true);
  assert.deepEqual(store.authorize(write.secret, "admin"), { ok: false, reason: "scope" });

  assert.equal(auth.hasScope(["read"], "write"), false);
  assert.equal(auth.hasScope(["write"], "read"), true);
  assert.equal(auth.hasScope([], "read"), false);
  assert.equal(auth.hasScope(["admin"], "read"), false);
  assert.equal(auth.hasScope(["read"], "admin"), false);
  assert.equal(auth.hasScope(["read"], ""), false);
});

test("a fine grant admits its area, and a blanket grant still admits every fine route", () => {
  const store = storeAt();
  const logs = store.create({ name: "logs", scopes: ["logs"] }, "test:auth");
  const read = store.create({ name: "reader", scopes: ["read"] }, "test:auth");
  const write = store.create({ name: "writer", scopes: ["write"] }, "test:auth");
  const both = store.create({ name: "reader-of-logs", scopes: ["read", "logs"] }, "test:auth");

  // The fine scope admits its own area for reads and writes...
  assert.equal(store.authorize(logs.secret, "logs", "GET").ok, true);
  assert.equal(store.authorize(logs.secret, "logs", "POST").ok, true);
  // ...and nothing else, not even the blanket read requirement.
  assert.deepEqual(store.authorize(logs.secret, "settings", "GET"), { ok: false, reason: "scope" });
  assert.deepEqual(store.authorize(logs.secret, "read", "GET"), { ok: false, reason: "scope" });

  // The compatibility rule: a token minted before the fine vocabulary existed
  // holds only `read`, and must still read every fine route.
  assert.equal(store.authorize(read.secret, "settings", "GET").ok, true);
  assert.equal(store.authorize(read.secret, "logs", "GET").ok, true);
  // It cannot write one, because the blanket grant for a write method is write.
  assert.deepEqual(store.authorize(read.secret, "settings", "PATCH"), { ok: false, reason: "scope" });

  // An old `write` token still reads and writes every fine area.
  assert.equal(store.authorize(write.secret, "settings", "PATCH").ok, true);
  assert.equal(store.authorize(write.secret, "tokens", "GET").ok, true);

  // A fine grant is additive: read+logs may read logs, and the blanket read
  // still admits the token collection — the object rule there narrows the
  // rows, which is why the route asks for authentication only.
  assert.equal(store.authorize(both.secret, "logs", "GET").ok, true);
  assert.equal(store.authorize(both.secret, "tokens", "GET").ok, true);
  // It still cannot mint or revoke, because those are write-method routes.
  assert.deepEqual(store.authorize(both.secret, "tokens", "DELETE"), {
    ok: false,
    reason: "scope",
  });
  // A fine grant with no blanket grant is not a blanket read: logs alone
  // cannot reach a route outside its area.
  assert.deepEqual(store.authorize(logs.secret, "tokens", "GET"), { ok: false, reason: "scope" });
});

test("the admission table is the rule the route table calls, one home", () => {
  assert.equal(auth.hasScope(["logs"], "logs", "GET"), true);
  assert.equal(auth.hasScope(["logs"], "logs", "DELETE"), true);
  assert.equal(auth.hasScope(["logs"], "settings", "GET"), false);
  assert.equal(auth.hasScope(["read"], "settings", "GET"), true);
  assert.equal(auth.hasScope(["read"], "settings", "PATCH"), false);
  assert.equal(auth.hasScope(["write"], "settings", "PATCH"), true);
  assert.equal(auth.hasScope(["write"], "logs", "GET"), true);
  assert.equal(auth.hasScope(["settings"], "read", "GET"), false);
  assert.equal(auth.hasScope(["logs"], "admin", "GET"), false);

  for (const method of ["GET", "HEAD", "POST", "PATCH", "DELETE"]) {
    assert.equal(auth.blanketScopeFor(method), method === "GET" || method === "HEAD" ? "read" : "write");
  }
});

test("a stored scope this build does not know grants nothing, even though the token verifies", () => {
  const store = storeAt();
  const plaintext = dummyToken("00000000000c");
  dbmod
    .db()
    .prepare(
      `INSERT INTO api_tokens (id, name, prefix, hash, scopes_json, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))`,
    )
    .run(
      "legacy-unknown-scope",
      "legacy",
      plaintext.slice(0, 16),
      auth.hashToken(plaintext),
      '["admin","read"]',
      new Date(nowMs).toISOString(),
      null,
    );

  const verified = store.verify(plaintext);
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  // Only the known half survives; the unknown one is dropped at the boundary.
  assert.deepEqual(verified.token.scopes, ["read"]);
  assert.equal(store.authorize(plaintext, "read").ok, true);

  const nothing = storeAt();
  const other = dummyToken("00000000000d");
  dbmod
    .db()
    .prepare(
      `INSERT INTO api_tokens (id, name, prefix, hash, scopes_json, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))`,
    )
    .run(
      "legacy-no-known-scope",
      "legacy",
      other.slice(0, 16),
      auth.hashToken(other),
      '["admin"]',
      new Date(nowMs).toISOString(),
      null,
    );
  assert.equal(nothing.verify(other).ok, true);
  assert.deepEqual(nothing.authorize(other, "read"), { ok: false, reason: "scope" });
  assert.deepEqual(nothing.authorize(other, "logs", "GET"), { ok: false, reason: "scope" });
});

test("the published vocabulary and its definitions agree entry for entry", () => {
  assert.deepEqual(
    auth.TOKEN_SCOPE_DEFINITIONS.map((entry) => entry.name),
    [...auth.TOKEN_SCOPES],
  );
  for (const entry of auth.TOKEN_SCOPE_DEFINITIONS) {
    assert.ok(entry.kind === "blanket" || entry.kind === "fine");
    assert.ok(entry.group.length > 0, `${entry.name} has no group`);
    assert.ok(entry.summary.length > 0, `${entry.name} has no summary`);
  }
  assert.equal(
    auth.TOKEN_SCOPE_DEFINITIONS.find((entry) => entry.name === "read")?.kind,
    "blanket",
  );
  assert.equal(
    auth.TOKEN_SCOPE_DEFINITIONS.find((entry) => entry.name === "tokens")?.group,
    "tokens",
  );
});

test("creation refuses an unknown scope, an empty set, a blank name and a past expiry", () => {
  const store = storeAt();

  assert.throws(
    () => store.create({ name: "x", scopes: ["admin"] }, "test:auth"),
    /unknown scope/,
  );
  assert.throws(() => store.create({ name: "x", scopes: [] }, "test:auth"), /non-empty/);
  assert.throws(() => store.create({ name: "   ", scopes: ["read"] }, "test:auth"), /name/);
  assert.throws(
    () =>
      store.create(
        { name: "x", scopes: ["read"], expiresAt: "2000-01-01T00:00:00.000Z" },
        "test:auth",
      ),
    /future/,
  );
  assert.throws(
    () => store.create({ name: "x", scopes: ["read"], expiresAt: "tomorrow" }, "test:auth"),
    /not a valid timestamp/,
  );
});

test("the stored row holds a sha256, never the plaintext", () => {
  const store = storeAt();
  const issued = store.create({ name: "monitoring", scopes: ["read"] }, "test:auth");
  const row = rowOf(issued.token.id);
  const secretHalf = issued.secret.slice(17);

  for (const value of Object.values(row)) {
    if (typeof value !== "string") continue;
    assert.equal(value.includes(issued.secret), false);
    assert.equal(value.includes(secretHalf), false);
  }

  assert.equal(row.hash, auth.hashToken(issued.secret));
  assert.equal(String(row.hash).length, 64);
});

test("listing returns prefix and timestamps, never a hash or a secret", () => {
  const store = storeAt();
  const issued = store.create({ name: "monitoring", scopes: ["read"] }, "test:auth");
  const listed = store.list();
  const found = listed.find((token) => token.id === issued.token.id);

  assert.ok(found);
  assert.equal("hash" in found, false);
  assert.deepEqual(found.scopes, ["read"]);
  assert.equal(JSON.stringify(listed).includes(issued.secret), false);
  assert.equal(JSON.stringify(listed).includes(auth.hashToken(issued.secret)), false);
  assert.equal(store.get(issued.token.id)?.prefix, issued.token.prefix);
});

test("last-used is written once per window, not on every verification", () => {
  const store = storeAt({ coalesceMs: 60_000 });
  const issued = store.create({ name: "monitoring", scopes: ["read"] }, "test:auth");
  assert.equal(rowOf(issued.token.id).last_used_at, null);

  assert.equal(store.verify(issued.secret).ok, true);
  const first = rowOf(issued.token.id).last_used_at;
  assert.equal(typeof first, "string");

  advance(1_000);
  assert.equal(store.verify(issued.secret).ok, true);
  assert.equal(rowOf(issued.token.id).last_used_at, first);

  advance(60_000);
  assert.equal(store.verify(issued.secret).ok, true);
  assert.notEqual(rowOf(issued.token.id).last_used_at, first);
});

test("issuance and revocation append an event that never carries the secret", () => {
  const store = storeAt();
  const issued = store.create({ name: "monitoring", scopes: ["read"] }, "test:auth");
  store.revoke(issued.token.id, "test:auth");

  const created = events.listEvents({ type: "auth.token.created", limit: 100 });
  const revoked = events.listEvents({ type: "auth.token.revoked", limit: 100 });
  assert.ok(created.some((event) => event.subjectId === null && event.payload.id === issued.token.id));
  assert.ok(revoked.some((event) => event.payload.id === issued.token.id));

  const serialised = JSON.stringify([created, revoked]);
  assert.equal(serialised.includes(issued.secret), false);
  assert.equal(serialised.includes(issued.secret.slice(17)), false);
});

test("digests compare in constant-time form and a length mismatch is a refusal", () => {
  const digest = auth.hashToken(dummyToken("0000000000aa"));
  assert.equal(auth.hashesMatch(digest, digest), true);
  assert.equal(auth.hashesMatch(digest, auth.hashToken(dummyToken("0000000000bb"))), false);
  assert.equal(auth.hashesMatch(digest, "short"), false);
});
