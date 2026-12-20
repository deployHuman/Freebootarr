import { test } from "node:test";
import assert from "node:assert/strict";

import {
  combineWantedStatuses,
  wantedAcquireStatusOf,
  type WantedItem,
  type WantedStatusDecision,
  type WantedStatusGrab,
} from "../src/index.js";

const NOW = "2026-12-19T18:00:00.000Z";

function item(overrides: Partial<WantedItem> = {}): WantedItem {
  return {
    id: "wanted-1",
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1567605",
    subjectName: "Ebenezer (2026)",
    state: "wanted",
    reason: "wanted from Discover",
    createdAt: "2026-12-19T16:49:43.000Z",
    updatedAt: "2026-12-19T16:49:43.000Z",
    runId: null,
    origin: "manual",
    ...overrides,
  };
}

function rejection(
  reasons: readonly { code: string; message: string }[],
  outcome: "rejected" | "deferred" = "rejected",
): WantedStatusDecision {
  return {
    outcome,
    gate: reasons[0]?.code ?? null,
    reasonsJson: JSON.stringify(
      reasons.map((reason) => ({ ...reason, severity: "reject" })),
    ),
  };
}

function statusOf(overrides: Partial<Parameters<typeof wantedAcquireStatusOf>[0]> = {}) {
  return wantedAcquireStatusOf({
    item: item(),
    attempt: null,
    decisions: [],
    grab: null,
    now: NOW,
    retryAfterHours: 6,
    ...overrides,
  });
}

test("an item that has never been searched says so", () => {
  const status = statusOf();
  assert.equal(status.phase, "not-searched");
  assert.match(status.summary, /Not searched yet/);
  assert.equal(status.lastSearchedAt, null);
  assert.equal(status.nextRetryAt, null);
});

test("an empty search is distinguishable from releases that were rejected", () => {
  const attempt = {
    outcome: "no_match",
    at: "2026-12-19T17:00:00.000Z",
    runId: "run-1",
    decisionId: null,
    grabId: null,
    detail: "the search returned no candidates (1 site answered)",
  };
  const empty = statusOf({ attempt });
  assert.equal(empty.phase, "no-results");
  assert.match(empty.summary, /no releases were found/);
  assert.equal(empty.detail, attempt.detail);
  assert.equal(empty.nextRetryAt, "2026-12-19T23:00:00.000Z");
});

test("quality rejections are grouped so a card says why nothing qualified", () => {
  const status = statusOf({
    attempt: {
      outcome: "no_match",
      at: "2026-12-19T17:00:00.000Z",
      runId: "run-1",
      decisionId: null,
      grabId: null,
      detail: "no candidate was approved (3 evaluated)",
    },
    decisions: [
      rejection([
        { code: "quality_unknown", message: "quality could not be determined from the candidate" },
      ]),
      rejection([
        { code: "quality_unknown", message: "quality could not be determined from the candidate" },
      ]),
      rejection([
        {
          code: "quality_not_allowed",
          message: "quality rank 8 (WEB 1080p) is below the movie quality profile floor rank 10",
        },
      ]),
    ],
  });
  assert.equal(status.phase, "no-qualifying");
  assert.equal(status.rejected, 3);
  assert.equal(status.considered, 3);
  assert.match(status.summary, /3 releases found, but none met your quality settings/);
  assert.equal(status.reasons[0]?.gate, "quality_unknown");
  assert.equal(status.reasons[0]?.count, 2);
  assert.equal(status.reasons[1]?.gate, "quality_not_allowed");
  assert.equal(status.reasons[1]?.count, 1);
});

test("search failures keep their detail instead of looking like an empty result", () => {
  const status = statusOf({
    attempt: {
      outcome: "error",
      at: "2026-12-19T17:00:00.000Z",
      runId: "run-1",
      decisionId: null,
      grabId: null,
      detail: "search failed: timeout",
    },
  });
  assert.equal(status.phase, "search-error");
  assert.equal(status.detail, "search failed: timeout");
  assert.equal(status.nextRetryAt, "2026-12-19T23:00:00.000Z");
});

test("the grab record moves the status from downloading through stalled and import", () => {
  const attempt = {
    outcome: "grabbed",
    at: "2026-12-19T17:00:00.000Z",
    runId: "run-1",
    decisionId: 12,
    grabId: "grab-1",
    detail: "Ebenezer.2026.1080p.BluRay.x264-GRP",
  };
  const grabbed = item({ state: "grabbed" });
  const states: [WantedStatusGrab, string][] = [
    [{ state: "downloading", decisionId: 12, endReason: null }, "downloading"],
    [{ state: "stalled", decisionId: 12, endReason: "no-peers" }, "stalled"],
    [{ state: "failed", decisionId: 12, endReason: "send-refused:auth" }, "download-failed"],
    [{ state: "finished", decisionId: 12, endReason: null }, "import-pending"],
    [{ state: "finished", decisionId: null, endReason: null }, "import-blocked"],
  ];
  for (const [grab, phase] of states) {
    const status = statusOf({ item: grabbed, attempt, grab });
    assert.equal(status.phase, phase, `grab state ${grab.state}/${String(grab.decisionId)}`);
    assert.equal(status.grabId, "grab-1");
  }
  const finished = statusOf({
    item: grabbed,
    attempt,
    grab: { state: "finished", decisionId: null, endReason: null },
  });
  assert.match(finished.summary, /no approved decision/);
});

