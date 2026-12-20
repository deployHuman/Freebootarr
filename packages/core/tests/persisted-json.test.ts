/**
 * The persisted JSON columns: corrupt rows answer a clear error or an explicit
 * fallback, never a raw `SyntaxError` from `JSON.parse`.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-persisted-json-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type RowsModule = typeof import("../src/persist/imports/rows.js");
type PersistenceModule = typeof import("../src/decisions/persistence.js");
type EventsModule = typeof import("../src/events/index.js");
type SettingsModule = typeof import("../src/settings.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type ImportRow = import("../src/persist/imports/rows.js").ImportRow;
type DecisionRow = import("../src/persist/decisions.js").DecisionRow;

let importFromRow: RowsModule["importFromRow"];
let rowToDecision: PersistenceModule["rowToDecision"];
let listEvents: EventsModule["listEvents"];
let overrideMap: SettingsModule["overrideMap"];
let dbmod: DbModule;
let migrate: MigrationsModule["migrate"];

before(async () => {
  dbmod = await import("../src/db.js");
  migrate = (await import("../src/migrations.js")).migrate;
  ({ importFromRow } = await import("../src/persist/imports/rows.js"));
  ({ rowToDecision } = await import("../src/decisions/persistence.js"));
  ({ listEvents } = await import("../src/events/index.js"));
  ({ overrideMap } = await import("../src/settings.js"));
  migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function importRow(overrides: Partial<ImportRow> = {}): ImportRow {
  return {
    id: "import-1",
    grab_id: null,
    source: "manual",
    decision_id: null,
    state: "committed",
    target_root: "/library",
    planned_json: '{"steps":[],"refusals":[],"roots":{"downloadRoot":"/downloads","libraryRoot":"/library"}}',
    result_json: null,
    reason: null,
    reason_code: null,
    created_at: 1_000,
    updated_at: 2_000,
    ...overrides,
  };
}

function decisionRow(overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    id: 1,
    at: "2026-01-01T00:00:00.000Z",
    media_type: "movie",
    subject_kind: "movie",
    subject_id: "tt1",
    subject_name: "Subject",
    action: "search",
    outcome: "published",
    gate: null,
    reasons_json: null,
    quality_json: null,
    components_json: null,
    score: null,
    reason: null,
    run_id: null,
    release_indexer_id: null,
    release_guid: null,
    release_info_hash: null,
    release_size_bytes: null,
    release_identity: null,
    ...overrides,
  };
}

test("importFromRow reads valid plan and result objects", () => {
  const planned = {
    steps: [{ kind: "link", from: "/downloads/a", to: "/library/a", because: "hardlink" }],
    refusals: [],
    roots: { downloadRoot: "/downloads", libraryRoot: "/library" },
  };
  const result = { planned, placements: [] };
  const record = importFromRow(
    importRow({
      planned_json: JSON.stringify(planned),
      result_json: JSON.stringify(result),
    }),
  );
  assert.deepEqual(record.plan, planned);
  assert.deepEqual(record.result, result);
  assert.equal(importFromRow(importRow()).result, null);
});

test("importFromRow names the row and column when the persisted JSON is corrupt", () => {
  assert.throws(
    () => importFromRow(importRow({ id: "import-7", planned_json: "{broken" })),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "imports row import-7 has invalid planned_json",
  );
  assert.throws(
    () =>
      importFromRow(
        importRow({
          id: "import-8",
          result_json: "[]",
        }),
      ),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "imports row import-8 has invalid result_json",
  );
});

test("rowToDecision falls back to null for corrupt JSON columns", () => {
  const decision = rowToDecision(
    decisionRow({
      reasons_json: "{broken",
      quality_json: "{broken",
      components_json: "{broken",
    }),
  );
  assert.equal(decision.reasons, null);
  assert.equal(decision.quality, null);
  assert.equal(decision.components, null);
  assert.equal(
    rowToDecision(decisionRow({ components_json: "[]" })).components,
    null,
  );
});

test("rowToDecision normalises valid reasons, quality and components", () => {
  const reasons = [
    { code: "source_cap", severity: "reject", message: "too many", source: null },
  ];
  const quality = { raterId: "default", raterVersion: 1, rank: 2, label: "1080p" };
  const components = { format: 10, source: 5 };
  const decision = rowToDecision(
    decisionRow({
      outcome: "rejected",
      gate: "source_cap",
      reasons_json: JSON.stringify(reasons),
      quality_json: JSON.stringify(quality),
      components_json: JSON.stringify(components),
    }),
  );
  assert.deepEqual(decision.reasons, reasons);
  assert.deepEqual(decision.quality, quality);
  assert.deepEqual(decision.components, components);
});

test("overrideMap skips a corrupt setting row instead of failing every setting read", () => {
  dbmod.db().exec("PRAGMA ignore_check_constraints = ON");
  try {
    const insert = dbmod
      .db()
      .prepare(
        `INSERT INTO settings (key, value_json, note, updated_at_ms, updated_by)
         VALUES (?, ?, NULL, 1000, 'test')`,
      );
    insert.run("min_score", "{broken");
    insert.run("lookback_days", JSON.stringify(14));
  } finally {
    dbmod.db().exec("PRAGMA ignore_check_constraints = OFF");
  }

  const overrides = overrideMap();
  assert.equal(overrides.has("min_score"), false);
  assert.equal(overrides.get("lookback_days"), 14);
});

test("listEvents keeps one corrupt audit row from breaking the listing", () => {
  dbmod.db().exec("PRAGMA ignore_check_constraints = ON");
  try {
    dbmod
      .db()
      .prepare(
        "INSERT INTO events (at_ms, type, actor, payload_json) VALUES (epoch_ms(?), ?, ?, ?)",
      )
      .run("2026-01-01T00:00:00.000Z", "test.corrupt-payload", "test", "{broken");
  } finally {
    dbmod.db().exec("PRAGMA ignore_check_constraints = OFF");
  }

  const rows = listEvents({ type: "test.corrupt-payload", limit: 10 });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.payload, {});
  assert.equal(rows[0]?.type, "test.corrupt-payload");
});
