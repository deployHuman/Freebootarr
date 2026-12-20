/**
 * Invariants of the decision record itself.
 *
 * The record is the product: a rejected or deferred row always says why with a
 * gate, an approved row never carries one, a batch is all-or-nothing, every
 * row has exactly one event whose payload agrees with the row, and the events
 * table refuses UPDATE and DELETE at the SQLite level.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { at } from "./support-at.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), ".e2e-record-integrity-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
type DecisionInput = import("../src/index.js").DecisionInput;

let core: Core;

before(async () => {
  const { migrate } = await import("../src/migrations.js");
  migrate();
  core = await import("../src/index.js");
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function decision(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    mediaType: "music",
    subjectKind: "release",
    subjectId: "subject-default",
    subjectName: "Subject",
    action: "search",
    outcome: "approved",
    ...overrides,
  };
}

function eventsFor(runId: string) {
  return core.listEvents({ type: "decision.recorded", runId, limit: 1000 });
}

test("rejected and deferred rows carry a gate; approved rows never do", () => {
  const runId = "run-gate-invariants";
  const recorded = core.recordDecisions([
    decision({ runId, subjectId: "subject-approved", outcome: "approved" }),
    decision({
      runId,
      subjectId: "subject-rejected",
      outcome: "rejected",
      gate: "already_owned",
    }),
    decision({
      runId,
      subjectId: "subject-deferred",
      outcome: "deferred",
      gate: "source_cap",
    }),
  ]);
  assert.equal(recorded.length, 3);

  const rows = core.queryDecisions({ runId });
  assert.equal(rows.length, 3);
  for (const row of rows) {
    if (row.outcome === "rejected" || row.outcome === "deferred") {
      assert.notEqual(row.gate, null, `${row.outcome} ${row.subjectId} must carry a gate`);
    }
    if (row.outcome === "approved") {
      assert.equal(row.gate, null, "approved must not carry a gate");
    }
  }

  // The same rules are enforced at write time, before a row is stored.
  assert.throws(
    () => core.recordDecision(decision({ outcome: "rejected" })),
    /requires a gate/,
  );
  assert.throws(
    () => core.recordDecision(decision({ outcome: "deferred" })),
    /requires a gate/,
  );
  assert.throws(
    () => core.recordDecision(decision({ outcome: "approved", gate: "already_owned" })),
    /must not carry a gate/,
  );
  assert.throws(
    () =>
      core.recordDecision(
        decision({
          outcome: "deferred",
          gate: "source_cap",
          reasons: [{ code: "source_cap", severity: "reject", message: "not really deferred" }],
        }),
      ),
    /must not contain a reject reason/,
  );
});

test("one invalid item leaves no rows and no decision events from the batch", () => {
  const runId = "run-atomic-integrity";
  const rowsBefore = core.queryDecisions({ runId }).length;
  const eventsBefore = eventsFor(runId).length;

  assert.throws(
    () =>
      core.recordDecisions([
        decision({ runId, subjectId: "subject-valid", outcome: "approved" }),
        decision({ runId, subjectId: "subject-invalid", outcome: "rejected" }),
      ]),
    /requires a gate/,
  );

  assert.equal(core.queryDecisions({ runId }).length, rowsBefore);
  assert.equal(rowsBefore, 0);
  assert.equal(eventsFor(runId).length, eventsBefore);
  assert.equal(eventsBefore, 0);
});

test("every decision event's payload matches its stored row", () => {
  const runId = "run-event-agreement";
  core.recordDecisions([
    decision({
      runId,
      subjectId: "subject-one",
      subjectName: "One",
      outcome: "approved",
      score: 0.9,
      components: { chart: 0.5, relevance: 0.4 },
      quality: { raterId: "e2e.rater", raterVersion: 1, rank: 4, label: "excellent" },
    }),
    decision({
      runId,
      subjectId: "subject-two",
      subjectName: "Two",
      outcome: "rejected",
      gate: "date_precision",
      quality: { raterId: "e2e.rater", raterVersion: 1, rank: 2, label: "weak" },
    }),
    decision({
      runId,
      subjectId: "subject-three",
      subjectName: "Three",
      outcome: "deferred",
      gate: "source_cap",
      quality: { raterId: "e2e.rater", raterVersion: 1, rank: -1, label: "unplaced" },
    }),
  ]);

  const rows = core.queryDecisions({ runId });
  assert.equal(rows.length, 3);
  const events = eventsFor(runId);
  assert.equal(events.length, 3, "one decision.recorded event per row");

  for (const row of rows) {
    const matching = events.filter((event) => event.payload.decisionId === row.id);
    assert.equal(matching.length, 1, `row ${row.id} should have exactly one event`);
    const payload = at(matching, 0).payload;
    assert.equal(payload.outcome, row.outcome);
    assert.equal(payload.gate, row.gate);
    const quality = payload.quality as { rank?: number } | null;
    assert.equal(quality?.rank, row.quality?.rank);
    assert.equal(payload.subjectName, row.subjectName);
    assert.equal(payload.action, row.action);
    assert.equal(payload.score, row.score);
  }
});

test("the events table refuses UPDATE and DELETE through SQLite triggers", () => {
  const event = core.appendEvent({ type: "e2e.append-only", actor: "test:integrity" });
  const handle = core.db();

  assert.throws(
    () => handle.prepare("UPDATE events SET actor = ? WHERE id = ?").run("tampered", event.id),
    /append-only/,
  );
  assert.throws(
    () => handle.prepare("DELETE FROM events WHERE id = ?").run(event.id),
    /append-only/,
  );

  const surviving = core.listEvents({ type: "e2e.append-only" });
  assert.equal(surviving.length, 1);
  assert.equal(surviving[0]?.actor, "test:integrity");
  assert.equal(surviving[0]?.id, event.id);
});
