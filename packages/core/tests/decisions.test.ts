import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createPolicies, preferredGroupScorer } from "../src/engine/index.js";
import { CONFIG } from "../src/config/index.js";

import { at } from "./support-at.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-decisions-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type DecisionsModule = typeof import("../src/decisions.js");
type EventsModule = typeof import("../src/events/index.js");
type DbModule = typeof import("../src/db.js");
type DecisionInput = Parameters<DecisionsModule["recordDecision"]>[0];
type Decision = ReturnType<DecisionsModule["recordDecision"]>;
type Gate = (typeof import("../src/domain.js"))["GATES"][number];

let recordDecision: DecisionsModule["recordDecision"];
let recordDecisions: DecisionsModule["recordDecisions"];
let getDecision: DecisionsModule["getDecision"];
let queryDecisions: DecisionsModule["queryDecisions"];
let scoreComponents: DecisionsModule["scoreComponents"];
let validateComponents: DecisionsModule["validateComponents"];
let recencyComponent: DecisionsModule["recencyComponent"];
let listEvents: EventsModule["listEvents"];
let closeDb: DbModule["closeDb"];
let openDb: DbModule["db"];
let weights: Record<string, number>;
let releaseIdentity: DecisionsModule["releaseIdentity"];
let releaseLedgerVerdict: DecisionsModule["releaseLedgerVerdict"];
let normaliseRelease: DecisionsModule["normaliseRelease"];
let SqlGrabStore: typeof import("../src/persist/grabs.js").SqlGrabStore;
type GrabRecord = import("../src/downloads/types.js").GrabRecord;

/**
 * The coordinator applies this as the release-ledger migration. Until that
 * numbered file lands, the test runs the same statements so the round-trip can
 * be proven now; once it has landed this is a no-op. The statements are exactly
 * the SQL returned in the group report.
 */
function applyReleaseLedgerColumns(database: ReturnType<DbModule["db"]>): void {
  const columns = database.prepare("PRAGMA table_info(decisions)").all() as unknown as {
    name: string;
  }[];
  if (columns.some((column) => column.name === "release_identity")) return;
  database.exec(`
    ALTER TABLE decisions ADD COLUMN release_indexer_id TEXT;
    ALTER TABLE decisions ADD COLUMN release_guid TEXT;
    ALTER TABLE decisions ADD COLUMN release_info_hash TEXT;
    ALTER TABLE decisions ADD COLUMN release_size_bytes INTEGER
      CHECK (release_size_bytes IS NULL OR release_size_bytes >= 0);
    ALTER TABLE decisions ADD COLUMN release_identity TEXT;
    CREATE INDEX idx_decisions_release_identity
      ON decisions(release_identity) WHERE release_identity IS NOT NULL;
  `);
}

