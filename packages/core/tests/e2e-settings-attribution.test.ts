/**
 * Sparse settings and their audit trail, end to end.
 *
 * A write stores only the key that differs from the code default, the resolved
 * value moves, and the actor attributed in the event is the caller's — never a
 * request body. Reset deletes the row rather than copying the default in. An
 * invalid batch writes nothing at all.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), ".e2e-settings-attribution-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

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

function overrides(): [string, unknown][] {
  return [...core.overrideMap().entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function settingsEvents() {
  return core.listEvents({ type: "settings.changed", limit: 1000 });
}

test("a sparse write stores one key, moves the effective value and names the actor", () => {
  const actor = "cli:e2e";
  const result = core.writeSettings([{ key: "min_score", value: 0.42, note: "e2e" }], actor);
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.changed, ["min_score"]);

  assert.deepEqual(overrides(), [["min_score", 0.42]], "only the overriding key is stored");
  assert.equal(core.effectiveSettings().min_score, 0.42);

  const described = core.describeSettings().find((entry) => entry.key === "min_score");
  assert.ok(described);
  assert.equal(described.value, 0.42);
  assert.equal(described.default, core.defaults().min_score);
  assert.equal(described.isOverride, true);
  assert.equal(described.updatedBy, actor);

  const change = settingsEvents().find((event) => event.payload.key === "min_score");
  assert.ok(change, "a settings.changed event should exist");
  assert.equal(change.actor, actor, "attribution comes from the caller, not the payload");
  assert.equal(change.payload.before, core.defaults().min_score);
  assert.equal(change.payload.after, 0.42);
  assert.equal(change.payload.note, "e2e");
});

test("reset deletes the row and restores the default", () => {
  const actor = "cli:e2e";
  assert.equal(core.resetSetting("min_score", actor), true);

  assert.equal(core.overrideMap().has("min_score"), false, "reset is a DELETE, not a copy of the default");
  assert.deepEqual(overrides(), []);
  assert.equal(core.effectiveSettings().min_score, core.defaults().min_score);

  const described = core.describeSettings().find((entry) => entry.key === "min_score");
  assert.ok(described);
  assert.equal(described.isOverride, false);
  assert.equal(described.updatedBy, null);
  assert.equal(described.value, core.defaults().min_score);

  const history = core.settingsHistory("min_score");
  assert.equal(history[0]?.by, actor);
  assert.equal(history[0]?.note, "reset to default");
});

test("an invalid batch writes nothing and emits no settings event", () => {
  const beforeOverrides = overrides();
  const beforeEvents = settingsEvents().length;

  const result = core.writeSettings(
    [
      { key: "min_score", value: 0.3 },
      { key: "lookback_days", value: 500 },
    ],
    "cli:e2e",
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.errors.some((error) => error.path === "lookback_days"),
      "the out-of-range key should be named",
    );
  }

  assert.deepEqual(overrides(), beforeOverrides, "a failed batch must not half-apply");
  assert.equal(core.effectiveSettings().min_score, core.defaults().min_score);
  assert.equal(core.effectiveSettings().lookback_days, core.defaults().lookback_days);
  assert.equal(settingsEvents().length, beforeEvents, "a failed batch emits no audit event");
});
