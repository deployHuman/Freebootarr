import { test } from "node:test";
import assert from "node:assert/strict";

import { explainEvent } from "../lib/events";
import { EVENT_TYPE } from "../lib/events/constants";
import type { EventRecord } from "../lib/types";

const GENERIC_FALLBACK = /does not have a tailored explanation yet/;

function baseEvent(overrides: Partial<EventRecord>): EventRecord {
  return {
    id: 1,
    at: "2026-12-18T12:00:00.000Z",
    type: EVENT_TYPE.subtitleWritten,
    actor: "core:subtitles",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "movie:603",
    runId: "run-subtitles-1",
    payload: {},
    ...overrides,
  };
}

test("a written subtitle explains the sidecar placed next to the media file", () => {
  const event = baseEvent({
    subjectId: "movie:603",
    payload: {
      mediaPath: "/library/movies/The Matrix (1999)/The Matrix (1999).mkv",
      targetPath: "/library/movies/The Matrix (1999)/The Matrix (1999).en.srt",
      language: "en",
      provider: "opensubtitles",
      backupPath: "/library/movies/The Matrix (1999)/The Matrix (1999).en.srt.bak",
      bytes: 41234,
    },
  });

  const explanation = explainEvent(event);
  assert.doesNotMatch(explanation.explanation, GENERIC_FALLBACK);
  assert.match(explanation.title, /written/i);
  assert.equal(explanation.subclass, "Subtitle · written");
  assert.match(explanation.explanation, /sidecar/i);

  const facts = new Map(explanation.facts.map((fact) => [fact.label, fact.value]));
  assert.equal(facts.get("Language"), "en");
  assert.equal(facts.get("Provider"), "opensubtitles");
  assert.equal(
    facts.get("Path"),
    "/library/movies/The Matrix (1999)/The Matrix (1999).en.srt",
  );
  assert.equal(facts.get("Media"), "/library/movies/The Matrix (1999)/The Matrix (1999).mkv");
  assert.equal(facts.get("Bytes"), "41234");
  assert.equal(facts.get("Subject"), "movie · movie:603");
  assert.match(explanation.explanation, /was not changed/);
  assert.equal(explanation.decision, null);
});

test("a refused subtitle explains that nothing was written and shows code and reason", () => {
  const event = baseEvent({
    type: EVENT_TYPE.subtitleRefused,
    subjectKind: "series",
    subjectId: "series:1399",
    payload: {
      mediaPath: "/library/tv/Show/Season 1/Show.S01E01.mkv",
      targetPath: "/library/tv/Show/Season 1/Show.S01E01.sv.srt",
      language: "sv",
      provider: "opensubtitles",
      score: 0.42,
      code: "below-threshold",
      reason: "best candidate score 0.42 is below 0.8",
    },
  });

  const explanation = explainEvent(event);
  assert.doesNotMatch(explanation.explanation, GENERIC_FALLBACK);
  assert.match(explanation.title, /refused/i);
  assert.equal(explanation.subclass, "Subtitle · refused");
  assert.match(explanation.explanation, /No subtitle sidecar was written/);

  const facts = new Map(explanation.facts.map((fact) => [fact.label, fact.value]));
  assert.equal(facts.get("Language"), "sv");
  assert.equal(facts.get("Provider"), "opensubtitles");
  assert.equal(facts.get("Path"), "/library/tv/Show/Season 1/Show.S01E01.sv.srt");
  assert.equal(facts.get("Score"), "0.42");
  assert.equal(facts.get("Code"), "below-threshold");
  assert.equal(facts.get("Reason"), "best candidate score 0.42 is below 0.8");
  assert.equal(facts.get("Subject"), "series · series:1399");
  assert.deepEqual(
    explanation.actions.map((action) => action.href),
    ["/library", "/downloads"],
  );
  assert.equal(explanation.decision, null);
});

test("an unrelated event still falls back to the generic explanation", () => {
  const event = baseEvent({
    type: "unmatched.event",
    payload: { reason: "waiting for review" },
  });

  const explanation = explainEvent(event);
  assert.match(explanation.explanation, GENERIC_FALLBACK);
});