before(async () => {
  const migrations = await import("../src/migrations.js");
  migrations.migrate();
  const dbModule = await import("../src/db.js");
  applyReleaseLedgerColumns(dbModule.db());
  ({
    recordDecision,
    recordDecisions,
    getDecision,
    queryDecisions,
    scoreComponents,
    validateComponents,
    recencyComponent,
    releaseIdentity,
    releaseLedgerVerdict,
    normaliseRelease,
  } = await import("../src/decisions.js"));
  ({ listEvents } = await import("../src/events/index.js"));
  ({ closeDb, db: openDb } = dbModule);
  ({ DEFAULT_WEIGHTS: weights } = await import("../src/domain.js"));
  ({ SqlGrabStore } = await import("../src/persist/grabs.js"));
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function assertPresent<T>(value: T | null | undefined, message: string): T {
  assert.ok(value !== null && value !== undefined, message);
  return value;
}

function decisionCount(type: string): number {
  return listEvents({ type, limit: 1000 }).length;
}

interface Case {
  subjectId: string;
  components?: unknown;
  score?: number | null;
}

// The prior engine's fixture; it is the one whose off-round score exposed a
// broken component set.
const PRIOR_COMPONENTS = {
  chart: 0,
  relevance: 0.62,
  popularity: 0.11,
  recency: 0.86,
  radio: 0,
};

test("components round-trip for every media type, so Σ wᵢ·cᵢ reproduces the score", () => {
  const score = scoreComponents(PRIOR_COMPONENTS);
  assert.ok(Math.abs(score - 1.074) < 1e-12, `fixture score ${score} should be 1.074`);

  for (const mediaType of ["music", "movie", "tv"] as const) {
    const subjectId = `roundtrip-${mediaType}`;
    const recorded = recordDecision({
      at: "2026-12-04T05:16:00Z",
      mediaType,
      subjectKind: "album",
      subjectId,
      subjectName: "Fixture",
      action: "grab",
      outcome: "published",
      components: PRIOR_COMPONENTS,
      score,
    });

    const stored = assertPresent(getDecision(recorded.id), "decision must be readable");
    assert.equal(stored.mediaType, mediaType);
    assert.deepEqual(stored.components, PRIOR_COMPONENTS);
    assert.equal(stored.score, score);

    // Recompute from the *stored* components: this is the tuning capability.
    const storedComponents = assertPresent(
      stored.components,
      "components must be stored alongside the score",
    );
    let recomputed = 0;
    for (const [name, value] of Object.entries(storedComponents)) {
      const weight = weights[name];
      assert.ok(typeof weight === "number", `component "${name}" has no weight`);
      recomputed += weight * value;
    }
    const storedScore = assertPresent(stored.score, "score must be stored");
    assert.ok(
      Math.abs(recomputed - storedScore) < 1e-3,
      `recomputed ${recomputed} vs stored ${storedScore}`,
    );
  }
});

test("recency floors old releases at 0.5 and caps future ones at 1.0", () => {
  const today = "2026-12-04";
  assert.ok(
    Math.abs(recencyComponent("2026-12-01", today, 7) - (1 - 3 / 14)) < 1e-9,
    "normal calculation",
  );
  assert.ok(
    Math.abs(recencyComponent("2026-12-01", new Date("2026-12-04T00:00:00Z"), 7) - (1 - 3 / 14)) <
      1e-9,
    "a Date is accepted as today",
  );
  assert.equal(recencyComponent("2026-01-01", today, 7), 0.5, "old release must floor at 0.5");
  assert.equal(recencyComponent("2026-12-11", today, 7), 1.0, "future release must cap at 1.0");
  assert.throws(() => recencyComponent("not-a-date", today, 7), /releasedAt/);
  assert.throws(() => recencyComponent("2026-12-01", "not-a-date", 7), /today/);
  assert.throws(() => recencyComponent("2026-12-01", today, 0), /lookbackDays/);
  assert.throws(() => recencyComponent("2026-12-01", today, -7), /lookbackDays/);
});

test("a rejected decision is retained first-class and queryable by gate", () => {
  const rejected = recordDecision({
    at: "2026-12-04T06:00:00Z",
    mediaType: "music",
    subjectKind: "artist",
    subjectId: "reject-owned-1",
    subjectName: "Already Owned",
    action: "import",
    outcome: "rejected",
    gate: "already_owned",
    reason: "the library already has this release",
  });

  const stored = assertPresent(getDecision(rejected.id), "a rejection must be retained");
  assert.equal(stored.outcome, "rejected");
  assert.equal(stored.gate, "already_owned");
  assert.equal(stored.reason, "the library already has this release");

  assert.deepEqual(
    queryDecisions({ gate: "already_owned", subjectId: "reject-owned-1" }).map((row) => row.id),
    [rejected.id],
  );
  assert.deepEqual(
    queryDecisions({ outcome: "rejected", subjectId: "reject-owned-1" }).map((row) => row.id),
    [rejected.id],
  );
});

test("a gateless rejection is refused and nothing is written", () => {
  const subjectId = "reject-gateless-1";
  assert.throws(
    () =>
      recordDecision({
        mediaType: "music",
        subjectKind: "artist",
        subjectId,
        action: "ignore",
        outcome: "rejected",
      }),
    /gate/,
  );
  assert.deepEqual(queryDecisions({ subjectId }), []);
});

test("a non-rejected outcome carrying a gate is refused", () => {
  const subjectId = "publish-with-gate-1";
  assert.throws(
    () =>
      recordDecision({
        mediaType: "movie",
        subjectKind: "movie",
        subjectId,
        action: "grab",
        outcome: "published",
        gate: "already_owned",
      }),
    /gate/,
  );
  assert.deepEqual(queryDecisions({ subjectId }), []);
});

test("an unknown gate is refused before the insert", () => {
  const subjectId = "reject-unknown-gate-1";
  assert.throws(
    () =>
      recordDecision({
        mediaType: "tv",
        subjectKind: "series",
        subjectId,
        action: "search",
        outcome: "rejected",
        gate: "because_i_said_so" as Gate,
      }),
    /gate/,
  );
  assert.deepEqual(queryDecisions({ subjectId }), []);
});

test("invalid components are refused and nothing is persisted", () => {
  const base = {
    mediaType: "music" as const,
    subjectKind: "album",
    action: "search" as const,
    outcome: "published" as const,
  };
  const cases: Case[] = [
    { subjectId: "components-above-one", components: { chart: 1.5 }, score: 1.5 },
    { subjectId: "components-negative", components: { relevance: -0.2 }, score: -0.2 },
    { subjectId: "components-nan", components: { relevance: Number.NaN }, score: 0 },
    { subjectId: "components-infinite", components: { popularity: Number.POSITIVE_INFINITY }, score: 1 },
    { subjectId: "components-empty", components: {}, score: 0 },
    { subjectId: "components-array", components: [0.5], score: 0.5 },
    { subjectId: "score-without-components", components: null, score: 1 },
    { subjectId: "components-without-score", components: { chart: 0.5 }, score: null },
  ];

  for (const { subjectId, components, score } of cases) {
    assert.throws(
      () =>
        recordDecision({ ...base, subjectId, components, score } as unknown as DecisionInput),
      /components/,
      `${subjectId} should be refused`,
    );
    assert.deepEqual(queryDecisions({ subjectId }), [], `${subjectId} must not persist`);
  }
});

test("validateComponents reports the path of each invalid value", () => {
  assert.deepEqual(validateComponents({ chart: 0, relevance: 1 }), { ok: true });
  assert.deepEqual(validateComponents(null), {
    ok: false,
    errors: [{ path: "components", message: "must be a plain object" }],
  });
  assert.deepEqual(validateComponents({}), {
    ok: false,
    errors: [{ path: "components", message: "must not be empty" }],
  });

  const bad = validateComponents({ chart: 1.5, relevance: -0.1 });
  assert.equal(bad.ok, false);
  if (bad.ok) return;
  assert.deepEqual(
    bad.errors.map((error) => error.path),
    ["components.chart", "components.relevance"],
  );
});

test("scoreComponents refuses a component without a finite weight", () => {
  assert.ok(Math.abs(scoreComponents(PRIOR_COMPONENTS) - 1.074) < 1e-12);
  assert.equal(scoreComponents({ chart: 1 }, { chart: 2.5 }), 2.5);
  assert.throws(() => scoreComponents({ ...PRIOR_COMPONENTS, tempo: 0.5 }), /tempo/);
  assert.throws(() => scoreComponents({ chart: 1 }, { chart: Number.NaN }), /chart/);
});

test("recordDecisions is atomic: one invalid item writes no rows and no events", () => {
  const eventsBefore = decisionCount("decision.recorded");
  assert.throws(
    () =>
      recordDecisions([
        {
          mediaType: "music",
          subjectKind: "album",
          subjectId: "batch-atomic-good-1",
          action: "grab",
          outcome: "published",
          components: { chart: 0.5 },
          score: 0.75,
        },
        {
          mediaType: "music",
          subjectKind: "album",
          subjectId: "batch-atomic-bad-1",
          action: "grab",
          outcome: "published",
          components: { chart: 2 },
          score: 3,
        },
      ]),
    /components/,
  );

  assert.deepEqual(queryDecisions({ subjectId: "batch-atomic-good-1" }), []);
  assert.deepEqual(queryDecisions({ subjectId: "batch-atomic-bad-1" }), []);
  assert.equal(decisionCount("decision.recorded"), eventsBefore, "no event may escape the rollback");
});

test("recordDecision appends exactly one decision.recorded event with the row identity", () => {
  const decision = recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "event-single-1",
    subjectName: "Dune",
    action: "request",
    outcome: "published",
    runId: "run-event-single",
    components: { chart: 0, relevance: 0.5, popularity: 0.2, recency: 0.9, radio: 0 },
    score: scoreComponents({ chart: 0, relevance: 0.5, popularity: 0.2, recency: 0.9, radio: 0 }),
    reason: "Scored on release recency.",
  });

  const events = listEvents({ type: "decision.recorded", subjectId: "event-single-1" });
  assert.equal(events.length, 1);
  const event = at(events, 0);
  assert.equal(event.mediaType, "movie");
  assert.equal(event.subjectKind, "movie");
  assert.equal(event.subjectId, "event-single-1");
  assert.equal(event.runId, "run-event-single");
  assert.equal(event.payload.decisionId, decision.id);
  assert.equal(event.payload.subjectName, "Dune");
  assert.equal(event.payload.outcome, "published");
  assert.equal(event.payload.score, decision.score);
  assert.equal(event.payload.reason, "Scored on release recency.");
  assert.deepEqual(event.payload.components, decision.components);
});

