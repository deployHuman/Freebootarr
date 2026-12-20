import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { ApiToken, Logger, TokenScope } from "@freebootarr/core";
import {
  callerOf,
  coarseScope,
  createAuth,
  handleAuthStatus,
  tokenCensus,
  type AuthStatusDeps,
  type TokenAuthority,
  type VerifiedToken,
} from "../src/auth.js";
import { send } from "../src/http.js";

/**
 * The guard is tested over a real HTTP server with a fake authority: the store
 * itself (sha256, expiry, revocation, coalescing) is covered by the core suite,
 * and this file is about the contract a route sees.
 */

interface Recorded {
  message: string;
  context?: Record<string, unknown>;
}

const records: Recorded[] = [];

function makeLogger(): Logger {
  const record = (message: string, context?: Record<string, unknown>): void => {
    records.push({ message, ...(context === undefined ? {} : { context }) });
  };
  const logger: Logger = {
    module: "auth.test",
    trace: () => undefined,
    debug: () => undefined,
    info: record,
    warn: record,
    error: record,
    fatal: record,
    child: () => logger,
    logError: () => undefined,
  };
  return logger;
}

/** Obvious dummies: valid shape, issued by nobody. */
const READ_TOKEN = `fbk_00000000000a_${"0".repeat(43)}`;
const WRITE_TOKEN = `fbk_00000000000b_${"1".repeat(43)}`;
const EXPIRED_TOKEN = `fbk_00000000000c_${"2".repeat(43)}`;
const REVOKED_TOKEN = `fbk_00000000000d_${"3".repeat(43)}`;
const FINE_TOKEN = `fbk_00000000000e_${"4".repeat(43)}`;
const TOKENS_TOKEN = `fbk_00000000000f_${"5".repeat(43)}`;
const MALFORMED_TOKEN = "not-a-token";

const seen: string[] = [];
const asked: { required?: string; method?: string }[] = [];

const GRANTS: Readonly<Record<string, readonly TokenScope[]>> = {
  [READ_TOKEN]: ["read"],
  [WRITE_TOKEN]: ["read", "write"],
  [FINE_TOKEN]: ["logs"],
  [TOKENS_TOKEN]: ["tokens", "read"],
};

