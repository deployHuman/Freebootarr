import { test } from "node:test";
import assert from "node:assert/strict";
import { EVENT_TYPE, FACT_LABEL, explainEvent } from "../lib/events";
import type { EventExplanation } from "../lib/events";
import type { EventRecord } from "../lib/types";

function compatEvent(
  type: string,
  payload: Record<string, unknown>,
  overrides: Partial<EventRecord> = {},
): EventRecord {
  return {
    id: 101,
    at: "2026-12-18T10:00:00.000Z",
    type,
    actor: "compat:api",
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    payload,
    ...overrides,
  };
}

function factValue(explanation: EventExplanation, label: string): string | null {
  return explanation.facts.find((fact) => fact.label === label)?.value ?? null;
}

function assertTailored(explanation: EventExplanation): void {
  assert.equal(explanation.classId, "access");
  assert.doesNotMatch(explanation.explanation, /tailored explanation yet/);
  assert.match(explanation.explanation, /\*arr-style API client/);
  assert.match(explanation.explanation, /not from the Freebootarr dashboard/);
  assert.equal(explanation.decision, null);
}

test("a compat command explains the client request and shows status and message", () => {
  const explanation = explainEvent(
    compatEvent(EVENT_TYPE.compatCommand, {
      command: "MoviesSearch",
      status: "completed",
      message: "MoviesSearch: 4 considered, 3 promoted, 0 rejected, 1 below floor",
    }),
  );

  assertTailored(explanation);
  assert.match(explanation.title, /MoviesSearch/);
  assert.match(explanation.title, /completed/);
  assert.equal(factValue(explanation, FACT_LABEL.command), "MoviesSearch");
  assert.equal(factValue(explanation, FACT_LABEL.status), "completed");
  assert.match(factValue(explanation, FACT_LABEL.message) ?? "", /4 considered/);
  assert.ok(explanation.actions.some((action) => action.label === "Access"));
});

test("a refused compat command keeps the presented name when there is one", () => {
  const explanation = explainEvent(
    compatEvent(EVENT_TYPE.compatCommandRefused, { command: "DeleteLibrary" }),
  );

  assertTailored(explanation);
  assert.match(explanation.title, /DeleteLibrary/);
  assert.match(explanation.explanation, /does not recognise/);
  assert.equal(factValue(explanation, FACT_LABEL.command), "DeleteLibrary");
  assert.ok(explanation.actions.some((action) => action.label === "Access"));
});

test("a refused compat target names the command and the target id", () => {
  const explanation = explainEvent(
    compatEvent(EVENT_TYPE.compatCommandTargetRefused, {
      command: "MissingEpisodeSearch",
      target: "seriesId 999999",
    }),
  );

  assertTailored(explanation);
  assert.match(explanation.title, /MissingEpisodeSearch/);
  assert.match(explanation.title, /seriesId 999999/);
  assert.equal(factValue(explanation, FACT_LABEL.command), "MissingEpisodeSearch");
  assert.equal(factValue(explanation, FACT_LABEL.target), "seriesId 999999");
});

test("a compat title create shows the title id, catalog key and monitored state", () => {
  const explanation = explainEvent(
    compatEvent(
      EVENT_TYPE.compatTitleCreated,
      {
        id: 12,
        catalogKey: "movie:movie:tmdb:603",
        monitored: true,
        qualityProfileId: 2,
        rootFolderPath: "/media/movies",
      },
      { mediaType: "movie", subjectKind: "movie", subjectId: "tmdb:603" },
    ),
  );

  assertTailored(explanation);
  assert.equal(factValue(explanation, FACT_LABEL.id), "12");
  assert.equal(factValue(explanation, FACT_LABEL.catalogKey), "movie:movie:tmdb:603");
  assert.equal(factValue(explanation, FACT_LABEL.media), "movie");
  assert.equal(factValue(explanation, FACT_LABEL.monitored), "yes");
  assert.equal(factValue(explanation, FACT_LABEL.qualityProfileId), "2");
  assert.equal(factValue(explanation, FACT_LABEL.rootFolderPath), "/media/movies");
  assert.match(explanation.explanation, /added a title/);
  assert.ok(explanation.actions.some((action) => action.label === "Library"));
  assert.ok(explanation.actions.some((action) => action.label === "Access"));
});

test("a compat title update reports an unmonitored record and omits absent profile fields", () => {
  const explanation = explainEvent(
    compatEvent(
      EVENT_TYPE.compatTitleUpdated,
      {
        id: 12,
        catalogKey: "tv:series:tvdb:81189",
        monitored: false,
      },
      { mediaType: "tv", subjectKind: "series", subjectId: "tvdb:81189" },
    ),
  );

  assertTailored(explanation);
  assert.match(explanation.explanation, /re-sent an existing title/);
  assert.equal(factValue(explanation, FACT_LABEL.id), "12");
  assert.equal(factValue(explanation, FACT_LABEL.media), "tv");
  assert.equal(factValue(explanation, FACT_LABEL.monitored), "no");
  assert.equal(factValue(explanation, FACT_LABEL.qualityProfileId), null);
  assert.equal(factValue(explanation, FACT_LABEL.rootFolderPath), null);
});