test("recordDecisions appends one decision.recorded event per row", () => {
  const runId = "run-event-batch";
  const before = listEvents({ type: "decision.recorded", runId, limit: 1000 }).length;

  const rows = recordDecisions([
    {
      mediaType: "music",
      subjectKind: "album",
      subjectId: "event-batch-1",
      action: "search",
      outcome: "below_floor",
      runId,
      components: { chart: 0.1 },
      score: 0.15,
    },
    {
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "event-batch-2",
      action: "search",
      outcome: "rejected",
      gate: "no_tags",
      runId,
    },
  ]);
  assert.equal(rows.length, 2);

  const events = listEvents({ type: "decision.recorded", runId, limit: 1000 });
  assert.equal(events.length, before + 2);
  const eventIds = new Set(events.map((event) => event.payload.decisionId));
  for (const row of rows) assert.ok(eventIds.has(row.id), `missing event for decision ${row.id}`);
});

test("queryDecisions filters, offsets and returns newest-first", () => {
  const runId = "run-query-filters";
  const fixture: DecisionInput[] = [
    {
      at: "2026-11-01T00:00:00Z",
      mediaType: "music",
      subjectKind: "album",
      subjectId: "query-music-1",
      action: "search",
      outcome: "published",
      runId,
      components: { chart: 0.2 },
      score: 0.3,
    },
    {
      at: "2026-11-02T00:00:00Z",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "query-movie-1",
      action: "request",
      outcome: "published",
      runId,
      components: { chart: 0.4 },
      score: 0.6,
    },
    {
      at: "2026-11-03T00:00:00Z",
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "query-tv-1",
      action: "search",
      outcome: "below_floor",
      runId,
      components: { chart: 0.1 },
      score: 0.15,
    },
    {
      at: "2026-11-04T00:00:00Z",
      mediaType: "music",
      subjectKind: "artist",
      subjectId: "query-music-2",
      action: "ignore",
      outcome: "rejected",
      gate: "identity",
      runId,
    },
  ];
  const recorded = recordDecisions(fixture);

  const all = queryDecisions({ runId });
  assert.deepEqual(
    all.map((row) => row.id),
    recorded.map((row) => row.id).reverse(),
    "newest first (id DESC)",
  );

  const subjects = (filter: Parameters<typeof queryDecisions>[0]): string[] =>
    queryDecisions(filter).map((row) => row.subjectId);

  assert.deepEqual(subjects({ runId, mediaType: "music" }), ["query-music-2", "query-music-1"]);
  assert.deepEqual(
    subjects({ runId, subjectKind: "series", subjectId: "query-tv-1" }),
    ["query-tv-1"],
  );
  assert.deepEqual(subjects({ runId, action: "ignore" }), ["query-music-2"]);
  assert.deepEqual(subjects({ runId, outcome: "below_floor" }), ["query-tv-1"]);
  assert.deepEqual(subjects({ runId, gate: "identity" }), ["query-music-2"]);
  assert.deepEqual(subjects({ runId, since: "2026-11-03T00:00:00Z" }), [
    "query-music-2",
    "query-tv-1",
  ]);
  assert.deepEqual(subjects({ runId, until: "2026-11-02T00:00:00Z" }), [
    "query-movie-1",
    "query-music-1",
  ]);
  assert.deepEqual(
    subjects({
      runId,
      since: "2026-11-02T00:00:00Z",
      until: "2026-11-03T00:00:00Z",
    }),
    ["query-tv-1", "query-movie-1"],
  );
  assert.deepEqual(subjects({ runId, limit: 2, offset: 1 }), ["query-tv-1", "query-movie-1"]);
});