function statusRow(id: string, overrides: Partial<ApiToken> = {}): ApiToken {
  return {
    id,
    name: id,
    prefix: `fbk_${id.padEnd(12, "0").slice(0, 12)}`,
    scopes: ["read"],
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

const STATUS_ROWS = [
  statusRow("live"),
  statusRow("expired", { expiresAt: "2026-12-04T00:00:00.000Z" }),
  statusRow("revoked", { revokedAt: "2026-12-04T01:00:00.000Z" }),
];

function tokenFor(id: string, scopes: readonly TokenScope[]): VerifiedToken {
  return { id, name: id, prefix: `fbk_${id.padEnd(12, "0").slice(0, 12)}`, scopes };
}

/** The core rule, restated here only because this file uses a fake store. */
function permits(scopes: readonly string[], required: string | undefined, method: string): boolean {
  if (required === undefined) return true;
  if (scopes.includes(required)) return true;
  if (required === "read") return scopes.includes("write");
  if (required === "write") return false;
  const blanket = method === "GET" || method === "HEAD" ? "read" : "write";
  return scopes.includes(blanket) || (blanket === "read" && scopes.includes("write"));
}

const authority: TokenAuthority = {
  authorize(presented: string, required?: string, method?: string) {
    seen.push(presented);
    asked.push({
      ...(required === undefined ? {} : { required }),
      ...(method === undefined ? {} : { method }),
    });
    const scopes = GRANTS[presented];
    if (scopes !== undefined) {
      return permits(scopes, required, method ?? "GET")
        ? { ok: true, token: tokenFor(`tok-${scopes.join("-")}`, scopes) }
        : { ok: false, reason: "scope" };
    }
    if (presented === EXPIRED_TOKEN) return { ok: false, reason: "expired" };
    if (presented === REVOKED_TOKEN) return { ok: false, reason: "revoked" };
    if (!presented.startsWith("fbk_")) return { ok: false, reason: "malformed" };
    return { ok: false, reason: "unknown" };
  },
};

const disabledAuthority: TokenAuthority = {
  authorize() {
    throw new Error("a disabled guard must not consult the token store");
  },
};

let server: http.Server;
let base: string;
let statusEnabled = true;

before(async () => {
  const logger = makeLogger();
  const enabled = createAuth({ authority, enabled: true, logger });
  const disabled = createAuth({ authority: disabledAuthority, enabled: false, logger });
  const statusDeps: AuthStatusDeps = {
    auth: enabled,
    enabled: () => statusEnabled,
    tokens: { list: () => STATUS_ROWS, now: () => "2026-12-05T12:00:00.000Z" },
  };

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (
      handleAuthStatus(request, response, url, url.pathname, request.method ?? "GET", statusDeps)
    ) {
      return;
    }
    const open = url.pathname.startsWith("/open");
    const guard = open ? disabled : enabled;
    // `/api/` paths mimic the app's blanket guard: the method decides the
    // requested scope and the guard resolves a fine grant from its table.
    const scope = url.pathname.startsWith("/api/")
      ? coarseScope(request.method ?? "GET")
      : url.pathname.startsWith("/write")
        ? "write"
        : url.pathname.startsWith("/read")
          ? "read"
          : undefined;

    const outcome = guard.require(request, url, scope);
    if (guard.deny(response, outcome)) return;
    send(response, 200, {
      ok: true,
      token: outcome.ok ? outcome.token : null,
      caller: callerOf(request, !open),
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  seen.length = 0;
  asked.length = 0;
});

interface Reply {
  status: number;
  data: unknown;
}

async function call(route: string, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(`${base}${route}`, { headers });
  const data = (await response.json());
  return { status: response.status, data };
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

test("with authentication disabled an unauthenticated request is allowed and the store is never consulted", async () => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const reply = await call("/open/read");
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.data, {
      ok: true,
      token: null,
      caller: { actor: "ui:local", scopes: [], authenticated: false },
    });
  }
  assert.equal(seen.length, 0);

  const disabledLines = records.filter((entry) => entry.message.includes("authentication disabled"));
  assert.equal(disabledLines.length, 1, "the disabled decision is logged once, not per request");
});

test("the enabled decision is logged once at startup too", () => {
  const enabledLines = records.filter((entry) => entry.message.includes("authentication enabled"));
  assert.equal(enabledLines.length, 1);
});

test("a bearer header authenticates and passes the token through", async () => {
  const reply = await call("/read", bearer(READ_TOKEN));
  assert.equal(reply.status, 200);
  const body = reply.data as { token: { id: string; scopes: string[] } };
  assert.equal(body.token.id, "tok-read");
  assert.deepEqual(body.token.scopes, ["read"]);
});

test("?apikey= authenticates, because Seerr and Bazarr only know the query form", async () => {
  const reply = await call(`/read?apikey=${encodeURIComponent(READ_TOKEN)}`);
  assert.equal(reply.status, 200);
  assert.deepEqual((reply.data as { token: { id: string } }).token.id, "tok-read");
});

test("X-Api-Key authenticates for clients that use the *arr header", async () => {
  const reply = await call("/write", { "x-api-key": WRITE_TOKEN });
  assert.equal(reply.status, 200);
  assert.equal((reply.data as { token: { id: string } }).token.id, "tok-read-write");
});

test("no token is a 401 with the standard body", async () => {
  const reply = await call("/read");
  assert.equal(reply.status, 401);
  assert.deepEqual(reply.data, {
    error: { message: "unauthorized; a valid API token is required" },
  });
  assert.equal(seen.length, 0);
});

test("malformed, unknown, expired and revoked tokens are one indistinguishable 401", async () => {
  const replies = await Promise.all([
    call("/read", bearer(MALFORMED_TOKEN)),
    call("/read", bearer("fbk_ffffffffffff_" + "9".repeat(43))),
    call("/read", bearer(EXPIRED_TOKEN)),
    call("/read", bearer(REVOKED_TOKEN)),
  ]);

  for (const reply of replies) {
    assert.equal(reply.status, 401);
    assert.deepEqual(reply.data, replies[0]?.data);
  }
  const serialised = JSON.stringify(replies.map((reply) => reply.data));
  for (const token of [EXPIRED_TOKEN, REVOKED_TOKEN]) {
    assert.equal(serialised.includes(token), false);
  }
});

test("a read token is refused a write route with a 403 that names the scope", async () => {
  const reply = await call("/write", bearer(READ_TOKEN));
  assert.equal(reply.status, 403);
  assert.deepEqual(reply.data, {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: { required: "write" },
    },
  });
  assert.equal(JSON.stringify(reply.data).includes(READ_TOKEN), false);
});

test("the header wins when a query parameter is also present", async () => {
  const reply = await call(`/read?apikey=${encodeURIComponent(WRITE_TOKEN)}`, bearer(READ_TOKEN));
  assert.equal(reply.status, 200);
  assert.equal((reply.data as { token: { id: string } }).token.id, "tok-read");
});

test("a present but unparsable Authorization header does not fall back to the query", async () => {
  const reply = await call(`/read?apikey=${encodeURIComponent(WRITE_TOKEN)}`, {
    authorization: "Basic dXNlcjpwYXNz",
  });
  assert.equal(reply.status, 401);
});

test("the guard never writes the presented token to its log", async () => {
  await call(`/read?apikey=${encodeURIComponent(READ_TOKEN)}`);
  await call("/read", bearer(REVOKED_TOKEN));
  await call("/write", bearer(READ_TOKEN));

  const serialised = JSON.stringify(records);
  for (const token of [READ_TOKEN, WRITE_TOKEN, EXPIRED_TOKEN, REVOKED_TOKEN, MALFORMED_TOKEN]) {
    assert.equal(serialised.includes(token), false);
  }
  assert.equal(serialised.includes("apikey="), false);
});

async function callMethod(
  method: string,
  route: string,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const response = await fetch(`${base}${route}`, { method, headers });
  const data = (await response.json());
  return { status: response.status, data };
}

test("a fine grant is resolved from the route table and passed with the method", async () => {
  const fine = await call("/api/logs", bearer(FINE_TOKEN));
  assert.equal(fine.status, 200);
  assert.deepEqual((fine.data as { caller: unknown }).caller, {
    actor: "token:fbk_tok-logs0000",
    scopes: ["logs"],
    authenticated: true,
  });
  assert.deepEqual(asked.at(-1), { required: "logs", method: "GET" });

  const refused = await call("/api/settings", bearer(FINE_TOKEN));
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.data, {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: { required: "settings" },
    },
  });
  assert.deepEqual(asked.at(-1), { required: "settings", method: "GET" });
});

