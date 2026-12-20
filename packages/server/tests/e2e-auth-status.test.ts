/**
 * The access surface over HTTP: status, fine grants and object rules.
 *
 * The point of this file is the whole round trip, not a handler's return
 * value. It boots the real app, mints tokens over the real route, flips the
 * real switch, then asks the routes a client would ask. Four claims are pinned:
 *
 * 1. `GET /api/auth/status` answers before a client knows whether it needs a
 *    key, names the caller's own token and never another one, and reports a
 *    token census only to a caller who may enumerate.
 * 2. A token minted with only `logs` reads the log routes and is refused the
 *    settings routes with a 403 that names the missing fine grant.
 * 3. `GET /api/tokens` gives that token its own row and the `own` marker, not
 *    the whole record.
 * 4. A write is attributed to the token that made it: a token revoking itself
 *    records `token:<prefix>`, read back through the event log.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

interface Minted {
  token: { id: string; prefix: string; scopes: string[] };
  secret: string;
}

let app: E2eApp;
let logs: Minted;
let audit: Minted;
let enumerator: Minted;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function bearer(token: string): RequestInit {
  return { headers: { authorization: `Bearer ${token}` } };
}

async function mint(name: string, scopes: readonly string[]): Promise<Minted> {
  const response = await postJson(app, "/api/tokens", { name, scopes });
  assert.equal(response.status, 201, `mint ${name}: ${JSON.stringify(response.body)}`);
  return response.body as Minted;
}

async function status(token?: string): Promise<any> {
  const response = await callJson(app, "/api/auth/status", token === undefined ? {} : bearer(token));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

test("with authentication off the status route names the transport and offers no census", async () => {
  // With no credential and no switch there is nothing to filter against.
  const listing = await callJson(app, "/api/tokens");
  assert.equal(listing.status, 200);
  assert.deepEqual(listing.body, { tokens: [], scope: "all" });

  assert.deepEqual(await status(), {
    enabled: false,
    authenticated: false,
    actor: "ui:local",
    scope: null,
    scopes: [],
    tokens: null,
  });
});

test("the scopes route publishes every grant with the kind and group a picker needs", async () => {
  const catalog = await callJson(app, "/api/tokens/scopes");
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.scopes, [
    "read",
    "write",
    "logs",
    "settings",
    "plugins",
    "tokens",
  ]);

  const definitions = catalog.body.definitions as {
    name: string;
    kind: string;
    group: string;
    summary: string;
  }[];
  assert.equal(definitions.length, 6);
  assert.deepEqual(
    definitions.map((entry) => entry.name),
    catalog.body.scopes,
  );
  for (const entry of definitions) {
    assert.ok(entry.kind === "blanket" || entry.kind === "fine", `${entry.name}.kind`);
    assert.ok(entry.group.length > 0, `${entry.name}.group`);
    assert.ok(entry.summary.length > 0, `${entry.name}.summary`);
  }
  assert.equal(definitions.find((entry) => entry.name === "read")?.group, "all");
  assert.equal(definitions.find((entry) => entry.name === "logs")?.kind, "fine");
});

test("a logs-only token sees its own status and row, reads logs and is refused settings by name", async () => {
  // Minted with the guard off, so no bootstrap dance is involved; the switch
  // is flipped through the real settings route afterwards.
  logs = await mint("logs", ["logs"]);
  audit = await mint("audit", ["read", "write"]);
  enumerator = await mint("enumerator", ["tokens", "read"]);

  const enabled = await patchJson(app, "/api/settings", {
    updates: [{ key: "auth.enabled", value: true }],
  });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));

  const readLogs = await callJson(app, "/api/logs", bearer(logs.secret));
  assert.equal(readLogs.status, 200, JSON.stringify(readLogs.body));

  const refused = await callJson(app, "/api/settings", bearer(logs.secret));
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.deepEqual(refused.body, {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: { required: "settings" },
    },
  });

  const listing = await callJson(app, "/api/tokens", bearer(logs.secret));
  assert.equal(listing.status, 200, JSON.stringify(listing.body));
  assert.equal(listing.body.scope, "own");
  assert.equal(listing.body.tokens.length, 1);
  assert.equal(listing.body.tokens[0].id, logs.token.id);
  assert.equal(JSON.stringify(listing.body).includes(logs.secret), false);

  const own = await status(logs.secret);
  assert.deepEqual(own, {
    enabled: true,
    authenticated: true,
    actor: `token:${logs.token.prefix}`,
    scope: "read",
    scopes: ["logs"],
    tokens: null,
  });

  // The status answer carries no secret and no other client's prefix.
  const serialised = JSON.stringify(own);
  assert.equal(serialised.includes(logs.secret), false);
  assert.equal(serialised.includes(audit.token.prefix), false);
  assert.equal(serialised.includes(enumerator.token.prefix), false);
});

test("only the tokens grant enumerates; revocation is attributed to the caller's prefix", async () => {
  // A blanket write token is not an enumeration grant.
  const auditListing = await callJson(app, "/api/tokens", bearer(audit.secret));
  assert.equal(auditListing.status, 200);
  assert.equal(auditListing.body.scope, "own");
  assert.equal(auditListing.body.tokens.length, 1);

  const full = await callJson(app, "/api/tokens", bearer(enumerator.secret));
  assert.equal(full.status, 200);
  assert.equal(full.body.scope, "all");
  assert.equal(full.body.tokens.length, 3);

  // The logs token cannot revoke another client's row, and the refusal names
  // the grant without revealing whether the id exists.
  const foreign = await callJson(app, `/api/tokens/${enumerator.token.id}`, {
    ...bearer(logs.secret),
    method: "DELETE",
  });
  assert.equal(foreign.status, 403, JSON.stringify(foreign.body));
  assert.deepEqual(foreign.body, {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: { required: "tokens" },
    },
  });

  // A blanket write token may revoke itself; the revocation event names the
  // token's prefix, not `ui:local` and not the row id.
  const self = await callJson(app, `/api/tokens/${audit.token.id}`, {
    ...bearer(audit.secret),
    method: "DELETE",
  });
  assert.equal(self.status, 200, JSON.stringify(self.body));
  assert.notEqual(self.body.token.revokedAt, null);

  const events = await callJson(app, "/api/events?type=auth.token.revoked&limit=100", bearer(enumerator.secret));
  assert.equal(events.status, 200, JSON.stringify(events.body));
  const revoked = (events.body.events as { actor: string; payload: { id: string } }[]).find(
    (event) => event.payload.id === audit.token.id,
  );
  assert.ok(revoked, "the revocation event should be recorded");
  assert.equal(revoked.actor, `token:${audit.token.prefix}`);

  // No credential while the guard is on is a 200 with anonymous, not a 401:
  // the route exists precisely to answer before a client has a key.
  assert.deepEqual(await status(), {
    enabled: true,
    authenticated: false,
    actor: "anonymous",
    scope: null,
    scopes: [],
    tokens: null,
  });

  const auditStatus = await status(audit.secret);
  assert.equal(auditStatus.authenticated, false, "a revoked token is not authenticated");

  // Two live rows remain (logs and the enumerator) and the self-revoked one is
  // counted as revoked, not as active or expired.
  assert.deepEqual((await status(enumerator.secret)).tokens, {
    active: 2,
    expired: 0,
    revoked: 1,
  });
});
