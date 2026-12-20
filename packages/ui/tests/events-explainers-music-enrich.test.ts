import { test } from "node:test";
import assert from "node:assert/strict";

import { EVENT_TYPE, eventClassOfType, explainEvent } from "../lib/events";
import { explainMusicEnrich } from "../lib/events/explainers/music-enrich";
import type { EventExplanation } from "../lib/events";
import type { EventRecord } from "../lib/types";

function factValue(explanation: EventExplanation, label: string): string | null {
  return explanation.facts.find((fact) => fact.label === label)?.value ?? null;
}

function albumEvent(
  payload: Record<string, unknown>,
  overrides: Partial<Pick<EventRecord, "type" | "subjectId">> = {},
): EventRecord {
  return {
    id: 4201,
    at: "2026-12-18T14:45:00.000Z",
    type: EVENT_TYPE.musicEnrichSettled,
    actor: "core:jobs",
    mediaType: "music",
    subjectKind: "job",
    subjectId: "music-enrich",
    runId: null,
    payload,
    ...overrides,
  };
}

test("a failed album waiting to retry shows the reason, retry time and zero written counts", () => {
  const retryAt = "2026-12-18T15:15:23.736Z";
  const reason = "MusicBrainz lookup failed: 503 Service Unavailable (503); it asked to wait";
  const explanation = explainEvent(
    albumEvent({
      catalogKey: "music:release:8b0f6a29",
      status: "failed",
      releaseMbid: "b3a6f9e2-6a8f-4d1e-9d3a-1e5c7b2a9f00",
      reason,
      counts: {
        files: 11,
        matched: 0,
        tagsPlanned: 0,
        tagsWritten: 0,
        tagsSkipped: 0,
        tagsRefused: 0,
        tagsFailed: 0,
        artifactsWritten: 0,
        artifactsPlanned: 0,
        artifactsSkipped: 0,
        artifactsRefused: 0,
        artifactsFailed: 0,
      },
      retryAt,
    }),
  );

  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.equal(explanation.title, "Album music enrichment failed; retry scheduled");
  assert.match(explanation.explanation, /one album settling inside the “Music enrichment” job/);
  assert.match(explanation.explanation, /not the job attempt itself/);
  assert.match(explanation.explanation, /another attempt at the retry time/);
  assert.equal(factValue(explanation, "Status"), "failed");
  assert.equal(factValue(explanation, "Job id"), "music-enrich");
  assert.equal(factValue(explanation, "Catalog key"), "music:release:8b0f6a29");
  assert.equal(factValue(explanation, "Release MBID"), "b3a6f9e2-6a8f-4d1e-9d3a-1e5c7b2a9f00");
  assert.equal(factValue(explanation, "Retry at"), retryAt);
  assert.equal(factValue(explanation, "Reason"), reason);
  assert.equal(factValue(explanation, "Files"), "11");
  assert.equal(factValue(explanation, "Tags written"), "0");
  assert.equal(factValue(explanation, "Artifacts written"), "0");
  assert.equal(explanation.decision, null);
  assert.ok(explanation.actions.some((action) => action.href === "/library"));
  assert.ok(
    explanation.actions.some(
      (action) =>
        action.label === "Scheduled tasks" &&
        action.href.startsWith("/settings?scope=shared&category=jobs"),
    ),
  );
});

test("a finished album shows what was written and has no retry time", () => {
  const explanation = explainEvent(
    albumEvent({
      catalogKey: "music:release:done-42",
      status: "done",
      releaseMbid: "a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      reason: null,
      counts: {
        files: 10,
        matched: 10,
        tagsPlanned: 10,
        tagsWritten: 10,
        tagsSkipped: 0,
        tagsRefused: 0,
        tagsFailed: 0,
        artifactsWritten: 2,
        artifactsPlanned: 2,
        artifactsSkipped: 0,
        artifactsRefused: 0,
        artifactsFailed: 0,
      },
    }),
  );

  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.equal(explanation.title, "Album music enrichment done: 10 tags, 2 artifacts written");
  assert.match(explanation.explanation, /wrote its metadata/);
  assert.equal(factValue(explanation, "Status"), "done");
  assert.equal(factValue(explanation, "Retry at"), null);
  assert.equal(factValue(explanation, "Tags written"), "10");
  assert.equal(factValue(explanation, "Artifacts written"), "2");
  assert.equal(explanation.decision, null);
});

test("an unrelated event falls back to the generic explanation", () => {
  const event = albumEvent(
    { status: "finished" },
    { type: EVENT_TYPE.jobFinished, subjectId: "rss-sync" },
  );
  const explanation = explainMusicEnrich(event, event.payload, eventClassOfType(event.type));
  assert.match(explanation.explanation, /tailored explanation yet/);
});
