import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import EventsPage from "../app/events/page";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  stub?.restore();
  stub = null;
});

const REJECTED_REASON = {
  code: "language_not_allowed",
  severity: "reject",
  message: "Audio track is not in the allowed languages",
  source: "validator.language",
};

const REJECTED_RELEASE = {
  indexerId: "my-tracker",
  guid: "abc-123",
  infoHash: "0f1e2d",
  sizeBytes: 734003200,
  identityTier: "hash",
  identity: "0f1e2d",
};

const DECISION_EVENTS = [
  {
    id: 103894,
    at: "2026-12-16T13:36:34.698Z",
    type: "decision.recorded",
    actor: "core:decisions",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "torrentleech-torrentleech:241903674",
    runId: "run-1",
    payload: {
      decisionId: 8450,
      subjectName: "Void Sector Zero - Dead Space Enigma",
      action: "search",
      outcome: "published",
      gate: null,
      reasons: [],
      quality: { raterId: "wanted.music", raterVersion: 1, rank: 0, label: "unranked" },
      score: 0.4,
      release: null,
    },
  },
  {
    id: 103768,
    at: "2026-12-16T13:21:33.671Z",
    type: "wanted.added",
    actor: "job:rss-sync",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "torrentleech-torrentleech:241903674",
    runId: "run-1",
    payload: {
      item: {
        id: "wanted-a725bb8edff67e140e593cb4",
        domainId: "music.release",
        mediaType: "music",
        subjectKind: "release",
        subjectId: "torrentleech-torrentleech:241903674",
        subjectName: "Void Sector Zero - Dead Space Enigma",
        state: "wanted",
        reason: "Scored on release recency.",
        createdAt: "2026-12-16T13:21:33.671Z",
        updatedAt: "2026-12-16T13:21:33.671Z",
        runId: "run-1",
      },
    },
  },
  {
    id: 103950,
    at: "2026-12-16T13:00:00.000Z",
    type: "wanted.bulk.applied",
    actor: "ui:local",
    mediaType: "music",
    subjectKind: null,
    subjectId: null,
    runId: null,
    payload: {
      action: "delete",
      state: null,
      reason: null,
      matched: 2,
      changed: 2,
      unchanged: 0,
      refused: 0,
      items: [
        {
          id: "wanted-bulk-1",
          subjectName: "Ohm Hourani - YOYAKU",
          subjectId: "rel-bulk-1",
          domainId: "music.release",
          mediaType: "music",
          fromState: "wanted",
          toState: null,
        },
        {
          id: "wanted-bulk-2",
          subjectName: "Kirby Air Riders NSW2-nogrp",
          subjectId: "rel-bulk-2",
          domainId: "music.release",
          mediaType: "music",
          fromState: "wanted",
          toState: null,
        },
      ],
      refusals: [],
    },
  },
  {
    id: 103500,
    at: "2026-12-16T12:30:00.000Z",
    type: "decision.recorded",
    actor: "core:decisions",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s1e1",
    runId: "run-2",
    payload: {
      decisionId: 8451,
      subjectName: "Show S01E01",
      action: "grab",
      outcome: "rejected",
      gate: "quality_unknown",
      reasons: [REJECTED_REASON],
      quality: { raterId: "preferred-group", raterVersion: 2, rank: 1, label: "NTb" },
      score: 0.42,
      release: REJECTED_RELEASE,
    },
  },
  {
    id: 103900,
    at: "2026-12-16T12:45:00.000Z",
    type: "events.pruned",
    actor: "job:events-retention",
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    payload: {
      scope: "retention",
      eventClass: null,
      cutoff: "2026-08-18T12:00:00.000Z",
      deleted: 300,
      remaining: 700,
      retentionDays: 120,
      byClass: [{ eventClass: "jobs", count: 300 }],
    },
  },
  {
    id: 100001,
    at: "2026-12-16T12:00:00.000Z",
    type: "settings.changed",
    actor: "ui:operator",
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    payload: { key: "logs.level", before: "debug", after: "info", note: "quieter logs" },
  },
];

function handler(call: FetchCall): Response {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/features") {
    return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
  }
  if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
  if (call.url === "/api/notifications") {
    return json({
      notifications: {
        configured: false,
        webhook: { configured: false, host: null },
        events: ["job.failed"],
        cursor: { lastEventId: 0, updatedAt: null, ageMs: null, delivered: 0, failed: 0 },
        lastFailure: null,
        pending: 0,
      },
    });
  }
  if (call.url.startsWith("/api/events?")) return json({ events: DECISION_EVENTS });
  if (call.url === "/api/decisions/8450") {
    return json({
      decision: {
        id: 8450,
        at: "2026-12-16T13:36:34.698Z",
        mediaType: "music",
        subjectKind: "release",
        subjectId: "torrentleech-torrentleech:241903674",
        subjectName: "Void Sector Zero - Dead Space Enigma",
        action: "search",
        outcome: "published",
        gate: null,
        reasons: null,
        quality: { raterId: "wanted.music", raterVersion: 1, rank: 0, label: "unranked" },
        components: { chart: 0, popularity: 0, radio: 0, recency: 1, relevance: 0 },
        score: 0.4,
        reason: "Scored on release recency.",
        runId: "run-1",
        release: null,
      },
    });
  }
  if (call.url === "/api/decisions/8451") {
    return json({
      decision: {
        id: 8451,
        at: "2026-12-16T12:30:00.000Z",
        mediaType: "tv",
        subjectKind: "episode",
        subjectId: "show-s1e1",
        subjectName: "Show S01E01",
        action: "grab",
        outcome: "rejected",
        gate: "quality_unknown",
        reasons: [REJECTED_REASON],
        quality: { raterId: "preferred-group", raterVersion: 2, rank: 1, label: "NTb" },
        components: { quality: 0.9, language: 0.2 },
        score: 0.42,
        reason: null,
        runId: "run-2",
        release: REJECTED_RELEASE,
      },
    });
  }
  throw new Error(`unexpected fetch: ${call.url}`);
}