test("queryDecisions takes its page bounds from config.list, not from a literal here", () => {
  const runId = "run-list-bounds";
  // One more row than the ceiling, so both bounds are observable.
  const total = CONFIG.list.maxLimit.default + 1;
  recordDecisions(
    Array.from({ length: total }, (_, index): DecisionInput => ({
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: `list-bound-${index}`,
      action: "search",
      outcome: "published",
      runId,
      components: { chart: 0.5 },
      score: 0.5,
    })),
  );

  assert.equal(
    queryDecisions({ runId }).length,
    CONFIG.list.defaultLimit.default,
    "an omitted limit is config.list.defaultLimit",
  );
  assert.equal(
    queryDecisions({ runId, limit: 1_000_000 }).length,
    CONFIG.list.maxLimit.default,
    "a limit far above the max clamps to config.list.maxLimit",
  );
});

test("music, movie and tv all round-trip through the one decisions table", () => {
  const runId = "run-media-types";
  const rows: Decision[] = recordDecisions([
    {
      mediaType: "music",
      subjectKind: "album",
      subjectId: "media-music-1",
      action: "grab",
      outcome: "published",
      runId,
      components: { relevance: 0.4 },
      score: 0.4,
    },
    {
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "media-movie-1",
      action: "grab",
      outcome: "published",
      runId,
      components: { relevance: 0.5 },
      score: 0.5,
    },
    {
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "media-tv-1",
      action: "grab",
      outcome: "published",
      runId,
      components: { relevance: 0.6 },
      score: 0.6,
    },
  ]);

  const stored = queryDecisions({ runId });
  assert.equal(stored.length, 3);
  assert.deepEqual(
    [...new Set(stored.map((row) => row.mediaType))].sort(),
    ["movie", "music", "tv"],
  );

  for (const row of rows) {
    const roundTripped = assertPresent(getDecision(row.id), `decision ${row.id} must be readable`);
    assert.equal(roundTripped.mediaType, row.mediaType);
    assert.equal(roundTripped.subjectKind, row.subjectKind);
    assert.equal(roundTripped.subjectId, row.subjectId);
  }

  assert.equal(getDecision(999_999), null, "a missing id is null, not an error");
});

