/**
 * The grab guard over the real app: approval, release identity and the durable
 * window.
 *
 * No download client is configured here on purpose. The guard runs before the
 * client resolution, so a refused grab answers its own code, and an allowed one
 * reaches the "no client" 409 — which is itself the proof that the guard let it
 * through. The success path is covered by `e2e-acquisition.test.ts`.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;
const clients: import("@freebootarr/core").DownloadClient[] = [];

const HASH = "a".repeat(40);
const LINK = `magnet:?xt=urn:btih:${HASH}`;

before(async () => {
  app = await startE2eApp({
    setup(core) {
      return { acquisition: { store: new core.SqlGrabStore(), service: new core.ProviderService(), clients } };
    },
  });
});

after(async () => {
  await app.close();
});

function grabBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    release: {
      id: "rel-guard",
      title: "Guard Release",
      link: LINK,
      protocol: "torrent",
      sizeBytes: 4096,
    },
    ...overrides,
  };
}

async function grab(body: unknown): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await callJson(app, "/api/acquisition/grab", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: response.body, headers: response.headers };
}

async function setSettings(updates: readonly Record<string, unknown>[]): Promise<void> {
  const response = await callJson(app, "/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ updates }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

function decide(outcome: "approved" | "rejected", overrides: Record<string, unknown> = {}) {
  return app.core.recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "rel-guard",
    subjectName: "Guard Release",
    action: "grab",
    outcome,
    ...(outcome === "rejected" ? { gate: "not_wanted" as const } : {}),
    release: {
      indexerId: "torznab-guard",
      guid: "guid-guard",
      infoHash: HASH,
      sizeBytes: 4096,
    },
    ...overrides,
  });
}

test("by default a force-grab is allowed and reaches client resolution", async () => {
  const reply = await grab(grabBody());
  assert.equal(reply.status, 409, JSON.stringify(reply.body));
  assert.match(String(reply.body.error.message), /no download client/);

  const refused = await callJson(app, "/api/events?type=acquisition.grab_refused");
  assert.deepEqual(refused.body.events, [], "the guard did not refuse it");
});

test("with approval required, a grab without a decision is a 403 and a recorded refusal", async () => {
  await setSettings([{ key: "acquisition.require_approval", value: true, note: "e2e" }]);

  const reply = await grab(grabBody());
  assert.equal(reply.status, 403, JSON.stringify(reply.body));
  assert.equal(reply.body.error.details.code, "approval-required");

  const events = await callJson(app, "/api/events?type=acquisition.grab_refused");
  const refused = events.body.events as { payload: { code: string; releaseId: string } }[];
  assert.equal(refused.length, 1);
  assert.deepEqual(
    [refused[0]?.payload.code, refused[0]?.payload.releaseId],
    ["approval-required", "rel-guard"],
  );
});

test("a rejected decision cannot authorise a send", async () => {
  const rejected = decide("rejected");
  const reply = await grab(grabBody({ decisionId: rejected.id }));

  assert.equal(reply.status, 422, JSON.stringify(reply.body));
  assert.equal(reply.body.error.details.code, "decision-not-approved");
});

test("an approved decision authorises its own release, and only that release", async () => {
  const approved = decide("approved");

  const mismatch = await grab(
    grabBody({
      release: {
        id: "rel-guard",
        title: "Guard Release",
        link: LINK,
        protocol: "torrent",
        sizeBytes: 8192,
      },
      decisionId: approved.id,
    }),
  );
  assert.equal(mismatch.status, 422, JSON.stringify(mismatch.body));
  assert.equal(mismatch.body.error.details.code, "release-mismatch");

  const matching = await grab(grabBody({ decisionId: approved.id }));
  assert.equal(matching.status, 409, JSON.stringify(matching.body));
  assert.match(
    String(matching.body.error.message),
    /no download client/,
    "the guard let the approved, matching release through",
  );
});

test("a direct link has to attest the approved identity without private adapter fields", async () => {
  const approved = decide("approved");
  const noProof = await grab(grabBody({
    release: {
      id: "rel-guard",
      title: "Guard Release",
      protocol: "torrent",
      link: "https://fixture.example.test/known-release.torrent",
      sizeBytes: 4096,
    },
    resolvedInfoHash: HASH,
    decisionId: approved.id,
  }));
  assert.equal(noProof.status, 422, JSON.stringify(noProof.body));
  assert.equal(noProof.body.error.details.code, "release-identity-unverified");
});

test("the window is durable and answers 429 with a retry-after", async () => {
  await setSettings([
    { key: "acquisition.require_approval", value: false, note: "e2e" },
    { key: "acquisition.grab_limit", value: 1, note: "e2e" },
    { key: "acquisition.grab_window_minutes", value: 60, note: "e2e" },
  ]);
  clients.push(new app.core.MemoryClient({ id: "quota-client" }));

  // A grab row inside the window is what the limit counts. The earlier tests
  // never reached a client, so none was written; seed one through the same
  // store the route writes, not a hand-made SQL insert.
  const store = new app.core.SqlGrabStore();
  const now = Date.now();
  await store.saveGrab({
    id: "grab-seeded",
    releaseId: "rel-seeded",
    intentId: "",
    clientId: "",
    clientItemId: null,
    state: "queued",
    attempts: 0,
    lastSeenAt: now,
    createdAt: now,
    endReason: null,
    decisionId: null,
  });

  const reply = await grab(grabBody());
  assert.equal(reply.status, 429, JSON.stringify(reply.body));
  assert.equal(reply.body.error.details.code, "rate-limited");
  assert.ok(Number(reply.headers.get("retry-after")) > 0);

  const events = await callJson(app, "/api/events?type=acquisition.grab_refused");
  const codes = (events.body.events as { payload: { code: string } }[]).map(
    (event) => event.payload.code,
  );
  assert.ok(codes.includes("rate-limited"), `expected a rate-limited event, got ${codes.join(",")}`);
});

test("two different sends cannot use the same remaining slot", async () => {
  await setSettings([{ key: "acquisition.grab_limit", value: 2 }]);
  const bodies = ["b", "c"].map((letter) => grabBody({
    release: {
      id: `quota-${letter}`,
      title: `Quota ${letter}`,
      link: `magnet:?xt=urn:btih:${letter.repeat(40)}`,
      protocol: "torrent",
    },
  }));
  const results = await Promise.all(bodies.map(grab));
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 429]);
  const admitted = results.findIndex((result) => result.status === 201);
  const retry = await grab(bodies[admitted]);
  assert.equal(retry.status, 201, JSON.stringify(retry.body));
  assert.equal(retry.body.grab.id, results[admitted]?.body.grab.id, "reusing a grab spends no slot");
  assert.equal((await clients[0]?.list())?.length, 1, "only one release reached the client");
});

test("a legacy pending send is a named conflict and does not send again", async () => {
  await setSettings([{ key: "acquisition.grab_limit", value: 0 }]);
  await new app.core.SqlGrabStore().saveIntent({
    id: "legacy-unowned-pending",
    clientId: "quota-client",
    releaseId: "rel-guard",
    link: LINK,
    category: null,
    marker: "legacy-marker",
    expectedId: null,
    state: "pending",
    createdAt: Date.now(),
    resolvedAt: null,
  });
  const reply = await grab(grabBody());
  assert.equal(reply.status, 409, JSON.stringify(reply.body));
  assert.equal(reply.body.error.details.code, "previous-send-pending");
  assert.equal((await clients[0]?.list())?.length, 1);
});
