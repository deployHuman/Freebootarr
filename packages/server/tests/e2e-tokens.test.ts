/**
 * The token surface over HTTP: mint, list, revoke, reuse, bootstrap.
 *
 * The secret is the contract: it appears in the mint answer exactly once, and
 * never in a list, an event or a refusal. The effect of a mint is read back
 * through `GET /api/tokens`, the effect of a revoke through the same list, a
 * 401 on reuse and the `auth.token.revoked` event, whose actor is
 * `token:<prefix>` rather than `ui:local`.
 *
 * The first token is minted with the guard off, which is also how an operator
 * starts. Then the switch is flipped through the real settings route and the
 * rest is driven as a client would: own-vs-all listing, the object rule on
 * revocation, and the loopback bootstrap window reopening only when no live
 * token exists.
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
  token: { id: string; prefix: string; scopes: string[]; revokedAt: string | null };
  secret: string;
  shownOnce: boolean;
}

const UNAUTHORIZED = {
  error: { message: "unauthorized; a valid API token is required" },
};

let app: E2eApp;
let reader: Minted;
let admin: Minted;
let writer: Minted;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function bearer(secret: string): RequestInit {
  return { headers: { authorization: `Bearer ${secret}` } };
}

async function mint(body: unknown, secret?: string): Promise<Minted> {
  const response = await callJson(app, "/api/tokens", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }),
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body as Minted;
}

test("a mint shows its secret once and the list never repeats it", async () => {
  reader = await mint({ name: "e2e-reader", scopes: ["read"] });
  assert.equal(reader.shownOnce, true);
  assert.match(reader.secret, /^[A-Za-z0-9_-]+$/);
  assert.ok(reader.token.prefix.length > 0);
  assert.ok(reader.secret.startsWith(reader.token.prefix));
  assert.equal(JSON.stringify(reader).split(reader.secret).length - 1, 1);

  // With the guard off the list is the whole record, actor `ui:local`.
  const listed = await callJson(app, "/api/tokens");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.scope, "all");
  assert.equal(listed.body.tokens.length, 1);
  assert.deepEqual(listed.body.tokens[0].scopes, ["read"]);
  assert.equal(JSON.stringify(listed.body).includes(reader.secret), false);

  const created = await callJson(app, "/api/events?type=auth.token.created&limit=100");
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const event = (created.body.events as { actor: string; payload: { prefix: string } }[]).find(
    (candidate) => candidate.payload.prefix === reader.token.prefix,
  );
  assert.ok(event, "the issuance event names the prefix");
  assert.equal(event.actor, "ui:local");
  assert.equal(JSON.stringify(created.body).includes(reader.secret), false);

  const badScope = await postJson(app, "/api/tokens", { name: "bad", scopes: ["root"] });
  assert.equal(badScope.status, 400, JSON.stringify(badScope.body));
  assert.equal(badScope.body.error.details.reason, "invalid-scope");

  const pastExpiry = await postJson(app, "/api/tokens", {
    name: "expired",
    scopes: ["read"],
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(pastExpiry.status, 400, JSON.stringify(pastExpiry.body));
  assert.equal(pastExpiry.body.error.details.reason, "invalid-expiry");

  admin = await mint({ name: "e2e-admin", scopes: ["read", "write", "tokens"] });
});

test("with the guard on, listing is own-vs-all and revocation is attributed", async () => {
  const enabled = await patchJson(app, "/api/settings", {
    updates: [{ key: "auth.enabled", value: true }],
  });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));

  const own = await callJson(app, "/api/tokens", bearer(reader.secret));
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.equal(own.body.scope, "own");
  assert.equal(own.body.tokens.length, 1);
  assert.equal(own.body.tokens[0].id, reader.token.id);
  assert.equal(JSON.stringify(own.body).includes(reader.secret), false);
  assert.equal(JSON.stringify(own.body).includes(admin.token.prefix), false);

  const all = await callJson(app, "/api/tokens", bearer(admin.secret));
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.equal(all.body.scope, "all");
  assert.equal(all.body.tokens.length, 2);

  // Minting over HTTP with the guard on proves the scope picker's path.
  writer = await mint({ name: "e2e-writer", scopes: ["write"] }, admin.secret);
  const afterMint = await callJson(app, "/api/tokens", bearer(admin.secret));
  assert.equal(afterMint.body.tokens.length, 3);
  const writerRow = (afterMint.body.tokens as { id: string; scopes: string[] }[]).find(
    (row) => row.id === writer.token.id,
  );
  assert.deepEqual(writerRow?.scopes, ["write"]);
  assert.equal(JSON.stringify(afterMint.body).includes(writer.secret), false);

  // A blanket `write` token passes the route requirement but not the object
  // rule: it may revoke itself, never another client's row.
  const foreign = await callJson(app, `/api/tokens/${admin.token.id}`, {
    ...bearer(writer.secret),
    method: "DELETE",
  });
  assert.equal(foreign.status, 403, JSON.stringify(foreign.body));
  assert.deepEqual(foreign.body, {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: { required: "tokens" },
    },
  });

  const revoked = await deleteJsonAuthed(`/api/tokens/${reader.token.id}`, admin.secret);
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.notEqual(revoked.body.token.revokedAt, null);

  const reused = await callJson(app, "/api/tokens", bearer(reader.secret));
  assert.equal(reused.status, 401, JSON.stringify(reused.body));
  assert.deepEqual(reused.body, UNAUTHORIZED);

  const status = await callJson(app, "/api/auth/status", bearer(reader.secret));
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.authenticated, false, "a revoked secret is not authenticated");

  const events = await callJson(
    app,
    "/api/events?type=auth.token.revoked&limit=100",
    bearer(admin.secret),
  );
  assert.equal(events.status, 200, JSON.stringify(events.body));
  const revocation = (
    events.body.events as { actor: string; payload: { id: string; prefix: string } }[]
  ).find((event) => event.payload.id === reader.token.id);
  assert.ok(revocation, "the revocation event is recorded");
  assert.equal(revocation.actor, `token:${admin.token.prefix}`);
  assert.equal(JSON.stringify(events.body).includes(reader.secret), false);
  assert.equal(JSON.stringify(events.body).includes(admin.secret), false);

  const missing = await deleteJsonAuthed("/api/tokens/e2e-missing", admin.secret);
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
  assert.equal(missing.body.error.details.tokenId, "e2e-missing");
});

function deleteJsonAuthed(route: string, secret: string): Promise<{
  status: number;
  body: any;
  headers: Headers;
}> {
  return callJson(app, route, { ...bearer(secret), method: "DELETE" });
}

test("the loopback bootstrap reopens only when no live token exists", async () => {
  const writerRevoked = await deleteJsonAuthed(`/api/tokens/${writer.token.id}`, admin.secret);
  assert.equal(writerRevoked.status, 200, JSON.stringify(writerRevoked.body));

  // A live token exists, so the unauthenticated mint is refused.
  const closed = await postJson(app, "/api/tokens", { name: "e2e-closed", scopes: ["read"] });
  assert.equal(closed.status, 401, JSON.stringify(closed.body));
  assert.deepEqual(closed.body, UNAUTHORIZED);

  const selfRevoked = await deleteJsonAuthed(`/api/tokens/${admin.token.id}`, admin.secret);
  assert.equal(selfRevoked.status, 200, JSON.stringify(selfRevoked.body));

  const afterRevoke = await callJson(app, "/api/tokens", bearer(admin.secret));
  assert.equal(afterRevoke.status, 401, JSON.stringify(afterRevoke.body));

  // No live token and no presented credential: the documented recovery path.
  const bootstrap = await mint({ name: "e2e-bootstrap", scopes: ["read"] });
  const bootstrapEvents = await callJson(
    app,
    "/api/events?type=auth.token.created&limit=100",
    bearer(bootstrap.secret),
  );
  assert.equal(bootstrapEvents.status, 200, JSON.stringify(bootstrapEvents.body));
  const bootstrapEvent = (
    bootstrapEvents.body.events as { actor: string; payload: { id: string } }[]
  ).find((event) => event.payload.id === bootstrap.token.id);
  assert.ok(bootstrapEvent, "the bootstrap mint is recorded");
  assert.equal(bootstrapEvent.actor, "bootstrap:loopback");

  // One live token is enough to close the window again.
  const closedAgain = await postJson(app, "/api/tokens", {
    name: "e2e-closed-again",
    scopes: ["read"],
  });
  assert.equal(closedAgain.status, 401, JSON.stringify(closedAgain.body));
  assert.deepEqual(closedAgain.body, UNAUTHORIZED);
});