test("validator reasons are stored whole, and the primary gate is derived from them", () => {
  const subjectId = "reason-multi-1";
  const decision = recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId,
    action: "grab",
    outcome: "rejected",
    reasons: [
      { code: "size_above_max", severity: "reject", message: "too large for the runtime" },
      { code: "language_not_allowed", severity: "reject", message: "language is not wanted" },
    ],
  });

  assert.equal(decision.gate, "size_above_max");
  assert.deepEqual(
    decision.reasons?.map((reason) => reason.code),
    ["size_above_max", "language_not_allowed"],
  );
  assert.deepEqual(
    queryDecisions({ reasonCode: "language_not_allowed", subjectId }).map((row) => row.id),
    [decision.id],
  );

  const stored = assertPresent(getDecision(decision.id), "decision must be readable");
  assert.equal(stored.reasons?.length, 2);
  assert.equal(stored.reasons?.[1]?.message, "language is not wanted");
});

test("a gate that disagrees with the primary reason is refused", () => {
  assert.throws(
    () =>
      recordDecision({
        mediaType: "music",
        subjectKind: "release",
        subjectId: "reason-mismatch-1",
        action: "grab",
        outcome: "rejected",
        gate: "quality_unknown",
        reasons: [
          { code: "size_above_max", severity: "reject", message: "too large" },
        ],
      }),
    /does not match the primary reason/,
  );
});

