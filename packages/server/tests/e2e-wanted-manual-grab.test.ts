/**
 * The unified wanted flow: a card's status comes from real attempts,
 * decisions and grabs; a scoped search previews the same evaluation the
 * scheduler uses; and grabbing a chosen result records the approval decision
 * itself so the download imports without copying a decision id out of Events.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { IndexerError, journalAttempt } from "@freebootarr/core";

import { searchResultRef } from "../src/search-deps.js";
import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const NOW = "2026-12-19T18:00:00.000Z";

const EBENEZER_APPROVED = "Ebenezer.2026.1080p.BluRay.x264-GRP";
const EBENEZER_WEAK = "Ebenezer.2026.GRP";
const APPROVED_FILM = "Approved.Film.2026.1080p.BluRay.x264-GRP";
const MANUAL_FILM = "Manual.Film.2026.1080p.BluRay.x264-GRP";
const UNAPPROVED_FILM = "Unapproved.Film.2026.1080p.BluRay.x264-GRP";

let app: E2eApp;
let client: import("@freebootarr/core").MemoryClient;
let wantedStore: import("@freebootarr/core").WantedStore;
let grabStore: import("@freebootarr/core").GrabStore;

function magnet(character: string): string {
  return `magnet:?xt=urn:btih:${character.repeat(40)}`;
}

function release(
  guid: string,
  title: string,
  character: string,
  categories: number[] = [111],
): Record<string, unknown> {
  return {
    id: `rel-${guid}`,
    title,
    sizeBytes: 4_000_000_000,
    publishedAt: NOW,
    categories,
    indexerCategories: [],
    downloadUrl: magnet(character),
    infoUrl: null,
    guid,
    protocol: "torrent",
    seeders: 12,
    peers: 20,
    magnetUri: magnet(character),
    infoHash: character.repeat(40),
  };
}

const RELEASES = [
  release("guid-approved", EBENEZER_APPROVED, "a"),
  release("guid-weak", EBENEZER_WEAK, "b"),
  release("guid-film", APPROVED_FILM, "c"),
  release("guid-manual", MANUAL_FILM, "d"),
  release("guid-unapproved", UNAPPROVED_FILM, "e"),
];

function fakeIndexer(): import("@freebootarr/core").Indexer {
  return {
    id: "site-1",
    name: "Site One",
    protocol: "torrent",
    privacy: "private",
    async capabilities() {
      return { modes: ["text", "movie"], categories: [111], limits: {} } as never;
    },
    async search() {
      return RELEASES as never;
    },
    async resolve() {
      throw new IndexerError("unsupported", "the client fetches the link itself");
    },
    async test() {},
  } as unknown as import("@freebootarr/core").Indexer;
}

before(async () => {
  app = await startE2eApp({
    setup: (core) => {
      client = new core.MemoryClient({ id: "memory-wanted", protocol: "torrent" });
      grabStore = new core.SqlGrabStore();
      wantedStore = new core.WantedStore({
        directory: path.join(core.stateDir(), "wanted-manual"),
      });
      const registry = new core.WantedRegistry()
        .register(core.createMovieDomain())
        .register(core.createTvDomain())
        .register(core.createMusicDiscoveryDomain());
      return {
        wanted: {
          registry,
          store: wantedStore,
          actor: "test",
          now: () => NOW,
          acquisition: {
            store: grabStore,
            service: undefined as never,
            clients: [client],
            indexers: [fakeIndexer()],
          },
        },
      };
    },
  });
});

after(async () => {
  await app.close();
});

async function addWanted(subjectId: string, subjectName: string): Promise<string> {
  const added = await postJson(app, "/api/wanted", {
    domainId: "movie.feature",
    subjectId,
    subjectName,
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  return added.body.item.id as string;
}

async function statusOf(id: string): Promise<any> {
  const list = await callJson(app, "/api/wanted?domainId=movie.feature");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const item = list.body.items.find((entry: any) => entry.id === id);
  assert.ok(item, `wanted item ${id} is listed`);
  return item;
}

test("a rejected candidate is previewed, refused without override, and grabbed with one", async () => {
  const id = await addWanted("tmdb:1567605", "Ebenezer (2026)");

  const preview = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: { indexerId: "site-1", guid: "guid-weak", title: EBENEZER_WEAK },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.preview.approved, false);
  assert.equal(preview.body.preview.overrideRequired, true);
  assert.equal(preview.body.preview.gate, "quality_unknown");
  assert.equal(preview.body.grab, null);

  const unconfirmed = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: { indexerId: "site-1", guid: "guid-weak", title: EBENEZER_WEAK },
    override: true,
    dryRun: false,
  });
  assert.equal(unconfirmed.status, 400, JSON.stringify(unconfirmed.body));
  assert.equal(unconfirmed.body.error.details.code, "confirm-required");

  const refused = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: { indexerId: "site-1", guid: "guid-weak", title: EBENEZER_WEAK },
    dryRun: false,
    confirm: true,
  });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(refused.body.error.details.code, "candidate-rejected");
  assert.equal(refused.body.error.details.gate, "quality_unknown");
  assert.equal((await statusOf(id)).state, "wanted");

  const grabbed = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: { indexerId: "site-1", guid: "guid-weak", title: EBENEZER_WEAK },
    override: true,
    dryRun: false,
    confirm: true,
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  assert.equal(grabbed.body.overrideUsed, true);
  assert.equal(typeof grabbed.body.decisionId, "number");
  assert.equal(grabbed.body.grab.decisionId, grabbed.body.decisionId);
  assert.equal(typeof grabbed.body.grab.clientItemId, "string");

  const decision = await callJson(app, `/api/decisions/${grabbed.body.decisionId}`);
  assert.equal(decision.status, 200);
  assert.equal(decision.body.decision.action, "grab");
  assert.equal(decision.body.decision.outcome, "approved");
  assert.equal(decision.body.decision.reason, "manual override");
  assert.equal(decision.body.decision.mediaType, "movie");
  assert.equal(decision.body.decision.subjectId, "tmdb:1567605");
  assert.equal(decision.body.decision.subjectName, "Ebenezer (2026)");
  assert.equal(decision.body.decision.release.guid, "guid-weak");
  assert.equal(decision.body.decision.quality.label, "unknown");

  const record = await callJson(app, `/api/downloads/${grabbed.body.grab.id}`);
  assert.equal(record.status, 200, JSON.stringify(record.body));
  assert.equal(record.body.grab.decisionId, grabbed.body.decisionId);

  const item = await statusOf(id);
  assert.equal(item.state, "grabbed");
  assert.ok(item.status !== null);
  assert.ok(
    ["queued", "downloading", "grab-sent", "import-pending"].includes(item.status.phase),
    `unexpected status phase ${String(item.status.phase)}`,
  );
  assert.equal(item.status.grabId, grabbed.body.grab.id);
  assert.equal(item.status.decisionId, grabbed.body.decisionId);
  assert.equal(item.status.lastSearchedAt, NOW);
});

test("an approved candidate grabs without an override and links the recorded decision", async () => {
  const id = await addWanted("tmdb:1567606", "Approved Film (2026)");

  const preview = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: { indexerId: "site-1", guid: "guid-film", title: APPROVED_FILM },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.preview.approved, true);
  assert.equal(preview.body.preview.overrideRequired, false);
  assert.equal(preview.body.preview.qualityLabel, "Blu-ray 1080p");

  const grabbed = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: { indexerId: "site-1", guid: "guid-film", title: APPROVED_FILM },
    dryRun: false,
    confirm: true,
  });
  assert.equal(grabbed.status, 201, JSON.stringify(grabbed.body));
  assert.equal(grabbed.body.overrideUsed, false);
  const decision = await callJson(app, `/api/decisions/${grabbed.body.decisionId}`);
  assert.equal(decision.body.decision.outcome, "approved");
  assert.equal(decision.body.decision.reason, null);
  assert.equal((await statusOf(id)).state, "grabbed");
});

test("a failed search shows the quality reasons on the wanted item's status", async () => {
  const id = await addWanted("tmdb:999001", "Status Film (2026)");
  const runId = "run-status-1";
  const reasons = [
    {
      code: "quality_unknown" as const,
      severity: "reject" as const,
      message: "quality could not be determined from the candidate",
    },
  ];
  app.core.recordDecisions([
    {
      at: NOW,
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:999001",
      subjectName: "Status Film (2026)",
      action: "grab",
      outcome: "rejected",
      gate: "quality_unknown",
      reasons,
      runId,
    },
    {
      at: NOW,
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:999001",
      subjectName: "Status Film (2026)",
      action: "grab",
      outcome: "rejected",
      gate: "quality_not_allowed",
      reasons: [
        {
          code: "quality_not_allowed",
          severity: "reject",
          message: "quality rank 8 (WEB 1080p) is below the movie quality profile floor rank 10",
        },
      ],
      runId,
    },
  ]);
  app.core.insertWantedAcquireAttempt({
    wantedId: id,
    subjectId: "tmdb:999001",
    mediaType: "movie",
    at: NOW,
    outcome: "no_match",
    detail: "no candidate was approved (2 evaluated)",
    runId,
  });

  const item = await statusOf(id);
  assert.equal(item.status.phase, "no-qualifying");
  assert.match(item.status.summary, /2 releases found, but none met your quality settings/);
  assert.equal(item.status.rejected, 2);
  const gates = item.status.reasons.map((entry: any) => entry.gate).sort();
  assert.deepEqual(gates, ["quality_not_allowed", "quality_unknown"]);
  assert.ok(
    item.status.reasons.some((entry: any) =>
      /below the movie quality profile floor/.test(entry.message),
    ),
  );
});

test("a release already grabbed, already in the client, or grabbed before approvals existed is not offered again", async () => {
  const nowMs = Date.parse(NOW);
  await grabStore.saveGrab({
    id: "grab-old-unapproved",
    releaseId: searchResultRef("site-1", "guid-unapproved"),
    intentId: "intent-old",
    clientId: "memory-wanted",
    clientItemId: "old-client-item",
    state: "finished",
    attempts: 1,
    lastSeenAt: nowMs,
    createdAt: nowMs,
    endReason: null,
    decisionId: null,
  });
  client.seed({
    id: "d".repeat(40),
    name: "Added directly to the client",
    state: "downloading",
  });
  // A later retry that recorded an approval and then failed on the duplicate
  // must not reopen the release the earlier finished grab already holds.
  const approved = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:999100",
    subjectName: "Unapproved Film (2026)",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "site-1", guid: "guid-unapproved", sizeBytes: 4_000_000_000 },
  });
  assert.equal(approved.status, 201, JSON.stringify(approved.body));
  await grabStore.saveGrab({
    id: "grab-retry-failed",
    releaseId: searchResultRef("site-1", "guid-unapproved"),
    intentId: "intent-retry",
    clientId: "memory-wanted",
    clientItemId: null,
    state: "failed",
    attempts: 1,
    lastSeenAt: nowMs + 1000,
    createdAt: nowMs + 1000,
    endReason: "send-refused:rejected",
    decisionId: approved.body.decision.id,
  });

  const id = await addWanted("tmdb:999100", "Unapproved Film (2026)");
  const preview = await postJson(app, `/api/wanted/${id}/acquire`, { dryRun: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const candidates: any[] = preview.body.report.items[0]?.candidates ?? [];
  const oldGrab = candidates.find((entry) => entry.guid === "guid-unapproved");
  assert.ok(oldGrab, "the unapproved release is still in the preview");
  assert.equal(oldGrab.grabbed?.grabId, "grab-old-unapproved");
  assert.equal(oldGrab.grabbed?.state, "finished");
  assert.equal(oldGrab.outcome, "rejected");
  assert.match(String(oldGrab.reason), /already_grabbed/);

  const manual = candidates.find((entry) => entry.guid === "guid-manual");
  assert.ok(manual, "the client-only release is in the preview");
  assert.equal(manual.inClient, true);
  assert.equal(manual.grabbed, null);
  assert.equal(manual.infoHash, "d".repeat(40));

  const film = candidates.find((entry) => entry.guid === "guid-film");
  assert.ok(film, "a previously grabbed release is in the preview");
  assert.equal(typeof film.grabbed?.grabId, "string");
  assert.notEqual(film.grabbed?.state, "failed");

  for (const candidate of [oldGrab, manual]) {
    const refused = await postJson(app, `/api/wanted/${id}/grab`, {
      candidate: {
        indexerId: candidate.indexerId,
        guid: candidate.guid,
        title: candidate.title,
      },
      dryRun: false,
      confirm: true,
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.details.code, "already-grabbed");
  }
  const oldPreviewGrab = await postJson(app, `/api/wanted/${id}/grab`, {
    candidate: {
      indexerId: oldGrab.indexerId,
      guid: oldGrab.guid,
      title: oldGrab.title,
    },
  });
  assert.equal(oldPreviewGrab.status, 200, JSON.stringify(oldPreviewGrab.body));
  assert.equal(oldPreviewGrab.body.preview.grabbed?.grabId, "grab-old-unapproved");
});

test("a wanted card shows the existing finished download when a later retry was refused as a duplicate", async () => {
  const nowMs = Date.parse(NOW);
  const releaseId = searchResultRef("site-1", "guid-dup-film");
  await grabStore.saveGrab({
    id: "grab-dup-old",
    releaseId,
    intentId: "intent-dup-old",
    clientId: "memory-wanted",
    clientItemId: "dup-client-item",
    state: "finished",
    attempts: 1,
    lastSeenAt: nowMs - 1000,
    createdAt: nowMs - 1000,
    endReason: null,
    decisionId: null,
  });
  const id = await addWanted("tmdb:999200", "Duplicate Film (2026)");
  const item = wantedStore.get(id);
  assert.ok(item !== null, "the wanted item exists in the store");
  await grabStore.saveGrab({
    id: "grab-dup-failed",
    releaseId,
    intentId: "intent-dup-failed",
    clientId: "memory-wanted",
    clientItemId: null,
    state: "failed",
    attempts: 1,
    lastSeenAt: nowMs + 1000,
    createdAt: nowMs + 1000,
    endReason: "send-refused:rejected",
    decisionId: null,
  });
  journalAttempt(item, NOW, "run-dup-refused", "refused", {
    decisionId: null,
    grabId: "grab-dup-failed",
    detail: "the client did not accept the grab (state failed)",
  });

  const listed = await statusOf(id);
  assert.equal(listed.status.phase, "import-blocked");
  assert.equal(listed.status.grabState, "finished");
  assert.match(listed.status.summary, /Already downloaded/);
  assert.match(listed.status.detail, /refused because the client already holds this release/);
});