test("an event row explains what happened and expands into a full-width card", async () => {
  stub = installFetch(handler);

  const { container } = render(<EventsPage />);

  await screen.findByText("Published “Void Sector Zero - Dead Space Enigma”");
  const page = (container.querySelector<HTMLElement>(".main")?.textContent ?? "").replace(/\s+/g, " ");
  assert.match(page, /Discovery decision · published/);
  assert.match(page, /Added “Void Sector Zero - Dead Space Enigma” to the wanted list/);
  assert.match(page, /Changed logs\.level/);

  const toggle = screen.getByRole("button", { name: "Show details for event 103894" });
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  fireEvent.click(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");

  const detail = screen.getByText(/Discovery scored this release at or above the minimum score/).closest("tr");
  assert.ok(detail !== null);
  const cell = detail.querySelector("td");
  assert.equal(cell?.getAttribute("colspan"), "5", "the detail row spans the whole table");

  await waitFor(() => assert.ok(screen.getByText("Scored on release recency.")));
  const card = detail.textContent ?? "";
  assert.match(card, /Why this decision/);
  assert.match(card, /Score components:/);
  assert.match(card, /recency 1/);
  assert.match(card, /Where to manage this/);
  const rss = screen.getByRole("link", { name: "RSS sync schedule" });
  assert.equal(
    rss.getAttribute("href"),
    "/settings?scope=shared&category=jobs#setting-jobs.rss_sync_interval_seconds",
  );
  const wanted = screen.getByRole("link", { name: "Wanted list" });
  assert.equal(wanted.getAttribute("href"), "/discover?view=wanted&media=music");

  const wantedToggle = screen.getByRole("button", { name: "Show details for event 103768" });
  fireEvent.click(wantedToggle);
  assert.ok(screen.getByText(/Discovery put a new subject on the wanted list\./));
  assert.equal(
    screen.queryByText(/Discovery scored this release at or above the minimum score/),
    null,
    "opening another row closes the first",
  );
  assert.ok((await screen.findAllByText("Scored on release recency.")).length >= 1);

  fireEvent.click(wantedToggle);
  assert.equal(screen.queryByText(/Discovery put a new subject on the wanted list\./), null);

  fireEvent.change(screen.getByRole("combobox", { name: /Event type/ }), {
    target: { value: "decision.recorded" },
  });
  await waitFor(() =>
    assert.ok(
      stub?.calls.some((call) => call.url === "/api/events?limit=50&type=decision.recorded"),
    ),
  );

  assertNoForbiddenText();
});

test("clicking anywhere in an event row expands the full-width card", async () => {
  stub = installFetch(handler);

  render(<EventsPage />);

  const title = await screen.findByText("Published “Void Sector Zero - Dead Space Enigma”");
  const row = title.closest("tr");
  assert.ok(row !== null);
  fireEvent.click(row);

  const toggle = screen.getByRole("button", { name: "Hide details for event 103894" });
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.ok(screen.getByText(/Discovery scored this release at or above the minimum score/));

  fireEvent.click(toggle);
  assert.equal(screen.queryByText(/Discovery scored this release at or above the minimum score/), null);
  assertNoForbiddenText();
});

test("a bulk wanted delete card lists every affected item", async () => {
  stub = installFetch(handler);

  render(<EventsPage />);

  const title = await screen.findByText("Bulk wanted delete: 2 items removed");
  const row = title.closest("tr");
  assert.ok(row !== null);
  fireEvent.click(row);

  const detail = (await screen.findByText(/A single bulk delete matched 2 wanted items/)).closest(
    "tr",
  );
  assert.ok(detail !== null);
  await screen.findByText("Affected items (2)");
  const card = detail.textContent ?? "";
  assert.match(card, /Wanted list · bulk delete/);
  assert.match(card, /Ohm Hourani - YOYAKU/);
  assert.match(card, /Kirby Air Riders NSW2-nogrp/);
  assert.equal(screen.getAllByText("removed (was wanted)").length, 2);
  assertNoForbiddenText();
});

test("decision cards show the reason table, quality provenance and release key", async () => {
  stub = installFetch(handler);

  render(<EventsPage />);

  const title = await screen.findByText(/Rejected “Show S01E01”/);
  const row = title.closest("tr");
  assert.ok(row !== null);
  fireEvent.click(row);

  const detail = (await screen.findByText(/A rule rejected this release/)).closest("tr");
  assert.ok(detail !== null);
  await screen.findByText("language_not_allowed");
  const card = detail.textContent ?? "";
  assert.match(card, /Reasons \(1\)/);
  assert.match(card, /Audio track is not in the allowed languages/);
  assert.match(card, /validator\.language/);
  assert.match(card, /NTb · rank 1 · preferred-group v2/);
  assert.match(card, /Release key/);
  assert.match(card, /0f1e2d/);
  assert.match(card, /quality 0\.9/);
  assertNoForbiddenText();
});

test("modern event filters populate the API query", async () => {
  stub = installFetch(handler);

  render(<EventsPage />);
  await screen.findByText("Published “Void Sector Zero - Dead Space Enigma”");

  fireEvent.change(screen.getByRole("combobox", { name: /^Class/ }), {
    target: { value: "decisions" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: /^Event type/ }), {
    target: { value: "decision.recorded" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: /^Media/ }), {
    target: { value: "tv" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: /^Decision outcome/ }), {
    target: { value: "rejected" },
  });
  fireEvent.change(screen.getByPlaceholderText("e.g. quality_unknown"), {
    target: { value: "quality_unknown" },
  });
  fireEvent.change(screen.getByPlaceholderText("e.g. language_not_allowed"), {
    target: { value: "language_not_allowed" },
  });
  fireEvent.change(screen.getByPlaceholderText("exact id"), {
    target: { value: "show-s1e1" },
  });
  fireEvent.change(screen.getByPlaceholderText("info hash, or indexerId:guid"), {
    target: { value: "0f1e2d" },
  });
  fireEvent.change(screen.getByPlaceholderText("run id"), {
    target: { value: "run-2" },
  });

  await waitFor(() => {
    const call = stub?.calls.find((entry) => {
      const params = new URL(entry.url, "http://localhost").searchParams;
      return (
        entry.url.startsWith("/api/events?") &&
        params.get("releaseIdentity") === "0f1e2d" &&
        params.get("runId") === "run-2"
      );
    });
    assert.ok(call, "expected the full filter query");
    const params = new URL(call.url, "http://localhost").searchParams;
    assert.equal(params.get("limit"), "50");
    assert.equal(params.get("eventClass"), "decisions");
    assert.equal(params.get("type"), "decision.recorded");
    assert.equal(params.get("mediaType"), "tv");
    assert.equal(params.get("outcome"), "rejected");
    assert.equal(params.get("gate"), "quality_unknown");
    assert.equal(params.get("reasonCode"), "language_not_allowed");
    assert.equal(params.get("subjectId"), "show-s1e1");
    assert.equal(params.get("runId"), "run-2");
  });
  assert.ok(await screen.findByText(/Rejected “Show S01E01”/));
  assert.equal(screen.queryByText("Published “Void Sector Zero - Dead Space Enigma”"), null);
  assertNoForbiddenText();
});

test("an events.pruned marker explains the cleanup and links to the Event log pane", async () => {
  stub = installFetch(handler);
  render(<EventsPage />);

  const title = await screen.findByText(/Event log pruned: 300 removed/);
  fireEvent.click(title.closest("tr") as HTMLElement);
  assert.ok(
    await screen.findByText(/The retention cleanup deleted events older than 120 days/),
  );
  const link = screen.getByRole("link", { name: "Event log settings" });
  assert.equal(link.getAttribute("href"), "/settings?scope=shared&category=__events");
  assertNoForbiddenText();
});

test("events reads its initial filters from the URL", async () => {
  window.history.replaceState(null, "", "/events?type=decision.recorded&outcome=rejected");
  stub = installFetch(handler);

  render(<EventsPage />);

  await waitFor(() =>
    assert.ok(
      stub?.calls.some((call) => {
        const params = new URL(call.url, "http://localhost").searchParams;
        return (
          params.get("type") === "decision.recorded" &&
          params.get("outcome") === "rejected"
        );
      }),
    ),
  );
  assertNoForbiddenText();
});

test("an import event links to Downloads, Library and Decisions, not a removed import page", async () => {
  const importEvent = {
    id: 500001,
    at: "2026-12-16T12:00:00.000Z",
    type: "import.placed",
    actor: "job:import-poll",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    runId: null,
    payload: { files: 1, refused: 0, targetRoot: "/movies" },
  };
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/events?")) return json({ events: [importEvent] });
    return handler(call);
  });
  render(<EventsPage />);

  const toggle = await screen.findByRole("button", { name: "Show details for event 500001" });
  fireEvent.click(toggle);
  const manage = await screen.findByText("Where to manage this");
  const links = [...(manage.parentElement?.querySelectorAll("a") ?? [])].map((link) => [
    link.textContent?.trim(),
    link.getAttribute("href"),
  ]);
  assert.deepEqual(links, [
    ["Downloads", "/downloads"],
    ["Library", "/library"],
    ["Decisions", "/events?type=decision.recorded"],
  ]);
  assertNoForbiddenText();
});