test("a deferred outcome keeps deferrable reasons and refuses a reject reason", () => {
  const decision = recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "deferred-1",
    action: "grab",
    outcome: "deferred",
    reasons: [
      { code: "delay_not_elapsed", severity: "defer", message: "delay profile has not elapsed" },
    ],
  });

  assert.equal(decision.outcome, "deferred");
  assert.equal(decision.gate, "delay_not_elapsed");

  assert.throws(
    () =>
      recordDecision({
        mediaType: "tv",
        subjectKind: "episode",
        subjectId: "deferred-2",
        action: "grab",
        outcome: "deferred",
        reasons: [{ code: "identity", severity: "reject", message: "no episode" }],
      }),
    /deferred outcome must not contain a reject reason/,
  );
});

test("an approved outcome carries neither a gate nor reasons", () => {
  const decision = recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "approved-1",
    action: "grab",
    outcome: "approved",
  });

  assert.equal(decision.gate, null);
  assert.equal(decision.reasons, null);

  assert.throws(
    () =>
      recordDecision({
        mediaType: "movie",
        subjectKind: "movie",
        subjectId: "approved-2",
        action: "grab",
        outcome: "approved",
        reasons: [{ code: "delay_not_elapsed", severity: "defer", message: "wait" }],
      }),
    /must not carry reasons/,
  );
});

test("a rejected outcome whose reasons are all deferrable is refused", () => {
  assert.throws(
    () =>
      recordDecision({
        mediaType: "movie",
        subjectKind: "movie",
        subjectId: "rejected-defer-only-1",
        action: "grab",
        outcome: "rejected",
        reasons: [{ code: "delay_not_elapsed", severity: "defer", message: "wait" }],
      }),
    /at least one reject reason/,
  );
});

test("a rater's placement is stored with its provenance", () => {
  const decision = recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "quality-1",
    action: "grab",
    outcome: "approved",
    quality: { raterId: "tv.quality", raterVersion: 1, rank: 7, label: "WEB 1080p" },
  });

  const stored = assertPresent(getDecision(decision.id), "decision must be readable");
  assert.deepEqual(stored.quality, {
    raterId: "tv.quality",
    raterVersion: 1,
    rank: 7,
    label: "WEB 1080p",
  });

  assert.throws(
    () =>
      recordDecision({
        mediaType: "tv",
        subjectKind: "episode",
        subjectId: "quality-2",
        action: "grab",
        outcome: "approved",
        quality: { raterId: "tv.quality", raterVersion: 1, rank: -2, label: "bad" },
      }),
    /quality\.rank/,
  );
});

test("an engine rating and validation record end to end", () => {
  const { tv } = createPolicies();
  tv.registerScorer(preferredGroupScorer({ id: "tv.group", values: ["NTb"] }));

  const candidate = {
    title: "Show",
    source: "web" as const,
    resolution: "1080p" as const,
    season: 1,
    episodes: [1, 2],
    releaseGroup: "NTb",
  };

  const rating = tv.rate(candidate);
  const validation = tv.validate(candidate);

  const decision = recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "e2e-1",
    action: "grab",
    outcome: validation.outcome,
    gate: validation.gate,
    reasons: validation.reasons,
    quality: {
      raterId: rating.raterId,
      raterVersion: rating.raterVersion,
      rank: rating.rank,
      label: rating.label,
    },
    components: { ...rating.components },
    score: scoreComponents({ ...rating.components }, { preferred_group: 1 }),
  });

  assert.equal(decision.outcome, "approved");
  assert.equal(decision.gate, null);
  assert.equal(decision.quality?.label, "WEB 1080p");
  assert.equal(decision.components?.preferred_group, 1);
  assert.equal(decision.score, 1);
});


/** A grab record the manager would save; the ledger only reads its state. */
function grab(id: string, decisionId: number, state: GrabRecord["state"]): GrabRecord {
  return {
    id,
    releaseId: `release-${id}`,
    intentId: "",
    clientId: "qbittorrent",
    clientItemId: null,
    state,
    attempts: 1,
    lastSeenAt: 1_766_000_000_000,
    createdAt: 1_765_999_000_000,
    endReason: state === "failed" ? "send-failed" : null,
    decisionId,
  };
}

