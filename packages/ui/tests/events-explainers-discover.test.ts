import { test } from "node:test";
import assert from "node:assert/strict";

import { explainEvent } from "../lib/events";
import { DECISIONS_ACTION, TASTE_ACTION, wantedAction } from "../lib/events/actions";
import type { EventRecord } from "../lib/types";

function factMap(event: EventRecord): Record<string, string> {
  const explanation = explainEvent(event);
  return Object.fromEntries(explanation.facts.map((fact) => [fact.label, fact.value]));
}

const WANT_TV: EventRecord = {
  id: 104210,
  at: "2026-12-17T09:14:02.000Z",
  type: "discover.want.applied",
  actor: "api:admin",
  mediaType: "tv",
  subjectKind: "series",
  subjectId: "tmdb:1399",
  runId: null,
  payload: {
    media: "tv",
    tmdbId: "1399",
    catalogKey: "tv:series:tmdb:1399",
    mode: "all",
    tracking: "future",
    seasons: [1, 2],
    created: 2,
    createdIds: ["wanted-a725bb8edff67e140e593cb4", "wanted-b81c3f0941aa5d2e6f7c8b90"],
    refused: [],
  },
};

const WANT_MOVIE_CAPPED: EventRecord = {
  id: 104211,
  at: "2026-12-17T09:15:30.000Z",
  type: "discover.want.applied",
  actor: "api:admin",
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "tmdb:603",
  runId: null,
  payload: {
    media: "movie",
    tmdbId: "603",
    catalogKey: "movie:movie:tmdb:603",
    mode: null,
    tracking: "future",
    seasons: [],
    created: 0,
    createdIds: [],
    refused: [
      {
        id: "wanted-c931d20503bb6f417f6a9c21",
        mediaType: "movie",
        reason: "total",
        limit: 5,
        used: 5,
        message: "Active wanted cap reached (5 of 5)",
      },
    ],
  },
};

const DISMISSED: EventRecord = {
  id: 104212,
  at: "2026-12-17T09:16:12.000Z",
  type: "discover.dismissed",
  actor: "api:admin",
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "tmdb:603",
  runId: null,
  payload: {
    media: "movie",
    tmdbId: "603",
    catalogKey: "movie:movie:tmdb:603",
  },
};

const MUSIC_RECOMMENDED: EventRecord = {
  id: 104213,
  at: "2026-12-17T03:00:00.000Z",
  type: "discover.music.recommended",
  actor: "job:music-discovery",
  mediaType: "music",
  subjectKind: null,
  subjectId: null,
  runId: "run-music-2026-12-17",
  payload: {
    decisionIds: [9101, 9102, 9103],
    tasteFingerprint: "4f7d2a9c1e8b6035a1d2c3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4",
  },
};

test("discover.want.applied explains a TV series that added seasonal wanted items", () => {
  const explanation = explainEvent(WANT_TV);
  assert.equal(explanation.classId, "decisions");
  assert.equal(explanation.classLabel, "Decisions");
  assert.equal(explanation.subclass, "Discover · added to wanted list");
  assert.equal(explanation.title, "Added 2 wanted items from “tv:series:tmdb:1399”");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.match(explanation.explanation, /2 new wanted items/);
  assert.match(explanation.explanation, /tracking setting/);

  const facts = factMap(WANT_TV);
  assert.equal(facts["Media"], "tv");
  assert.equal(facts["Catalog key"], "tv:series:tmdb:1399");
  assert.equal(facts["TMDb id"], "1399");
  assert.equal(facts["Mode"], "all");
  assert.equal(facts["Tracking"], "future");
  assert.equal(facts["Seasons"], "1, 2");
  assert.equal(facts["Created"], "2");
  assert.equal(facts["Created IDs"], "wanted-a725bb8edff67e140e593cb4, wanted-b81c3f0941aa5d2e6f7c8b90");
  assert.equal(facts["Refused"], "0");

  assert.deepEqual(explanation.actions, [wantedAction("tv")]);
  assert.equal(explanation.decision, null);
});

test("discover.want.applied names a refused wanted cap instead of claiming an add", () => {
  const explanation = explainEvent(WANT_MOVIE_CAPPED);
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.equal(explanation.title, "Wanted cap refused “movie:movie:tmdb:603”");
  assert.match(explanation.explanation, /no new wanted items were written/);
  assert.match(explanation.explanation, /1 wanted item was refused by a wanted cap/);
  assert.match(explanation.explanation, /Active wanted cap reached \(5 of 5\)/);

  const facts = factMap(WANT_MOVIE_CAPPED);
  assert.equal(facts["Media"], "movie");
  assert.equal(facts["Created"], "0");
  assert.equal(facts["Refused"], "1");
  assert.equal(facts["Seasons"], undefined);

  assert.deepEqual(explanation.actions, [wantedAction("movie")]);
  assert.equal(explanation.decision, null);
});

test("discover.dismissed explains the dismissal and the paired policy change", () => {
  const explanation = explainEvent(DISMISSED);
  assert.equal(explanation.classId, "decisions");
  assert.equal(explanation.classLabel, "Decisions");
  assert.equal(explanation.subclass, "Discover · card dismissed");
  assert.equal(explanation.title, "Dismissed “movie:movie:tmdb:603” from Discover");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.match(explanation.explanation, /tracking to never/);
  assert.match(explanation.explanation, /library policy event/);

  const facts = factMap(DISMISSED);
  assert.equal(facts["Media"], "movie");
  assert.equal(facts["Catalog key"], "movie:movie:tmdb:603");
  assert.equal(facts["TMDb id"], "603");

  assert.deepEqual(explanation.actions, [wantedAction("movie")]);
  assert.equal(explanation.decision, null);
});

test("discover.music.recommended shows the decision count, ids and taste fingerprint", () => {
  const explanation = explainEvent(MUSIC_RECOMMENDED);
  assert.equal(explanation.classId, "decisions");
  assert.equal(explanation.classLabel, "Decisions");
  assert.equal(explanation.subclass, "Discover · music recommendations");
  assert.equal(explanation.title, "Music discovery recorded 3 recommendations");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.match(explanation.explanation, /taste fingerprint/);

  const facts = factMap(MUSIC_RECOMMENDED);
  assert.equal(facts["Run"], "run-music-2026-12-17");
  assert.equal(facts["Decision ids"], "9101, 9102, 9103");
  assert.equal(
    facts["Taste fingerprint"],
    "4f7d2a9c1e8b6035a1d2c3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4",
  );

  assert.deepEqual(explanation.actions, [DECISIONS_ACTION, TASTE_ACTION]);
  assert.equal(explanation.decision, null);
});

test("discover.music.recommended handles a run with no recommendations", () => {
  const empty: EventRecord = {
    ...MUSIC_RECOMMENDED,
    id: 104214,
    payload: { decisionIds: [], tasteFingerprint: "b".repeat(64) },
  };
  const explanation = explainEvent(empty);
  assert.equal(explanation.title, "Music discovery recorded no recommendations");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.equal(factMap(empty)["Decision ids"], undefined);
});

test("discover explainer falls back for events it does not own", () => {
  const other: EventRecord = {
    id: 104215,
    at: "2026-12-17T09:20:00.000Z",
    type: "discover.unknown",
    actor: "api:admin",
    mediaType: "movie",
    subjectKind: null,
    subjectId: "tmdb:603",
    runId: null,
    payload: { media: "movie" },
  };
  const explanation = explainEvent(other);
  assert.equal(explanation.classId, "decisions");
  assert.match(explanation.explanation, /does not have a tailored explanation yet/);
});
