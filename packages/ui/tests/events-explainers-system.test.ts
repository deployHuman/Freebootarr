import { test } from "node:test";
import assert from "node:assert/strict";

import { explainEvent } from "../lib/events";
import type { EventExplanation, EventRecord } from "../lib/events";

function event(
  input: Pick<EventRecord, "type" | "payload"> &
    Partial<{
      actor: string;
      subjectKind: string | null;
      subjectId: string | null;
    }>,
): EventRecord {
  return {
    id: 1,
    at: "2026-12-18T12:00:00.000Z",
    actor: "api",
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    ...input,
  };
}

function fact(result: EventExplanation, label: string): string | undefined {
  return result.facts.find((entry) => entry.label === label)?.value;
}

function assertTailored(result: EventExplanation): void {
  assert.doesNotMatch(`${result.title} ${result.explanation}`, /tailored explanation yet/);
}

test("recovery.pruned reports what the cleanup removed, kept, refused and freed", () => {
  const result = explainEvent(
    event({
      type: "recovery.pruned",
      payload: {
        removed: 2,
        kept: 3,
        refused: 1,
        bytesFreed: 1_572_864,
        retentionDays: 30,
      },
    }),
  );

  assert.equal(result.classId, "system");
  assert.equal(result.classLabel, "System");
  assert.equal(result.subclass, "Recovery · copies pruned");
  assert.equal(result.title, "Recovery copies pruned: 2 removed");
  assertTailored(result);
  assert.match(result.explanation, /older than 30 days/);
  assert.match(result.explanation, /freeing 1.5 MiB/);
  assert.equal(fact(result, "Removed"), "2");
  assert.equal(fact(result, "Kept"), "3");
  assert.equal(fact(result, "Refused"), "1");
  assert.equal(fact(result, "Bytes freed"), "1.5 MiB");
  assert.equal(fact(result, "Retention"), "30 days");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/settings?scope=shared&category=__recovery", "/settings"],
  );
  assert.equal(result.decision, null);
});

test("recovery.restored names the copy, paths and displaced target", () => {
  const result = explainEvent(
    event({
      type: "recovery.restored",
      actor: "api",
      payload: {
        itemId: "tag-repair:42",
        kind: "tag-repair",
        fromPath: "/srv/music/.held/tag-repair/Artist/Album/01.flac.20261217T101500Z",
        toPath: "/srv/music/Artist/Album/01.flac",
        displacedTo: "/srv/music/.held/tag-repair/Artist/Album/01.flac.20261218T120000Z",
      },
    }),
  );

  assert.equal(result.classId, "system");
  assert.equal(result.subclass, "Recovery · copy restored");
  assert.equal(result.title, "Restored tag-repair backup");
  assertTailored(result);
  assert.match(result.explanation, /hold area/);
  assert.equal(fact(result, "Item id"), "tag-repair:42");
  assert.equal(fact(result, "Kind"), "tag-repair");
  assert.equal(
    fact(result, "From"),
    "/srv/music/.held/tag-repair/Artist/Album/01.flac.20261217T101500Z",
  );
  assert.equal(fact(result, "To"), "/srv/music/Artist/Album/01.flac");
  assert.equal(
    fact(result, "Displaced to"),
    "/srv/music/.held/tag-repair/Artist/Album/01.flac.20261218T120000Z",
  );
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/settings?scope=shared&category=__recovery", "/settings"],
  );
  assert.equal(result.decision, null);
});

test("setup.arr_import summarises the source *arr and applied counts", () => {
  const result = explainEvent(
    event({
      type: "setup.arr_import",
      actor: "setup:arr-import",
      payload: {
        kind: "sonarr",
        address: "http://sonarr:8989",
        dryRun: false,
        keySource: "initialize",
        counts: {
          set: 2,
          kept: 3,
          created: 2,
          already: 1,
          skipped: 1,
          failed: 0,
        },
      },
    }),
  );

  assert.equal(result.classId, "system");
  assert.equal(result.subclass, "Setup · *arr import");
  assert.equal(result.title, "Sonarr import applied: 2 provider rows created, 2 settings set");
  assertTailored(result);
  assert.match(result.explanation, /http:\/\/sonarr:8989/);
  assert.match(result.explanation, /Sonarr itself was not changed/);
  assert.equal(fact(result, "Kind"), "sonarr");
  assert.equal(fact(result, "Address"), "http://sonarr:8989");
  assert.equal(fact(result, "Key source"), "initialize");
  assert.equal(fact(result, "Created"), "2");
  assert.equal(fact(result, "Settings set"), "2");
  assert.equal(fact(result, "Kept"), "3");
  assert.equal(fact(result, "Already present"), "1");
  assert.equal(fact(result, "Skipped"), "1");
  assert.equal(fact(result, "Failed"), "0");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/settings"],
  );
  assert.equal(result.decision, null);
});