test("an old read token is still admitted to a fine read route", async () => {
  const reply = await call("/api/settings", bearer(READ_TOKEN));
  assert.equal(reply.status, 200);
  assert.deepEqual((reply.data as { token: { scopes: string[] } }).token.scopes, ["read"]);
  assert.deepEqual(asked.at(-1), { required: "settings", method: "GET" });
});

test("old blanket tokens keep their write access to a fine route, and a read token is refused by name", async () => {
  const write = await callMethod("PATCH", "/api/settings", bearer(WRITE_TOKEN));
  assert.equal(write.status, 200);
  assert.deepEqual(asked.at(-1), { required: "settings", method: "PATCH" });

  const read = await callMethod("POST", "/api/settings", bearer(READ_TOKEN));
  assert.equal(read.status, 403);
  assert.deepEqual(read.data, {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: { required: "settings" },
    },
  });
});

test("callerOf names the transport with the switch off and anonymous without a verdict", () => {
  const request = { headers: {} } as http.IncomingMessage;
  assert.deepEqual(callerOf(request, false), {
    actor: "ui:local",
    scopes: [],
    authenticated: false,
  });
  assert.deepEqual(callerOf(request, true), {
    actor: "anonymous",
    scopes: [],
    authenticated: false,
  });
});

function tokenRow(overrides: Partial<ApiToken>): ApiToken {
  return {
    id: "token",
    name: "token",
    prefix: "fbk_000000000000",
    scopes: ["read"],
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

test("the census splits rows into active, expired and revoked at the store's clock", () => {
  const now = "2026-12-05T12:00:00.000Z";
  const census = tokenCensus(
    [
      tokenRow({ id: "live" }),
      tokenRow({ id: "future", expiresAt: "2026-12-06T00:00:00.000Z" }),
      tokenRow({ id: "past", expiresAt: "2026-12-04T00:00:00.000Z" }),
      tokenRow({ id: "unreadable", expiresAt: "not-a-date" }),
      tokenRow({ id: "revoked", revokedAt: now, expiresAt: "2026-12-04T00:00:00.000Z" }),
    ],
    now,
  );
  assert.deepEqual(census, { active: 2, expired: 2, revoked: 1 });
});

test("the status route answers without a token, names the caller and audits no other row", async () => {
  statusEnabled = true;
  try {
    const anonymous = await call("/api/auth/status");
    assert.equal(anonymous.status, 200);
    assert.deepEqual(anonymous.data, {
      enabled: true,
      authenticated: false,
      actor: "anonymous",
      scope: null,
      scopes: [],
      tokens: null,
    });

    const fine = await call("/api/auth/status", bearer(FINE_TOKEN));
    assert.equal(fine.status, 200);
    assert.deepEqual(fine.data, {
      enabled: true,
      authenticated: true,
      actor: "token:fbk_tok-logs0000",
      scope: "read",
      scopes: ["logs"],
      tokens: null,
    });
    // Only counts, and only for the grant that may enumerate.
    assert.equal(JSON.stringify(fine.data).includes("fbk_00000000000a"), false);

    const census = await call("/api/auth/status", bearer(TOKENS_TOKEN));
    assert.equal(census.status, 200);
    assert.deepEqual((census.data as { tokens: unknown }).tokens, {
      active: 1,
      expired: 1,
      revoked: 1,
    });

    statusEnabled = false;
    const off = await call("/api/auth/status");
    assert.equal(off.status, 200);
    assert.deepEqual(off.data, {
      enabled: false,
      authenticated: false,
      actor: "ui:local",
      scope: null,
      scopes: [],
      tokens: null,
    });
  } finally {
    statusEnabled = true;
  }
});

test("the status route refuses a method it does not answer", async () => {
  const reply = await callMethod("POST", "/api/auth/status");
  assert.equal(reply.status, 405);
});
