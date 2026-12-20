import { test } from "node:test";
import assert from "node:assert/strict";

import { explainEvent } from "../lib/events";
import type { EventExplanation } from "../lib/events";
import type { EventRecord, MediaType } from "../lib/types";

function event(
  input: Pick<EventRecord, "type" | "payload"> &
    Partial<{
      subjectKind: string | null;
      subjectId: string | null;
      mediaType: MediaType | null;
    }>,
): EventRecord {
  return {
    id: 1,
    at: "2026-12-18T12:00:00.000Z",
    actor: "import-poll",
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

function factLabels(result: EventExplanation): string[] {
  return result.facts.map((entry) => entry.label);
}

function assertTailored(result: EventExplanation): void {
  assert.doesNotMatch(`${result.title} ${result.explanation}`, /tailored explanation yet/);
}

test("import.files_deleted explains that the client removed the item after import", () => {
  const result = explainEvent(
    event({
      type: "import.files_deleted",
      subjectKind: "grab",
      subjectId: "grab-42",
      payload: { grabId: "grab-42", clientId: "qbit-main", itemId: "a1b2c3d4" },
    }),
  );

  assert.equal(result.classId, "imports");
  assert.equal(result.classLabel, "Imports");
  assert.equal(result.subclass, "Import · files deleted");
  assert.equal(result.title, "Download files deleted");
  assertTailored(result);
  assert.match(result.explanation, /download client removed/);
  assert.equal(fact(result, "Client"), "qbit-main");
  assert.equal(fact(result, "Item id"), "a1b2c3d4");
  assert.equal(fact(result, "Grab"), "grab-42");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/downloads", "/library"],
  );
  assert.equal(result.decision, null);
});

test("import.cleanup_waiting names the ratio and seed goal still to reach", () => {
  const result = explainEvent(
    event({
      type: "import.cleanup_waiting",
      subjectKind: "grab",
      subjectId: "grab-42",
      payload: { grabId: "grab-42", clientId: "qbit-main", ratio: 0.75, goal: 1.5 },
    }),
  );

  assert.equal(result.subclass, "Import · cleanup waiting");
  assert.equal(result.title, "Waiting for the seed goal: 0.75 of 1.5");
  assertTailored(result);
  assert.match(result.explanation, /seed goal/);
  assert.equal(fact(result, "Client"), "qbit-main");
  assert.equal(fact(result, "Ratio"), "0.75");
  assert.equal(fact(result, "Goal"), "1.5");
  assert.equal(fact(result, "Grab"), "grab-42");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/downloads", "/settings"],
  );
  assert.equal(result.decision, null);
});

test("import.held_sweep summarises the sweep counts without inventing fields", () => {
  const result = explainEvent(
    event({
      type: "import.held_sweep",
      payload: { removed: 2, kept: 3, refused: 1, warnings: 1 },
    }),
  );

  assert.equal(result.classId, "imports");
  assert.equal(result.subclass, "Import · held-copy sweep");
  assert.equal(result.title, "Held-copy sweep: 2 removed, 3 kept");
  assertTailored(result);
  assert.match(result.explanation, /held copies/);
  assert.deepEqual(factLabels(result), ["Removed", "Kept", "Refused", "Warnings"]);
  assert.equal(fact(result, "Removed"), "2");
  assert.equal(fact(result, "Kept"), "3");
  assert.equal(fact(result, "Refused"), "1");
  assert.equal(fact(result, "Warnings"), "1");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/library", "/settings"],
  );
  assert.equal(result.decision, null);
});

test("import.cleanup_skipped explains why files inside the download root are kept", () => {
  const result = explainEvent(
    event({
      type: "import.cleanup_skipped",
      subjectKind: "grab",
      subjectId: "grab-7",
      payload: {
        grabId: "grab-7",
        clientId: "qbit-main",
        reason: "placed-path-in-download-root",
      },
    }),
  );

  assert.equal(result.subclass, "Import · cleanup skipped");
  assert.equal(result.title, "Download cleanup skipped");
  assertTailored(result);
  assert.match(result.explanation, /download root/);
  assert.equal(fact(result, "Client"), "qbit-main");
  assert.equal(fact(result, "Reason"), "placed-path-in-download-root");
  assert.equal(fact(result, "Grab"), "grab-7");
});

