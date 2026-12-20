/**
 * Discovery → record → wanted, in one process.
 *
 * The unit suites prove each module; this file proves they compose: a run over
 * a deterministic source writes one decision batch, the stored components
 * re-score to the stored score, and promotion is idempotent by domain+subject.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), ".e2e-vertical-slice-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
type MusicCandidate = import("../src/index.js").MusicReleaseCandidate;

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

const NOW = "2026-12-04T12:00:00.000Z";
const FLOOR = 0.5;

function release(overrides: Partial<MusicCandidate> = {}): MusicCandidate {
  return {
    releaseId: "rel-default",
    artist: "Test Artist",
    title: "Test Release",
    released: "2026-12-04",
    chart: 0,
    relevance: 0.8,
    popularity: 0.2,
    radio: 0,
    ...overrides,
  };
}

function musicRegistry(releases: readonly MusicCandidate[]): InstanceType<Core["WantedRegistry"]> {
  const registry = new core.WantedRegistry();
  registry.register(
    core.createMusicDomain({
      sources: [core.memorySource(releases, { id: "memory", label: "Deterministic fixture" })],
      ownership: core.musicOwnership((releaseId) => releaseId === "rel-owned"),
    }),
  );
  return registry;
}

const CANDIDATES: readonly MusicCandidate[] = [
  release({
    releaseId: "rel-owned",
    artist: "Owned Artist",
    title: "Owned Release",
    released: "2026-12-04",
    relevance: 0.95,
    popularity: 0.4,
  }),
  release({
    releaseId: "rel-quiet",
    artist: "Quiet Artist",
    title: "Quiet Release",
    released: "2026-12-04T12:00:00Z",
    relevance: 0.05,
    popularity: 0,
  }),
  release({
    releaseId: "rel-good",
    artist: "Good Artist",
    title: "Good Release",
    released: "2026-12-02T12:00:00Z",
    relevance: 0.9,
    popularity: 0.5,
  }),
  release({
    releaseId: "rel-future",
    artist: "Future Artist",
    title: "Future Release",
    released: "2026-12-11T12:00:00Z",
    relevance: 0.9,
    popularity: 0.5,
  }),
];

test("one run writes one ordered decision batch and promotes its survivors once", async () => {
  const runId = "run-vertical-slice";
  const wantedStore = new core.WantedStore({
    directory: path.join(stateDir, "wanted-vertical"),
    clock: () => NOW,
  });

  const report = await core.runDiscovery(musicRegistry(CANDIDATES), "music.release", {
    runId,
    now: NOW,
    floor: FLOOR,
    promote: true,
    store: wantedStore,
    actor: "ui:e2e",
  });

  // One decision per candidate, in one ordered batch: consecutive ids mean the
  // rows were inserted together, and the order still follows the source order.
  const rows = core
    .queryDecisions({ runId })
    .slice()
    .sort((left, right) => left.id - right.id);
  assert.equal(rows.length, CANDIDATES.length);
  assert.deepEqual(
    rows.map((row) => row.subjectId),
    ["rel-owned", "rel-quiet", "rel-good", "rel-future"],
  );
  const ids = rows.map((row) => row.id);
  assert.equal(
    Math.max(...ids) - Math.min(...ids) + 1,
    ids.length,
    "one decision per candidate in a single batch",
  );
  assert.ok(
    rows.every((row) => row.at === NOW),
    "every row carries the run's single clock reading",
  );

  const bySubject = new Map(rows.map((row) => [row.subjectId, row]));

  const owned = bySubject.get("rel-owned");
  assert.equal(owned?.outcome, "rejected");
  assert.equal(owned?.gate, "already_owned");

  const quiet = bySubject.get("rel-quiet");
  assert.equal(quiet?.outcome, "below_floor");
  assert.equal(quiet?.gate, null, "below_floor carries no gate");
  assert.match(quiet?.reason ?? "", /score 0\.45/);
  assert.match(quiet?.reason ?? "", /floor 0\.5/);

  const good = bySubject.get("rel-good");
  assert.equal(good?.outcome, "published");
  assert.equal(good?.gate, null);

  const future = bySubject.get("rel-future");
  assert.equal(future?.outcome, "published");
  assert.equal(future?.gate, null);
  assert.equal(future?.components?.recency, 1, "a future date is capped at exactly 1.0");

  // Every stored component is a pre-weight value in 0..1, and the stored score
  // is exactly reproducible from the stored components and the run's weights.
  for (const row of rows) {
    if (row.components === null) {
      assert.equal(row.score, null);
      continue;
    }
    for (const [name, value] of Object.entries(row.components)) {
      assert.ok(value >= 0 && value <= 1, `${row.subjectId}.${name} must stay in 0..1`);
    }
    assert.ok(row.score !== null);
    const rescored = core.scoreComponents(row.components, report.weights);
    assert.ok(
      Math.abs(rescored - row.score) < 1e-9,
      `${row.subjectId}: ${rescored} should equal the stored ${row.score}`,
    );
  }
  assert.equal(report.considered, 4);
  assert.equal(report.published, 2);
  assert.equal(report.belowFloor, 1);
  assert.equal(report.rejected, 1);
  assert.equal(report.promoted, 2);

  // Promotion created wanted items for the survivors, keyed by domain+subject.
  const items = wantedStore.list({ domainId: "music.release" });
  assert.deepEqual(
    items.map((item) => item.subjectId).sort(),
    ["rel-future", "rel-good"],
  );
  for (const item of items) {
    assert.equal(item.id, core.wantedId(item.domainId, item.subjectId));
    assert.equal(item.state, "wanted");
    assert.equal(item.runId, runId);
    assert.equal(item.mediaType, "music");
    assert.equal(item.subjectKind, "release");
  }

  // A second run over the same source records fresh decisions but duplicates
  // no wanted item: promotion is idempotent by domainId + subjectId, even when
  // the store is re-read from its file as a new process would.
  const reloaded = new core.WantedStore({
    directory: path.join(stateDir, "wanted-vertical"),
    clock: () => NOW,
  });
  const second = await core.runDiscovery(musicRegistry(CANDIDATES), "music.release", {
    runId: "run-vertical-slice-again",
    now: NOW,
    floor: FLOOR,
    promote: true,
    store: reloaded,
    actor: "ui:e2e",
  });
  assert.equal(second.promoted, 0);
  assert.equal(core.queryDecisions({ runId: "run-vertical-slice-again" }).length, 4);
  assert.deepEqual(
    reloaded
      .list({ domainId: "music.release" })
      .map((item) => item.id)
      .sort(),
    items.map((item) => item.id).sort(),
    "a repeat run cannot duplicate a wanted item",
  );
});
