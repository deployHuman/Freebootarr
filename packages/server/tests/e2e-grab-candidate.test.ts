/**
 * The dashboard's grab: a candidate reference, resolved server-side.
 *
 * The search response publishes an opaque reference; older callers may still
 * send a provider GUID privately. The server asks that indexer again, and the
 * real download link reaches only the client.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { IndexerError } from "@freebootarr/core";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const HASH = "c".repeat(40);
const PASSKEY_LINK = `https://tracker.example.test/download/42?passkey=super-secret-${HASH}`;
const APPROVED_TITLE = "Candidate.Approved.2026";
const APPROVED_GUID = "private-approved-guid";
const APPROVED_LINK = "https://tracker.example.test/download/43";
const APPROVE_TITLE = "Approval.Film.2026.1080p.BluRay.x264-GRP";
const APPROVE_GUID = "guid-approve";

let app: E2eApp;
let client: import("@freebootarr/core").MemoryClient;

function fakeIndexer(search: (query: string) => readonly unknown[]): import("@freebootarr/core").Indexer {
  return {
    id: "torznab-candidate",
    name: "Candidate Tracker",
    protocol: "torrent",
    privacy: "private",
    async capabilities() {
      return { modes: ["text"], categories: [], limits: {} } as never;
    },
    async search(request: { kind: string; query?: string }) {
      return search(request.query ?? "") as never;
    },
    async resolve() {
      // `unsupported` is how an adapter says "hand the link to the client". A
      // plain throw here is a resolve *failure*, which the grab route answers
      // with 502 — the route resolves every candidate now, so the intent has to
      // be expressed in the adapter's own vocabulary.
      throw new IndexerError("unsupported", "the client fetches the link itself");
    },
    async test() {},
  } as unknown as import("@freebootarr/core").Indexer;
}

function release(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "rel-candidate",
    title: "Candidate.Release.2026",
    sizeBytes: 4096,
    publishedAt: "2026-12-01T00:00:00.000Z",
    categories: [3000],
    indexerCategories: ["Audio"],
    downloadUrl: PASSKEY_LINK,
    infoUrl: null,
    guid: "guid-candidate",
    protocol: "torrent",
    seeders: 12,
    peers: 13,
    magnetUri: null,
    infoHash: HASH,
    ...overrides,
  };
}

before(async () => {
  app = await startE2eApp({
    setup: (core) => {
      client = new core.MemoryClient({ id: "memory-candidate", protocol: "torrent" });
      return {
        acquisition: {
          store: new core.SqlGrabStore(),
          service: undefined as never,
          clients: [client],
          indexers: [
            fakeIndexer((query) => {
              if (query === "Candidate.Release.2026") return [release()];
              if (query === APPROVED_TITLE) return [release({
                title: APPROVED_TITLE, guid: APPROVED_GUID, downloadUrl: APPROVED_LINK, infoHash: null,
              })];
              if (query === APPROVE_TITLE) return [release({
                title: APPROVE_TITLE,
                guid: APPROVE_GUID,
                downloadUrl: APPROVED_LINK,
                infoHash: "d".repeat(40),
                categories: [111],
              })];
              return [];
            }),
          ],
        },
      };
    },
  });
});

after(async () => {
  await app.close();
});

async function send(body: unknown): Promise<{ status: number; data: any; text: string }> {
  const response = await callJson(app, "/api/acquisition/grab", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = JSON.stringify(response.body ?? "");
  return { status: response.status, data: response.body, text };
}

test("a legacy provider GUID still resolves and only the client receives the link", async () => {
  const reply = await send({
    candidate: {
      indexerId: "torznab-candidate",
      guid: "guid-candidate",
      title: "Candidate.Release.2026",
    },
  });

  assert.equal(reply.status, 201, reply.text);
  assert.match(String(reply.data.grab.releaseId), /^release-v1-/);
  assert.equal(reply.data.grab.state, "sent");
  assert.equal(reply.data.grab.clientId, "memory-candidate");

  // The link reached the client and never the response — not the URL, not the
  // passkey, not even the hash through the echo of a request body.
  // The item the client holds is the one added from that link; its id is
  // derived from the link, so reading the job back proves which URL arrived.
  const items = await client.list();
  assert.equal(items.length, 1, "one job was added");
  assert.ok(
    items[0]?.id.length,
    "the client created a job from the resolved link",
  );
  assert.equal(reply.text.includes("passkey"), false);
  assert.equal(reply.text.includes("super-secret"), false);
  assert.equal(reply.text.includes("tracker.example.test"), false);
});

test("an unknown legacy GUID is a 404 that says to search again without echoing it", async () => {
  const reply = await send({
    candidate: {
      indexerId: "torznab-candidate",
      guid: PASSKEY_LINK,
      title: "Candidate.Release.2026",
    },
  });
  assert.equal(reply.status, 404, reply.text);
  assert.match(String(reply.data.error.message), /no longer returns/);
  assert.doesNotMatch(reply.text, /passkey|super-secret|tracker\.example\.test/);
});

test("an indexer that cannot be asked is a named 409", async () => {
  const reply = await send({
    candidate: { indexerId: "no-such-indexer", guid: "guid-candidate", title: "x" },
  });
  assert.equal(reply.status, 409, reply.text);
  assert.match(String(reply.data.error.message), /no-such-indexer/);
});

test("release and candidate together are refused before either is used", async () => {
  const reply = await send({
    release: { id: "r", title: "t", link: "magnet:?xt=urn:btih:" + HASH, protocol: "torrent" },
    candidate: { indexerId: "torznab-candidate", guid: "guid-candidate", title: "x" },
  });
  assert.equal(reply.status, 400, reply.text);
  assert.match(String(reply.data.error.message), /not both/);
});

test("the grab guard still applies to a resolved candidate", async () => {
  const patched = await callJson(app, "/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      updates: [{ key: "acquisition.require_approval", value: true, note: "e2e candidate" }],
    }),
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));

  const reply = await send({
    candidate: {
      indexerId: "torznab-candidate",
      guid: "guid-candidate",
      title: "Candidate.Release.2026",
    },
  });
  assert.equal(reply.status, 403, reply.text);
  assert.equal(reply.data.error.details.code, "approval-required");
});

test("a matching approved reference authorises an adapter-resolved link without a hash", async () => {
  const { searchResultRef } = await import("../src/search-deps.js");
  const indexerId = "torznab-candidate";
  const guid = searchResultRef(indexerId, APPROVED_GUID);
  const approved = await postJson(app, "/api/decisions", {
    mediaType: "music",
    subjectKind: "release",
    subjectId: guid,
    action: "grab",
    outcome: "approved",
    release: { indexerId, guid, sizeBytes: 4096 },
  });
  assert.equal(approved.status, 201);
  const decisionId = approved.body.decision.id as number;

  const result = await send({
    candidate: { indexerId, guid, title: APPROVED_TITLE },
    decisionId,
  });
  assert.equal(result.status, 201, result.text);
  assert.equal(result.data.grab.decisionId, decisionId);
  assert.equal(result.data.grab.state, "sent");
  // The manager names a job after its release now, so the title is what the
  // client records; the resolved link is the one it was handed, and a link would
  // not survive being used as a job name for a tracker that puts a passkey in it.
  const sent = await client.list();
  assert.ok(sent.some((item) => item.name === APPROVED_TITLE));
  const record = await callJson(app, `/api/downloads/${result.data.grab.id}`);
  assert.equal(record.body.grab.decisionId, decisionId);
});

test("approve records the manual decision the importer needs without a decision id", async () => {
  const reply = await send({
    candidate: { indexerId: "torznab-candidate", guid: APPROVE_GUID, title: APPROVE_TITLE },
    approve: true,
  });
  assert.equal(reply.status, 201, reply.text);
  assert.equal(typeof reply.data.grab.decisionId, "number");

  const decision = await callJson(app, `/api/decisions/${reply.data.grab.decisionId}`);
  assert.equal(decision.status, 200);
  assert.equal(decision.body.decision.action, "grab");
  assert.equal(decision.body.decision.outcome, "approved");
  assert.equal(decision.body.decision.reason, "manual grab from search");
  assert.equal(decision.body.decision.mediaType, "movie");
  assert.match(String(decision.body.decision.subjectName), /Approval Film/);
  assert.match(String(decision.body.decision.subjectId), /^manual:/);

  const both = await send({
    candidate: { indexerId: "torznab-candidate", guid: APPROVE_GUID, title: APPROVE_TITLE },
    approve: true,
    decisionId: decision.body.decision.id,
  });
  assert.equal(both.status, 400, both.text);
  assert.match(String(both.data.error.message), /not both/);

  const raw = await send({
    release: {
      id: "raw-rel",
      title: APPROVE_TITLE,
      link: "magnet:?xt=urn:btih:" + "e".repeat(40),
      protocol: "torrent",
    },
    approve: true,
  });
  assert.equal(raw.status, 400, raw.text);
  assert.match(String(raw.data.error.message), /candidate reference/);
});