test("a refused duplicate shows the existing finished download instead of only the refusal", () => {
  const attempt = {
    outcome: "refused",
    at: "2026-12-19T17:00:00.000Z",
    runId: "run-1",
    decisionId: 12,
    grabId: "grab-retry",
    detail: "the client did not accept the grab (state failed)",
  };
  const duplicate = statusOf({
    attempt,
    grab: { state: "failed", decisionId: 12, endReason: "send-refused:rejected" },
    existingGrab: { state: "finished", decisionId: null, endReason: null },
  });
  assert.equal(duplicate.phase, "import-blocked");
  assert.equal(duplicate.grabState, "finished");
  assert.match(duplicate.summary, /Already downloaded/);
  assert.match(duplicate.detail ?? "", /refused because the client already holds this release/);

  const downloading = statusOf({
    attempt,
    grab: { state: "failed", decisionId: 12, endReason: "send-refused:rejected" },
    existingGrab: { state: "downloading", decisionId: null, endReason: null },
  });
  assert.equal(downloading.phase, "downloading");
  assert.equal(downloading.grabState, "downloading");

  const noExisting = statusOf({
    attempt,
    grab: { state: "failed", decisionId: 12, endReason: "send-refused:auth" },
  });
  assert.equal(noExisting.phase, "download-failed");
  assert.match(noExisting.summary, /refused the grab/);
});

test("an imported item, a paused item and a disabled media type are not shown as waiting", () => {
  assert.equal(statusOf({ item: item({ state: "imported" }) }).phase, "imported");
  assert.equal(statusOf({ item: item({ state: "ignored" }) }).phase, "paused");
  assert.equal(statusOf({ mediaEnabled: false }).phase, "paused");
  assert.equal(statusOf({ acquireEnabled: false }).phase, "paused");
});

test("several wanted entries combine into one status with each phase counted", () => {
  const downloading = statusOf({
    item: item({ id: "w1", state: "grabbed", subjectId: "tmdb:1:s1" }),
    attempt: {
      outcome: "grabbed",
      at: "2026-12-19T17:00:00.000Z",
      runId: "run-1",
      decisionId: 12,
      grabId: "grab-1",
      detail: "Show.S01.1080p",
    },
    grab: { state: "downloading", decisionId: 12, endReason: null },
  });
  const waiting = statusOf({
    item: item({ id: "w2", subjectId: "tmdb:1:s2" }),
    attempt: {
      outcome: "no_match",
      at: "2026-12-19T17:30:00.000Z",
      runId: "run-2",
      decisionId: null,
      grabId: null,
      detail: "no candidate was approved (1 evaluated)",
    },
    decisions: [rejection([{ code: "quality_unknown", message: "quality unknown" }])],
  });
  const combined = combineWantedStatuses([downloading, waiting]);
  assert.ok(combined !== null);
  assert.equal(combined.phase, "downloading");
  assert.match(combined.summary, /2 wanted entries: 1 downloading, 1 no qualifying release/);
  assert.equal(combined.lastSearchedAt, "2026-12-19T17:30:00.000Z");
  assert.equal(combined.reasons[0]?.message, "quality unknown");
});

test("an outside match reports a downloaded copy without an approved grab", () => {
  const status = statusOf({
    attempt: {
      outcome: "no_match",
      at: "2026-12-19T17:00:00.000Z",
      runId: "run-1",
      decisionId: null,
      grabId: null,
      detail: "no candidate was approved (1 evaluated)",
    },
    decisions: [rejection([{ code: "quality_unknown", message: "quality unknown" }])],
    outsideMatch: { clientId: "qbit-main", itemName: "Ebenezer.2026.HC.1080p.WEB-DL" },
  });
  assert.equal(status.phase, "outside-match");
  assert.match(status.summary, /Downloaded outside Freebootarr/);
  assert.match(status.detail ?? "", /Ebenezer\.2026\.HC\.1080p\.WEB-DL/);
  assert.match(status.detail ?? "", /qbit-main/);
});

test("an unapproved finished download has a short summary and the duplicate hint in detail", () => {
  const status = statusOf({
    attempt: {
      outcome: "refused",
      at: "2026-12-19T17:00:00.000Z",
      runId: "run-1",
      decisionId: 12,
      grabId: "grab-retry",
      detail: "the client did not accept the grab (state failed)",
    },
    grab: { state: "failed", decisionId: 12, endReason: "send-refused:rejected" },
    existingGrab: { state: "finished", decisionId: null, endReason: null },
  });
  assert.equal(status.phase, "import-blocked");
  assert.equal(status.summary, "Already downloaded — needs manual import.");
  assert.match(status.detail ?? "", /A later grab was refused/);
});