test("import.cleanup_refused surfaces the client kind and message", () => {
  const result = explainEvent(
    event({
      type: "import.cleanup_refused",
      subjectKind: "grab",
      subjectId: "grab-9",
      payload: {
        grabId: "grab-9",
        clientId: "transmission",
        itemId: "item-1",
        kind: "unsupported",
        message: "client cannot delete files",
      },
    }),
  );

  assert.equal(result.subclass, "Import · cleanup refused");
  assert.equal(result.title, "Download cleanup refused: unsupported");
  assertTailored(result);
  assert.match(result.explanation, /refused to delete/);
  assert.equal(fact(result, "Client"), "transmission");
  assert.equal(fact(result, "Item id"), "item-1");
  assert.equal(fact(result, "Kind"), "unsupported");
  assert.equal(fact(result, "Message"), "client cannot delete files");
  assert.equal(fact(result, "Grab"), "grab-9");
});

test("import.naming_fallback carries the warning message", () => {
  const result = explainEvent(
    event({
      type: "import.naming_fallback",
      subjectKind: "grab",
      subjectId: "grab-5",
      payload: {
        grabId: "grab-5",
        message: "naming template produced an empty name; using the source name",
      },
    }),
  );

  assert.equal(result.subclass, "Import · naming fallback");
  assert.equal(result.title, "Naming template fell back");
  assertTailored(result);
  assert.match(result.explanation, /default name/);
  assert.equal(
    fact(result, "Message"),
    "naming template produced an empty name; using the source name",
  );
  assert.equal(fact(result, "Grab"), "grab-5");
});

test("import.placed and import.refused keep their existing wording", () => {
  const placed = explainEvent(
    event({
      type: "import.placed",
      subjectKind: "import",
      subjectId: "imp-1",
      payload: { files: 2, refused: 0, targetRoot: "/music" },
    }),
  );
  assert.equal(placed.subclass, "Import · placed");
  assert.equal(placed.title, "Import placed: 2 files");
  assert.equal(
    placed.explanation,
    "Finished download files were placed into the library and recorded. The library entry is the record; this event is its receipt.",
  );
  assert.equal(fact(placed, "Target"), "/music");
  assert.equal(fact(placed, "Files placed"), "2");
  assert.equal(fact(placed, "Import"), "imp-1");

  const refused = explainEvent(
    event({
      type: "import.refused",
      subjectKind: "import",
      subjectId: "imp-2",
      payload: { reason: "target-exists", code: "existing-target" },
    }),
  );
  assert.equal(refused.subclass, "Import · refused");
  assert.equal(refused.title, "Import refused");
  assert.equal(
    refused.explanation,
    "The import did not complete, so nothing from this attempt became a library record. The reason and code below say why.",
  );
  assert.equal(fact(refused, "Reason"), "target-exists");
  assert.equal(fact(refused, "Code"), "existing-target");
});

test("an unmatched import event still falls back to the generic explanation", () => {
  const result = explainEvent(
    event({
      type: "import.something_else",
      payload: { detail: "unknown" },
    }),
  );

  assert.match(result.explanation, /tailored explanation yet/);
  assert.equal(result.subclass, "Import Something Else");
});

test("import.outside_match names the client, the download and the wanted item", () => {
  const result = explainEvent(
    event({
      type: "import.outside_match",
      payload: {
        clientId: "qbit-main",
        itemId: "940062700c2f08049e2c9db1594fac24221eaab1",
        itemName: "Ebenezer.2026.HC.1080p.WEB-DL.AAC5.1.H.264-DUDU.mkv",
        wantedId: "wanted-ebenezer",
        subjectId: "tmdb:1567605",
        mediaType: "movie",
        matchedBy: "name",
      },
    }),
  );

  assert.equal(result.classId, "imports");
  assertTailored(result);
  assert.match(result.title, /Downloaded outside Freebootarr/);
  assert.equal(fact(result, "Client"), "qbit-main");
  assert.equal(fact(result, "Download"), "Ebenezer.2026.HC.1080p.WEB-DL.AAC5.1.H.264-DUDU.mkv");
  assert.equal(fact(result, "Matched by"), "name");
  assert.ok(factLabels(result).includes("Wanted id"));
});