function approvedFor(
  subjectId: string,
  release: import("../src/decisions.js").ReleaseIdentityInput,
): Decision {
  return recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId,
    subjectName: "Known release",
    action: "grab",
    outcome: "approved",
    release,
  });
}

test("releaseIdentity is the hash first, stable across case and indexer, and never the title", () => {
  const hash = "0123456789abcdef0123456789abcdef01234567";

  // The same swarm under two indexers, one uppercased and with different guids.
  assert.equal(
    releaseIdentity({ indexerId: "alpha", guid: "guid-1", infoHash: hash.toUpperCase() }),
    hash,
  );
  assert.equal(
    releaseIdentity({ indexerId: "beta", guid: "another-guid", infoHash: hash }),
    hash,
  );

  // Without a hash the key is the indexer plus the site's guid, so the same
  // guid from two indexers stays two releases.
  assert.equal(releaseIdentity({ indexerId: "alpha", guid: "guid-1" }), "alpha:guid-1");
  assert.equal(releaseIdentity({ indexerId: "beta", guid: "guid-1" }), "beta:guid-1");
  assert.notEqual(
    releaseIdentity({ indexerId: "alpha", guid: "guid-1" }),
    releaseIdentity({ indexerId: "alpha", guid: "guid-2" }),
  );

  // A hash of the wrong length is rejected by the shared normaliser, not
  // accepted as a key; with a guid the key falls back to the guid tier.
  assert.equal(
    releaseIdentity({ indexerId: "alpha", guid: "guid-1", infoHash: "not-a-hash" }),
    "alpha:guid-1",
  );

  // Neither a hash nor a guid: unknown, never a wildcard.
  const unknown = normaliseRelease({ indexerId: "alpha" });
  assert.equal(unknown.identity, null);
  assert.equal(unknown.identityTier, "none");
});

test("a decision stores the release it judged, and the identity is queryable", () => {
  const hash = "ab".repeat(20);
  const recorded = recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "roundtrip-release",
    action: "grab",
    outcome: "approved",
    release: { indexerId: "alpha", guid: "guid-roundtrip", infoHash: hash.toUpperCase(), sizeBytes: 4_096 },
  });

  const stored = assertPresent(getDecision(recorded.id), "decision must be readable");
  assert.deepEqual(stored.release, {
    indexerId: "alpha",
    guid: "guid-roundtrip",
    infoHash: hash,
    sizeBytes: 4_096,
    identityTier: "info-hash",
    identity: hash,
  });

  const byIdentity = queryDecisions({ releaseIdentity: hash });
  assert.deepEqual(byIdentity.map((row) => row.id), [recorded.id]);

  // A decision without a release reads back without one.
  const bare = recordDecision({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "no-release",
    action: "search",
    outcome: "published",
  });
  assert.equal(assertPresent(getDecision(bare.id), "bare decision").release, null);
});

test("a malformed release is refused before the insert", () => {
  const before = queryDecisions({ subjectId: "bad-release" }).length;
  assert.throws(
    () =>
      recordDecision({
        mediaType: "music",
        subjectKind: "release",
        subjectId: "bad-release",
        action: "grab",
        outcome: "approved",
        release: { indexerId: "alpha", sizeBytes: -1 },
      }),
    /sizeBytes/,
  );
  assert.throws(
    () =>
      recordDecision({
        mediaType: "music",
        subjectKind: "release",
        subjectId: "bad-release",
        action: "grab",
        outcome: "approved",
        // A missing indexer cannot key the guid tier.
        release: { indexerId: "", guid: "g" },
      }),
    /indexerId/,
  );
  assert.equal(queryDecisions({ subjectId: "bad-release" }).length, before);
});

