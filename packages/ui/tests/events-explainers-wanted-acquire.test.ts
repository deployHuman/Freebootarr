import { test } from "node:test";
import assert from "node:assert/strict";

import { explainEvent, EVENT_TYPE } from "../lib/events";
import type { EventRecord } from "../lib/types";

const GRABBED_EVENT: EventRecord = {
  id: 1,
  at: "2026-12-18T03:00:00.000Z",
  type: EVENT_TYPE.wantedAcquireGrabbed,
  actor: "core:jobs",
  mediaType: null,
  subjectKind: "job",
  subjectId: "wanted-acquire",
  runId: "run-1",
  payload: {
    wantedId: "wanted-a725bb8edff67e140e593cb4",
    subjectId: "deezer:500",
    decisionId: 8450,
    grabId: "grab-job-1",
    release: "The Band - Blue Album [FLAC]",
  },
};

const FAILED_EVENT: EventRecord = {
  id: 2,
  at: "2026-12-18T03:00:05.000Z",
  type: EVENT_TYPE.wantedAcquireFailed,
  actor: "core:jobs",
  mediaType: null,
  subjectKind: "job",
  subjectId: "wanted-acquire",
  runId: "run-1",
  payload: {
    wantedId: "wanted-a725bb8edff67e140e593cb4",
    subjectId: "deezer:500",
    decisionId: 8450,
    reason: "grab failed: connection refused",
  },
};

function factValue(explanation: ReturnType<typeof explainEvent>, label: string): string | undefined {
  return explanation.facts.find((fact) => fact.label === label)?.value;
}

test("a wanted acquisition grab explains the release, grab and decision", () => {
  const explanation = explainEvent(GRABBED_EVENT);
  assert.equal(explanation.classId, "wanted");
  assert.equal(explanation.classLabel, "Wanted list");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.match(explanation.title, /The Band - Blue Album \[FLAC\]/);
  assert.equal(factValue(explanation, "Release"), "The Band - Blue Album [FLAC]");
  assert.equal(factValue(explanation, "Grab"), "grab-job-1");
  assert.equal(factValue(explanation, "Wanted id"), "wanted-a725bb8edff67e140e593cb4");
  assert.equal(factValue(explanation, "Subject"), "deezer:500");
  assert.equal(factValue(explanation, "Decision id"), "8450");
  assert.equal(factValue(explanation, "Run"), "run-1");
  assert.deepEqual(explanation.decision, {
    id: 8450,
    reason: null,
    components: null,
  });
  assert.deepEqual(
    explanation.actions.map((action) => action.label),
    ["Wanted list", "Downloads", "Decisions"],
  );
  assert.deepEqual(explanation.actions[0], {
    href: "/discover?view=wanted&media=all",
    label: "Wanted list",
  });
});

test("a wanted acquisition failure explains the reason and keeps the item on the wanted list", () => {
  const explanation = explainEvent(FAILED_EVENT);
  assert.equal(explanation.classId, "wanted");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.match(explanation.explanation, /stays on the wanted list/);
  assert.match(explanation.title, /deezer:500/);
  assert.equal(factValue(explanation, "Reason"), "grab failed: connection refused");
  assert.equal(factValue(explanation, "Wanted id"), "wanted-a725bb8edff67e140e593cb4");
  assert.equal(factValue(explanation, "Subject"), "deezer:500");
  assert.equal(factValue(explanation, "Decision id"), "8450");
  assert.equal(factValue(explanation, "Release"), undefined);
  assert.equal(factValue(explanation, "Grab"), undefined);
  assert.equal(explanation.decision?.id, 8450);
  assert.deepEqual(
    explanation.actions.map((action) => action.href),
    ["/discover?view=wanted&media=all", "/downloads", "/events?type=decision.recorded"],
  );
});

test("an unrelated event still falls back when handed to the wanted-acquire explainer", async () => {
  const { explainWantedAcquire } = await import("../lib/events/explainers/wanted-acquire");
  const event = {
    ...FAILED_EVENT,
    type: EVENT_TYPE.wantedAdded,
    payload: { item: { id: "wanted-1", subjectName: "Something" } },
  };
  const explanation = explainWantedAcquire(event, event.payload, {
    id: "wanted",
    label: "Wanted list",
    description: "Items it is trying to acquire.",
  });
  assert.match(explanation.explanation, /tailored explanation yet/);
});