test("the ledger allows a new release, refuses an approved one, retries a failure under the bound and then exhausts it", async () => {
  const hash = "ef".repeat(20);
  const release = { indexerId: "alpha", guid: "guid-ef", infoHash: hash };
  const store = new SqlGrabStore();

  assert.equal(releaseLedgerVerdict(release, { attemptBound: 2 }).status, "allowed");

  const decision = approvedFor("ledger-retry", release);

  // Approved but not yet sent: a second pass still must not act again.
  const approvedOnly = releaseLedgerVerdict(release, { attemptBound: 2 });
  assert.equal(approvedOnly.status, "already_grabbed");
  assert.equal(approvedOnly.decisionId, decision.id);

  await store.saveGrab(grab("grab-ef-1", decision.id, "downloading"));
  assert.equal(releaseLedgerVerdict(release, { attemptBound: 2 }).status, "already_grabbed");

  // One failed send: below a bound of two, so the release may be tried again.
  await store.saveGrab(grab("grab-ef-2", decision.id, "failed"));
  const retry = releaseLedgerVerdict(release, { attemptBound: 2 });
  assert.equal(retry.status, "allowed");
  assert.equal(retry.attempts, 1);

  // The retried send failed too: the bound is reached and the refusal names it.
  await store.saveGrab(grab("grab-ef-3", decision.id, "failed"));
  const refused = releaseLedgerVerdict(release, { attemptBound: 2 });
  assert.equal(refused.status, "attempts_exhausted");
  assert.equal(refused.reasonCode, "attempts_exhausted");
  assert.equal(refused.attempts, 2);
  assert.equal(refused.attemptBound, 2);
});

test("an imported release is never grabbed again, even after a failure", async () => {
  const hash = "12".repeat(20);
  const release = { indexerId: "alpha", guid: "guid-imported", infoHash: hash };
  const store = new SqlGrabStore();

  const decision = approvedFor("ledger-imported", release);
  await store.saveGrab(grab("grab-imported-1", decision.id, "failed"));
  assert.equal(releaseLedgerVerdict(release, { attemptBound: 5 }).status, "allowed");

  // The import poll commits the placement for that grab; from then on the
  // failure is history, not a reason to take the release again.
  openDb()
    .prepare(
      `INSERT INTO imports
         (id, grab_id, state, target_root, planned_json, result_json, created_at_ms, updated_at_ms)
       VALUES (?, ?, 'placed', '/library', '{}', '{}', ?, ?)`,
    )
    .run("import-committed-1", "grab-imported-1", 1, 1);
  openDb().exec(`
    INSERT INTO import_files (import_id, source_path, target_path, size_bytes, placed_as, state)
    VALUES ('import-committed-1', '/in/a', '/library/a', 1, 'copy', 'placed');
    UPDATE imports SET state = 'committed' WHERE id = 'import-committed-1';
  `);

  const verdict = releaseLedgerVerdict(release, { attemptBound: 5 });
  assert.equal(verdict.status, "already_imported");
  assert.equal(verdict.reasonCode, "already_imported");
  assert.equal(verdict.decisionId, decision.id);
});

test("a library row is import evidence too, and an old row with no identity is never a match", () => {
  // A decision recorded before the ledger existed carries no identity.
  const legacy = recordDecision({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "legacy-decision",
    action: "grab",
    outcome: "approved",
  });
  assert.equal(assertPresent(getDecision(legacy.id), "legacy decision").release, null);

  const hash = "34".repeat(20);
  const release = { indexerId: "alpha", guid: "guid-library", infoHash: hash };
  assert.equal(
    releaseLedgerVerdict(release, { attemptBound: 2 }).status,
    "allowed",
    "an identity-less row must never block a new release",
  );

  const decision = approvedFor("ledger-library", release);
  openDb()
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how)
       VALUES (epoch_ms(?), epoch_ms(?), ?, 'music', 'release', ?, 'Known release', '/library/a.flac', 1024, 'copy')`,
    )
    .run("2026-12-04T12:00:00Z", "2026-12-04T12:00:00Z", decision.id, "ledger-library");

  assert.equal(releaseLedgerVerdict(release, { attemptBound: 2 }).status, "already_imported");

  // A release with no usable identity is allowed even when a decision with a
  // different identity is approved: unknown is not a wildcard.
  const unknown = releaseLedgerVerdict({ indexerId: "alpha" }, { attemptBound: 2 });
  assert.equal(unknown.status, "allowed");
});
