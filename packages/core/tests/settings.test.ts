import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { at } from "./support-at.js";
import { JOB_MANIFESTS, jobSettingKeys } from "../src/jobs/registry.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-settings-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;

type SettingsModule = typeof import("../src/settings.js");
type MigrationsModule = typeof import("../src/migrations.js");
type EventsModule = typeof import("../src/events/index.js");
type DbModule = typeof import("../src/db.js");
type ConfigModule = typeof import("../src/config/index.js");

let settings: SettingsModule;
let migrations: MigrationsModule;
let events: EventsModule;
let dbmod: DbModule;
let config: ConfigModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrations = await import("../src/migrations.js");
  settings = await import("../src/settings.js");
  events = await import("../src/events/index.js");
  config = await import("../src/config/index.js");
  migrations.migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function described(key: string) {
  const found = settings.describeSettings().find((entry) => entry.key === key);
  assert.ok(found, `describeSettings should contain ${key}`);
  return found;
}

function changedEvents() {
  return events.listEvents({ type: "settings.changed", limit: 1000 });
}

test("defaults satisfy the whole-object schema", () => {
  const result = settings.validate(settings.defaults());
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("every leaf is unique and nested objects are recursed into", () => {
  const keys = settings.leafKeys();
  assert.equal(new Set(keys).size, keys.length, "duplicate leaf path");
  for (const expected of [
    "weights.chart",
    "weights.relevance",
    "weights.popularity",
    "weights.recency",
    "weights.radio",
    "min_score",
    "lookback_days",
    "max_subjects",
    "preferred_genres",
    "radio.stations",
    "radio.station_labels",
    "radio.country",
    "radio.language",
    "radio.min_plays",
  ]) {
    assert.ok(keys.includes(expected), `missing ${expected}`);
  }
  assert.ok(!keys.includes("weights"), "a container is not a leaf");
  assert.ok(!keys.includes("radio"), "a container is not a leaf");
});

test("opaque maps stay a single leaf so one genre does not wipe the rest", () => {
  const keys = settings.leafKeys();
  assert.ok(keys.includes("preferred_genres"), "preferred_genres should be one value");
  assert.ok(
    !keys.some((key) => key.startsWith("preferred_genres.")),
    "must not split preferred_genres into per-genre leaves",
  );
  assert.ok(keys.includes("radio.station_labels"), "station_labels should be one value");
  assert.ok(
    !keys.some((key) => key.startsWith("radio.station_labels.")),
    "must not split station_labels into per-label leaves",
  );
});

test("validate rejects unknown and missing top-level keys with their path", () => {
  const withExtra = { ...settings.defaults(), surprise: true };
  const extra = settings.validate(withExtra);
  assert.equal(extra.ok, false);
  if (!extra.ok) {
    assert.ok(extra.errors.some((error) => error.path === "surprise"));
  }

  const missing = settings.defaults() as unknown as Record<string, unknown>;
  delete missing.min_score;
  const missingResult = settings.validate(missing);
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) {
    assert.ok(missingResult.errors.some((error) => error.path === "min_score"));
  }
});

test("resolve with no overrides equals the defaults", () => {
  assert.deepEqual(settings.resolve(new Map()), settings.defaults());
});

test("an unknown key is rejected with its path", () => {
  const result = settings.applyUpdates(new Map(), [{ key: "min_scor", value: 0.1 }]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(at(result.errors, 0).path, "min_scor");
});

test("out-of-range values are rejected with the leaf path", () => {
  const cases: [string, number][] = [
    ["min_score", 42],
    ["min_score", -1],
    ["weights.chart", 999],
    ["lookback_days", 0],
    ["max_subjects", 501],
    ["radio.min_plays", 0],
  ];
  for (const [key, value] of cases) {
    const result = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(result.ok, false, `${key}=${value} should be rejected`);
    if (!result.ok) {
      assert.ok(
        result.errors.some((error) => error.path === key),
        `expected an error at ${key}, got ${JSON.stringify(result.errors)}`,
      );
    }
  }
});

test("a nested override leaves its siblings untouched", () => {
  const result = settings.applyUpdates(new Map(), [{ key: "weights.chart", value: 3.0 }]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.resolved.weights.chart, 3.0);
  assert.equal(result.resolved.weights.relevance, 1.0, "sibling weight must survive");
  assert.equal(result.overrides.get("weights.chart"), 3.0);
  assert.equal(result.overrides.size, 1);
});

test("writing a value records an override row and a settings.changed event", () => {
  const written = settings.writeSettings(
    [{ key: "min_score", value: 0.12, note: "tighten the floor" }],
    "cli:tester",
  );
  assert.equal(written.ok, true);
  if (written.ok) assert.deepEqual(written.changed, ["min_score"]);

  const row = dbmod
    .db()
    .prepare("SELECT value_json, note, updated_at, updated_by FROM settings WHERE key = ?")
    .get("min_score") as
    | { value_json: string; note: string | null; updated_at: string; updated_by: string }
    | undefined;
  assert.ok(row, "override row should exist");
  assert.equal(JSON.parse(row.value_json), 0.12);

  const entry = described("min_score");
  assert.equal(entry.value, 0.12);
  assert.equal(entry.default, 0.15);
  assert.equal(entry.isOverride, true);
  assert.equal(entry.updatedBy, "cli:tester");
  assert.equal(entry.updatedAt, row.updated_at);
  assert.equal(entry.note, "tighten the floor");
  assert.ok(typeof entry.help === "string" && entry.help.length > 20, "help text should be attached");

  const latest = at(changedEvents(), 0);
  assert.equal(latest.actor, "cli:tester");
  assert.equal(latest.payload.key, "min_score");
  assert.equal(latest.payload.before, 0.15);
  assert.equal(latest.payload.after, 0.12);
  assert.equal(latest.payload.note, "tighten the floor");
});

test("writing the default deletes the row and audits the deletion", () => {
  const written = settings.writeSettings([{ key: "min_score", value: 0.15 }], "cli:tester");
  assert.equal(written.ok, true);
  if (written.ok) assert.deepEqual(written.changed, ["min_score"]);

  assert.equal(settings.overrideMap().has("min_score"), false, "row should be deleted");
  const entry = described("min_score");
  assert.equal(entry.value, 0.15);
  assert.equal(entry.isOverride, false);
  assert.equal(entry.updatedAt, null);
  assert.equal(entry.updatedBy, null);
  assert.equal(entry.note, null);

  const latest = at(changedEvents(), 0);
  assert.equal(latest.payload.key, "min_score");
  assert.equal(latest.payload.before, 0.12);
  assert.equal(latest.payload.after, 0.15);
});

test("writing an unchanged value is skipped without an event", () => {
  settings.writeSettings([{ key: "min_score", value: 0.12 }], "cli:tester");
  const count = changedEvents().length;

  const repeat = settings.writeSettings([{ key: "min_score", value: 0.12 }], "cli:tester");
  assert.equal(repeat.ok, true);
  if (repeat.ok) assert.deepEqual(repeat.changed, []);
  assert.equal(changedEvents().length, count, "an unchanged value must not emit an event");
  assert.equal(settings.overrideMap().get("min_score"), 0.12, "row survives unchanged");

  settings.writeSettings([{ key: "min_score", value: 0.15 }], "cli:tester");
});

test("reset restores the default and is audited", () => {
  settings.writeSettings([{ key: "lookback_days", value: 14 }], "cli:tester");
  assert.equal(settings.overrideMap().get("lookback_days"), 14);

  assert.equal(settings.resetSetting("lookback_days", "cli:tester"), true);
  assert.equal(described("lookback_days").value, 7);
  assert.equal(described("lookback_days").isOverride, false);

  const latest = at(changedEvents(), 0);
  assert.equal(latest.actor, "cli:tester");
  assert.equal(latest.payload.key, "lookback_days");
  assert.equal(latest.payload.before, 14);
  assert.equal(latest.payload.after, 7);
  assert.equal(latest.payload.note, "reset to default");

  assert.equal(settings.resetSetting("lookback_days", "cli:tester"), false, "second reset is a no-op");
});

test("an invalid multi-update persists nothing", () => {
  const before = changedEvents().length;
  const result = settings.writeSettings(
    [
      { key: "max_subjects", value: 60 },
      { key: "weights.chart", value: 999 },
    ],
    "cli:tester",
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.errors.some((error) => error.path === "weights.chart"));
  }

  assert.equal(settings.overrideMap().has("max_subjects"), false, "valid half must not persist");
  assert.equal(settings.overrideMap().has("weights.chart"), false);
  assert.equal(settings.effectiveSettings().max_subjects, 25);
  assert.equal(settings.effectiveSettings().weights.chart, 1.5);
  assert.equal(changedEvents().length, before, "no event for a rejected batch");
});

test("empty or whitespace actors are refused for write and reset", () => {
  for (const actor of ["", "   "]) {
    assert.throws(
      () => settings.writeSettings([{ key: "max_subjects", value: 30 }], actor),
      TypeError,
    );
    assert.throws(() => settings.resetSetting("max_subjects", actor), TypeError);
  }
  assert.equal(settings.overrideMap().has("max_subjects"), false);
});

test("preferred_genres replaces the whole opaque map in one row", () => {
  const written = settings.writeSettings(
    [{ key: "preferred_genres", value: { melodic: 3.0 } }],
    "cli:tester",
  );
  assert.equal(written.ok, true);
  if (written.ok) assert.deepEqual(written.changed, ["preferred_genres"]);

  const rows = dbmod
    .db()
    .prepare(
      "SELECT key FROM settings WHERE key = 'preferred_genres' OR key LIKE 'preferred_genres.%'",
    )
    .all() as { key: string }[];
  assert.deepEqual(rows.map((row) => row.key), ["preferred_genres"]);

  assert.deepEqual(settings.effectiveSettings().preferred_genres, { melodic: 3.0 });
  const entry = described("preferred_genres");
  assert.deepEqual(entry.value, { melodic: 3.0 });
  assert.equal(entry.isOverride, true);

  const restored = settings.writeSettings(
    [{ key: "preferred_genres", value: settings.defaults().preferred_genres }],
    "cli:tester",
  );
  assert.equal(restored.ok, true);
  assert.equal(settings.overrideMap().has("preferred_genres"), false);
});

test("a reordered default map is still recognised as the default", () => {
  const reordered = { gothic: 5.0, melodic: 6.0, symphonic: 6.0 };
  assert.equal(settings.isDefault("preferred_genres", reordered), true);

  const count = changedEvents().length;
  const noop = settings.writeSettings([{ key: "preferred_genres", value: reordered }], "cli:tester");
  assert.equal(noop.ok, true);
  if (noop.ok) assert.deepEqual(noop.changed, []);
  assert.equal(settings.overrideMap().has("preferred_genres"), false, "no redundant row");
  assert.equal(changedEvents().length, count, "no event for a default-value write");

  settings.writeSettings([{ key: "preferred_genres", value: { melodic: 3.0 } }], "cli:tester");
  assert.equal(settings.overrideMap().has("preferred_genres"), true);

  const removed = settings.writeSettings(
    [{ key: "preferred_genres", value: reordered }],
    "cli:tester",
  );
  assert.equal(removed.ok, true);
  if (removed.ok) assert.deepEqual(removed.changed, ["preferred_genres"]);
  assert.equal(settings.overrideMap().has("preferred_genres"), false);

  const latest = at(changedEvents(), 0);
  assert.equal(latest.payload.key, "preferred_genres");
  assert.deepEqual(latest.payload.before, { melodic: 3.0 });
  assert.deepEqual(latest.payload.after, settings.defaults().preferred_genres);
});

test("settingsHistory reads settings.changed newest-first and filters by key", () => {
  const all = settings.settingsHistory(undefined, 200);
  assert.ok(all.length > 0);
  for (let index = 1; index < all.length; index += 1) {
    const previous = at(all, index - 1);
    const current = at(all, index);
    assert.ok(previous.id > current.id, "history must be newest first");
  }
  assert.ok(all.every((entry) => entry.by.length > 0));

  const minScore = settings.settingsHistory("min_score", 100);
  assert.ok(minScore.length >= 2, "min_score was written and deleted");
  assert.ok(minScore.every((entry) => entry.key === "min_score"));

  const limited = settings.settingsHistory(undefined, 2);
  assert.equal(limited.length, 2);
  assert.deepEqual(
    limited.map((entry) => entry.id),
    all.slice(0, 2).map((entry) => entry.id),
  );
});

test("the service settings exist with safe defaults", () => {
  const defaults = settings.defaults();

  assert.equal(defaults.import.mode, "dry-run");
  assert.equal(defaults.import.allow_move, false);
  assert.equal(defaults.import.allow_symlink_source, false);
  assert.equal(defaults.downloads.delete_files_after_import, false);

  for (const key of [
    "indexers.request_timeout_seconds",
    "indexers.minimum_seeders",
    "downloads.stall_hours",
    "downloads.attempts",
    "import.mode",
  ]) {
    assert.ok(described(key).help, `${key} must carry help text for the settings page`);
  }
});

test("a stall window that cannot ever fail is refused at its path", () => {
  const resolved = settings.defaults();
  const invalid = {
    ...resolved,
    downloads: { ...resolved.downloads, stall_hours: 24, fail_hours: 24 },
  };

  const result = settings.validate(invalid);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(
    result.errors.map((error) => error.path),
    ["downloads.fail_hours"],
  );

  // Raising the stall window past the existing fail window is the same
  // invariant seen through a single-key write.
  const applied = settings.writeSettings(
    [{ key: "downloads.stall_hours", value: 30 }],
    "test:settings",
  );
  assert.equal(applied.ok, false);
  if (applied.ok) return;
  assert.equal(applied.errors[0]?.path, "downloads.fail_hours");
});

test("the import mode is an enum, not a free string", () => {
  const applied = settings.writeSettings(
    [{ key: "import.mode", value: "yolo" }],
    "test:settings",
  );

  assert.equal(applied.ok, false);
  if (applied.ok) return;
  assert.equal(applied.errors[0]?.path, "import.mode");
});

test("a boolean setting rejects a truthy string", () => {
  const result = settings.writeSettings(
    [{ key: "import.allow_move", value: "yes" }],
    "test:settings",
  );

  assert.equal(result.ok, false);
});

test("the logging settings default to the development posture and stay bounded", () => {
  const defaults = settings.defaults();
  // `debug` and the file sink on are a build-phase decision, not a release
  // default; every axis is still bounded, which is what keeps "everything"
  // small.
  assert.equal(defaults.logs.level, "debug");
  assert.equal(defaults.logs.file_enabled, true);
  assert.ok(defaults.logs.max_rows > 0);
  assert.ok(defaults.logs.retention_days > 0);
  assert.ok(defaults.logs.file_rotate_days > 0);
  assert.ok(defaults.logs.file_retention_days >= defaults.logs.file_rotate_days);
  assert.ok(defaults.logs.file_max_files > 0);
});

test("a log level outside the vocabulary is refused by name", () => {
  const applied = settings.writeSettings([{ key: "logs.level", value: "verbose" }], "test:logs");
  assert.equal(applied.ok, false);
  if (applied.ok) return;
  assert.equal(applied.errors[0]?.path, "logs.level");
  assert.match(applied.errors[0]?.message ?? "", /trace, debug, info, warn, error, fatal/);
});

test("log retention cannot be zero, which would wipe diagnostics immediately", () => {
  const applied = settings.writeSettings(
    [{ key: "logs.retention_days", value: 0 }],
    "test:logs",
  );
  assert.equal(applied.ok, false);
});

test("every config-owned setting exists here once, with the same value", () => {
  // The drift this catches: config declares `search.concurrency` and the
  // settings store never learned about it, so the key was written, advertised
  // and impossible to read or override. A settings copy of a config default is
  // a second home for the number, and the copy that wins is the one the reader
  // did not open.
  const flat = config.configDefaults();
  assert.ok(Object.keys(flat).length > 0, "config declares no operator-editable values");

  const resolved = settings.defaults();
  for (const [key, value] of Object.entries(flat)) {
    assert.deepEqual(settings.getPath(resolved, key), value, `${key} disagrees with config`);
    assert.ok(settings.leafKeys().includes(key), `${key} is in config but cannot be set`);
  }
});

test("a search setting is settable, bounded, and reset by writing the default", () => {
  const applied = settings.writeSettings([{ key: "search.concurrency", value: 8 }], "test:search");
  assert.equal(applied.ok, true);
  assert.equal(settings.effectiveSettings().search.concurrency, 8);

  const refused = settings.writeSettings([{ key: "search.concurrency", value: 99 }], "test:search");
  assert.equal(refused.ok, false);
  assert.match(refused.ok === false ? refused.errors[0]?.path ?? "" : "", /^search\.concurrency$/);

  const reset = settings.writeSettings([{ key: "search.concurrency", value: 4 }], "test:search");
  assert.equal(reset.ok, true);
  assert.equal(settings.effectiveSettings().search.concurrency, 4);
});

test("the auth switch is a setting, not a rebuild", () => {
  // Auth ships off because a fresh install must not lock the operator out, but
  // "off by default" is only safe if turning it on needs no deploy.
  assert.equal(settings.effectiveSettings().auth.enabled, false);

  const on = settings.writeSettings([{ key: "auth.enabled", value: true }], "test:auth");
  assert.equal(on.ok, true);
  assert.equal(settings.effectiveSettings().auth.enabled, true);

  const wrongType = settings.writeSettings([{ key: "auth.enabled", value: "yes" }], "test:auth");
  assert.equal(wrongType.ok, false);

  settings.resetSetting("auth.enabled", "test:auth");
  assert.equal(settings.effectiveSettings().auth.enabled, false);
});

test("the import roots are listable, settable, validated and reset to unset", () => {
  // Blank is the default and means "unset", not "empty path": until an
  // operator pins a root, the request still names it.
  const defaults = settings.defaults();
  assert.equal(defaults.import.download_root, "");
  assert.equal(defaults.import.library_root, "");

  for (const key of ["import.download_root", "import.library_root"]) {
    const entry = described(key);
    assert.equal(entry.default, "");
    assert.equal(entry.kind, "path");
    assert.equal(entry.isOverride, false);
    assert.ok(entry.help, `${key} must explain what it bounds`);
  }

  const written = settings.writeSettings(
    [
      { key: "import.download_root", value: "/srv/downloads" },
      { key: "import.library_root", value: "/srv/library" },
    ],
    "test:import",
  );
  assert.equal(written.ok, true);
  assert.equal(settings.effectiveSettings().import.download_root, "/srv/downloads");
  assert.equal(settings.effectiveSettings().import.library_root, "/srv/library");
  assert.equal(described("import.library_root").isOverride, true);

  // A number or whitespace is not a root; only the exact "" means unset.
  for (const value of [42, "   "]) {
    const refused = settings.writeSettings(
      [{ key: "import.download_root", value }],
      "test:import",
    );
    assert.equal(refused.ok, false, `${JSON.stringify(value)} must be refused`);
    if (refused.ok) continue;
    assert.equal(refused.errors[0]?.path, "import.download_root");
  }
  assert.equal(settings.effectiveSettings().import.download_root, "/srv/downloads");

  // Writing the default is the reset: the row goes away rather than storing "".
  const reset = settings.writeSettings([{ key: "import.download_root", value: "" }], "test:import");
  assert.equal(reset.ok, true);
  assert.deepEqual(reset.ok === true ? reset.changed : [], ["import.download_root"]);
  assert.equal(settings.effectiveSettings().import.download_root, "");

  assert.equal(settings.resetSetting("import.library_root", "test:import"), true);
  assert.equal(settings.effectiveSettings().import.library_root, "");
});

test("every folder root is published as a path, so clients render a folder browser", () => {
  for (const key of [
    "import.download_root",
    "import.library_root",
    "media.music.library_root",
    "media.movie.library_root",
    "media.tv.library_root",
  ]) {
    const entry = described(key);
    assert.equal(entry.kind, "path", `${key} must publish the path control`);
    assert.equal(entry.allowEmpty, true, `${key} must let blank mean unset`);
  }

  const written = settings.writeSettings(
    [{ key: "media.music.library_root", value: "/music" }],
    "test:paths",
  );
  assert.equal(written.ok, true);
  assert.equal(settings.effectiveSettings().media.music.library_root, "/music");

  const wrongType = settings.writeSettings(
    [{ key: "media.music.library_root", value: 42 }],
    "test:paths",
  );
  assert.equal(wrongType.ok, false);

  settings.resetSetting("media.music.library_root", "test:paths");
});

test("the taste genre lists are single leaves, empty by default, and described", () => {
  const defaults = settings.defaults();
  assert.deepEqual(defaults.extra_genres, []);
  assert.deepEqual(defaults.exclude_genres, []);
  assert.equal(defaults.genre_top_n, 40);

  // Artists moved to their own table: an entry now has a name beside its id,
  // which is not a settings leaf. The genre lists remain sparse settings.
  const keys = settings.leafKeys();
  assert.ok(!keys.includes("seed_artists"));
  assert.ok(!keys.includes("blocked_artists"));
  for (const key of ["extra_genres", "exclude_genres", "genre_top_n"]) {
    assert.ok(keys.includes(key), `missing ${key}`);
    assert.ok(described(key).help, `${key} must carry help text for the page`);
  }
  for (const key of ["extra_genres", "exclude_genres"]) {
    assert.ok(
      !keys.some((leaf) => leaf.startsWith(`${key}.`)),
      `${key} is one list, not a container of per-entry leaves`,
    );
  }
  // The taste group does not change the opaque-map rule.
  assert.ok(keys.includes("preferred_genres"));
  assert.ok(!keys.some((leaf) => leaf.startsWith("preferred_genres.")));
});

test("a genre cannot be an extra and an exclusion at the same time", () => {
  const refused = settings.writeSettings(
    [
      { key: "extra_genres", value: ["ambient"] },
      { key: "exclude_genres", value: ["ambient"] },
    ],
    "test:taste",
  );
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.errors[0]?.path, "exclude_genres");

  // Either list alone is a preference, and the whole batch was rolled back.
  assert.deepEqual(settings.effectiveSettings().extra_genres, []);
  const extraOnly = settings.writeSettings(
    [{ key: "extra_genres", value: ["ambient"] }],
    "test:taste",
  );
  assert.equal(extraOnly.ok, true);
  settings.resetSetting("extra_genres", "test:taste");
});

test("genre names are stored canonical and the genre depth is a bounded whole number", () => {
  for (const value of ["Ambient", " ambient", "drum  and bass", "   "]) {
    const refused = settings.writeSettings(
      [{ key: "extra_genres", value: [value] }],
      "test:taste",
    );
    assert.equal(refused.ok, false, `${JSON.stringify(value)} must be refused`);
    if (!refused.ok) assert.equal(refused.errors[0]?.path, "extra_genres");
  }
  const duplicated = settings.writeSettings(
    [{ key: "exclude_genres", value: ["ambient", "ambient"] }],
    "test:taste",
  );
  assert.equal(duplicated.ok, false, "a duplicated genre is a caller bug");

  for (const value of [0, 201, 40.5]) {
    const refused = settings.writeSettings([{ key: "genre_top_n", value }], "test:taste");
    assert.equal(refused.ok, false, `${value} must be refused`);
    if (!refused.ok) assert.equal(refused.errors[0]?.path, "genre_top_n");
  }

  const accepted = settings.writeSettings([{ key: "genre_top_n", value: 60 }], "test:taste");
  assert.equal(accepted.ok, true);
  assert.equal(settings.effectiveSettings().genre_top_n, 60);
  settings.resetSetting("genre_top_n", "test:taste");
  assert.equal(settings.effectiveSettings().genre_top_n, 40);
});

test("the lookup credentials validate, mask, clear and audit without leaking", () => {
  assert.equal(described("lookups.tmdb_api_key").writeOnly, true);
  assert.equal(described("lookups.acoustid_api_key").writeOnly, true);
  // The MusicBrainz contact identifies the program, not the operator, so it is
  // not a leaf: nothing here should publish a row for it.
  assert.equal(
    settings.leafKeys().includes("lookups.musicbrainz_contact"),
    false,
    "the project contact is not an editable setting",
  );

  const before = changedEvents().length;
  const written = settings.writeSettings(
    [
      { key: "lookups.tmdb_api_key", value: "test-tmdb-key", note: "set from /setup" },
      { key: "lookups.acoustid_api_key", value: "test-acoustid-key" },
    ],
    "ui:setup",
  );
  assert.equal(written.ok, true);
  assert.equal(changedEvents().length, before + 2);

  // The store holds the text; every describe read masks the two secrets.
  assert.equal(settings.effectiveSettings().lookups.tmdb_api_key, "test-tmdb-key");
  assert.equal(settings.effectiveSettings().lookups.acoustid_api_key, "test-acoustid-key");
  assert.equal(described("lookups.tmdb_api_key").value, null);
  assert.equal(described("lookups.acoustid_api_key").value, null);

  // The audit row masks before and after; it never carries the stored text.
  const tmdbEvent = changedEvents().find((event) => event.payload.key === "lookups.tmdb_api_key");
  assert.ok(tmdbEvent);
  assert.equal(tmdbEvent.payload.before, "");
  assert.equal(tmdbEvent.payload.after, null);

  // A blank replacement is the explicit clear the wizard sends.
  const cleared = settings.writeSettings([{ key: "lookups.tmdb_api_key", value: "" }], "ui:setup");
  assert.equal(cleared.ok, true);
  assert.equal(settings.effectiveSettings().lookups.tmdb_api_key, "");
  assert.equal(described("lookups.tmdb_api_key").value, "");
  assert.equal(described("lookups.tmdb_api_key").isOverride, false, "blank is the default, so the row goes");
  const clearEvent = at(changedEvents(), 0);
  assert.equal(clearEvent.payload.before, null);
  assert.equal(clearEvent.payload.after, "");

  settings.writeSettings([{ key: "lookups.acoustid_api_key", value: "" }], "ui:setup");
});

test("the MusicBrainz base URL accepts an http(s) URL or blank, never anything else", () => {
  const key = "lookups.musicbrainz_base_url";
  const row = described(key);
  assert.ok(row);
  assert.equal(row.writeOnly, undefined, "the address is readable, not a secret");
  assert.equal(row.allowEmpty, true);

  for (const bad of ["not a url", "ftp://mirror.test/ws/2", "musicbrainz.org/ws/2"]) {
    const refused = settings.writeSettings([{ key, value: bad }], "test:lookup");
    assert.equal(refused.ok, false, `${bad} must be refused`);
    if (!refused.ok) assert.equal(refused.errors[0]?.path, key);
  }

  const saved = settings.writeSettings(
    [{ key, value: "https://mirror.test/ws/2" }],
    "test:lookup",
  );
  assert.equal(saved.ok, true);
  assert.equal(settings.effectiveSettings().lookups.musicbrainz_base_url, "https://mirror.test/ws/2");

  const cleared = settings.writeSettings([{ key, value: "" }], "test:lookup");
  assert.equal(cleared.ok, true);
  assert.equal(settings.effectiveSettings().lookups.musicbrainz_base_url, "");
  settings.resetSetting(key, "test:lookup");
});

test("every leaf has exactly one spec home and a published kind and group", () => {
  const keys = settings.leafKeys();
  assert.ok(keys.length >= 46, `expected the audited leaves, got ${keys.length}`);

  for (const key of keys) {
    const fromConfig = config.configSpecForKey(key) !== null;
    const fromTable = settings.SETTING_SPECS[key] !== undefined;
    assert.equal(
      (fromConfig ? 1 : 0) + (fromTable ? 1 : 0),
      1,
      `${key} must be declared in exactly one spec home`,
    );

    const metadata = settings.settingMetadata(key);
    assert.ok(metadata, `${key} needs metadata`);
    assert.ok(metadata.kind.length > 0, `${key} needs a kind`);
    assert.ok(metadata.group.length > 0, `${key} needs a group`);
  }

  for (const key of Object.keys(settings.SETTING_SPECS)) {
    assert.ok(keys.includes(key), `${key} is spec'd but is not a setting leaf`);
  }

  const describedKeys = settings.describeSettings();
  assert.equal(describedKeys.length, keys.length);
  for (const entry of describedKeys) {
    for (const field of [
      "kind",
      "values",
      "min",
      "max",
      "itemKind",
      "opaque",
      "group",
      "unit",
      "allowEmpty",
      "minItems",
    ] as const) {
      assert.ok(field in entry, `${entry.key} is missing ${field}`);
    }
    assert.ok(entry.kind.length > 0, `${entry.key} needs a kind`);
    assert.ok(entry.group.length > 0, `${entry.key} needs a group`);
  }

  // The group comes from the settings key, never the CONFIG object name,
  // unless the spec deliberately names a group for a moved consumer.
  assert.equal(described("downloads.seed_goal_ratio").group, "downloads");
  assert.equal(described("search.concurrency").group, "search");
  assert.equal(described("weights.chart").group, "scoring");
  assert.equal(described("radio.min_plays").group, "radio");
});

test("every enum publishes exactly the values the validator accepts", () => {
  const keys = settings
    .leafKeys()
    .filter((key) => settings.settingMetadata(key)?.kind === "enum");
  for (const key of ["import.mode", "indexers.prefer_protocol", "logs.level"]) {
    assert.ok(keys.includes(key), `missing enum ${key}`);
  }

  for (const key of keys) {
    const metadata = settings.settingMetadata(key);
    assert.ok(metadata && metadata.values !== null && metadata.values.length > 0);
    const refused = settings.applyUpdates(new Map(), [
      { key, value: "definitely-not-a-declared-value" },
    ]);
    assert.equal(refused.ok, false, `${key} must refuse a value outside its vocabulary`);
    if (!refused.ok) {
      assert.equal(refused.errors[0]?.path, key);
      assert.match(refused.errors[0]?.message ?? "", new RegExp(metadata.values.join(", ")));
    }
    for (const value of metadata.values) {
      const accepted = settings.applyUpdates(new Map(), [{ key, value }]);
      assert.equal(accepted.ok, true, `${key}=${value} is declared but refused`);
    }
  }
});

test("a published bound is the bound that is refused, in both spec homes", () => {
  const cases: [string, unknown][] = [
    ["search.concurrency", 99], // config-backed
    ["weights.chart", -1], // settings-owned
    ["genre_top_n", 40.5], // integer
    ["radio.min_plays", 0],
    ["preferred_genres", { metal: 101 }],
  ];
  for (const [key, value] of cases) {
    const result = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(result.ok, false, `${key} must refuse ${JSON.stringify(value)}`);
    if (!result.ok) {
      assert.ok(
        result.errors.some((error) => error.path === key),
        `expected a refusal at ${key}, got ${JSON.stringify(result.errors)}`,
      );
    }
  }
});

test("the published element types make the lists and opaque maps editable", () => {
  // The generic settings surface no longer carries an MBID list: the taste
  // page owns artist entries, whose rows also store a display name.
  assert.ok(!settings.leafKeys().includes("seed_artists"));
  assert.ok(!settings.leafKeys().includes("blocked_artists"));
  assert.equal(described("extra_genres").itemKind, "genre");
  assert.equal(described("exclude_genres").itemKind, "genre");
  assert.equal(described("radio.stations").itemKind, "string");
  assert.equal(described("radio.stations").minItems, null);
  assert.equal(described("preferred_genres").itemKind, "number");
  assert.equal(described("preferred_genres").min, 0);
  assert.equal(described("preferred_genres").max, 100);
  assert.equal(described("radio.station_labels").itemKind, "string");
  assert.equal(described("radio.country").kind, "region");
  assert.equal(described("radio.country").allowEmpty, true);
  assert.equal(described("radio.language").kind, "language");
  assert.equal(described("radio.language").allowEmpty, true);

  const opaque = settings.leafKeys().filter((key) => described(key).opaque);
  assert.deepEqual(opaque.sort(), ["preferred_genres", "radio.station_labels"]);

  assert.equal(described("weights.chart").unit, "multiplier");
  assert.equal(described("lookback_days").unit, "days");
  assert.equal(described("downloads.stall_hours").unit, "hours");
  assert.equal(described("logs.flush_interval_ms").unit, "milliseconds");
  assert.equal(described("logs.file_max_mb").unit, "megabytes");
  assert.equal(described("downloads.seed_goal_ratio").unit, "ratio");
  assert.equal(described("acquisition.grab_window_minutes").unit, "minutes");

  const timeSuffixes: readonly (readonly [string, string])[] = [
    ["_ms", "milliseconds"],
    ["_seconds", "seconds"],
    ["_minutes", "minutes"],
    ["_hours", "hours"],
    ["_days", "days"],
  ];
  for (const key of settings.leafKeys()) {
    const suffix = timeSuffixes.find(([ending]) => key.endsWith(ending));
    if (suffix === undefined) continue;
    assert.equal(described(key).unit, suffix[1], `${key} must publish the unit its key names`);
  }
});

test("radio stations require source-qualified refs and radio locales validate", () => {
  for (const bad of [
    [164],
    ["164"],
    ["sr:"],
    ["SR:164"],
    ["sr:164", "sr:164"],
  ]) {
    const result = settings.applyUpdates(new Map(), [{ key: "radio.stations", value: bad }]);
    assert.equal(result.ok, false, `${JSON.stringify(bad)} must be refused`);
  }
  const accepted = settings.applyUpdates(new Map(), [
    { key: "radio.stations", value: ["sr:164", "radio-browser:abc-def"] },
  ]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));

  const badLabel = settings.applyUpdates(new Map(), [
    { key: "radio.station_labels", value: { "164": "P3" } },
  ]);
  assert.equal(badLabel.ok, false, "label keys are source-qualified too");

  for (const [key, bad] of [
    ["radio.country", "Sweden"],
    ["radio.language", "sv_SE"],
  ] as const) {
    const refused = settings.applyUpdates(new Map(), [{ key, value: bad }]);
    assert.equal(refused.ok, false, `${key}=${bad} must be refused`);
  }
  for (const [key, good] of [
    ["radio.country", ""],
    ["radio.country", "SE"],
    ["radio.language", ""],
    ["radio.language", "sv-SE"],
  ] as const) {
    const acceptedLocale = settings.applyUpdates(new Map(), [{ key, value: good }]);
    assert.equal(acceptedLocale.ok, true, `${key}=${good} must be accepted`);
  }
});

test("the timezone is published as a timezone, and a name Intl cannot format is refused", () => {
  const entry = described("general.timezone");
  // A zone name is machine-readable, so it is its own kind: a client renders a
  // picker instead of inviting `CET+1`, and the validator asks the same `Intl`
  // that decides whether a stored value can be formatted at all.
  assert.equal(entry.kind, "timezone");
  assert.equal(entry.values, null, "the zone list is the runtime's, not the payload's");
  assert.equal(entry.min, null);
  assert.equal(entry.max, null);
  assert.equal(entry.allowEmpty, false);

  const refused = settings.applyUpdates(new Map(), [
    { key: "general.timezone", value: "Not/A_Zone" },
  ]);
  assert.equal(refused.ok, false);

  const accepted = settings.applyUpdates(new Map(), [
    { key: "general.timezone", value: "Europe/Stockholm" },
  ]);
  assert.equal(accepted.ok, true);
});

test("an unknown nested key is refused at its path, not thrown", () => {
  const invalid = settings.defaults() as unknown as Record<string, unknown>;
  (invalid.indexers as Record<string, unknown>).bogus = 1;
  const result = settings.validate(invalid);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.errors.some((error) => error.path === "indexers.bogus"),
      JSON.stringify(result.errors),
    );
  }
});

test("media scope is published from one home", () => {
  const music = [
    "weights.chart",
    "weights.radio",
    "preferred_genres",
    "extra_genres",
    "exclude_genres",
    "genre_top_n",
    "radio.stations",
    "radio.station_labels",
    "radio.country",
    "radio.language",
    "radio.min_plays",
    "music.write_tags",
    "library.fingerprint",
    "library.fingerprint_command",
    "library.fingerprint_timeout_ms",
    "library.fingerprint_max_per_group",
    "library.acoustid_min_score",
    "library.fingerprint_cache_days",
  ];
  for (const key of music) {
    assert.equal(settings.settingMetadata(key)?.scope, "music", `${key} affects music only`);
  }

  // These have one global value today; the per-media split is a migration, so
  // publishing them as music (or as three copies) would be a lie.
  for (const key of ["min_score", "lookback_days", "max_subjects", "weights.recency", "import.mode", "auth.enabled", "indexers.retry_count"]) {
    assert.equal(settings.settingMetadata(key)?.scope, "shared", `${key} is shared today`);
  }
});

test("library internals and the fpcalc path are hidden from the generic settings page", () => {
  for (const key of [
    "library.max_files",
    "library.max_depth",
    "library.time_budget_ms",
    "library.read_concurrency",
    "library.foreground_resume_ms",
    "library.scan_batch_size",
    "library.lookup_budget",
    "library.lookup_candidates",
    "library.metadata_match_floor",
    "library.metadata_refresh_limit",
    "library.backfill_limit",
    "library.metadata_write_limit",
    "library.track_duration_tolerance_ms",
    "library.fingerprint",
    "library.fingerprint_command",
    "library.fingerprint_timeout_ms",
    "library.fingerprint_max_per_group",
    "library.acoustid_min_score",
    "library.fingerprint_cache_days",
    "discovery.naabu_path",
  ]) {
    assert.equal(settings.settingMetadata(key)?.hidden, true, `${key} stays off the generic page`);
    assert.equal(described(key).hidden, true, `${key} publishes its hidden flag`);
  }

  assert.notEqual(
    settings.settingMetadata("library.write_metadata")?.hidden,
    true,
    "the NFO/artwork writer switch keeps its Library row",
  );

  const applied = settings.applyUpdates(new Map(), [
    { key: "library.fingerprint_command", value: "/opt/chromaprint/fpcalc" },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.ok ? [] : applied.errors));
  if (applied.ok) {
    assert.equal(
      applied.resolved.library.fingerprint_command,
      "/opt/chromaprint/fpcalc",
      "hidden means off the dashboard, not read-only",
    );
  }
});

test("per-media quality, naming and indexer leaves publish their own scope", () => {
  for (const [media, first, last] of [
    ["music", "lossy-128", "lossless-24"],
    ["movie", "dvd-480p", "remux-2160p"],
    ["tv", "sdtv", "remux-2160p"],
  ] as const) {
    for (const leaf of [
      "quality.profile",
      "quality.ceiling",
      "quality.cutoff",
      "quality.upgrade_allowed",
      "naming.template",
      "naming.folder_template",
      "indexers.categories",
      "indexers.tiers",
    ]) {
      const key = `media.${media}.${leaf}`;
      assert.ok(settings.leafKeys().includes(key), `missing ${key}`);
      const metadata = settings.settingMetadata(key);
      assert.equal(metadata?.scope, media, `${key} scope`);
      assert.equal(metadata?.group, "media", `${key} group`);
      if (leaf === "quality.profile" || leaf === "quality.ceiling") {
        assert.deepEqual(metadata?.values?.slice(0, 2), ["any", first]);
        assert.equal(metadata?.values?.at(-1), last);
      }
      if (leaf === "indexers.categories") {
        assert.equal(metadata?.kind, "list", `${key} kind`);
        assert.equal(metadata?.itemKind, "category", `${key} itemKind`);
      }
      if (leaf === "indexers.tiers") {
        assert.equal(metadata?.kind, "tiers", `${key} kind`);
        assert.equal(metadata?.itemKind, null, `${key} itemKind`);
      }
    }
  }
  assert.equal(
    settings.settingMetadata("media.movie.quality.cutoff")?.values?.includes("none"),
    true,
    "cutoff always offers the explicit none value",
  );
  assert.equal(settings.leafKeys().includes("library.template_music"), false);
  assert.equal(settings.leafKeys().includes("library.template_movie"), false);
});

test("per-media policy leaves validate their values, categories and nested shape", () => {
  const valid = settings.applyUpdates(new Map(), [
    { key: "media.music.quality.profile", value: "lossless-16" },
    { key: "media.movie.quality.ceiling", value: "web-2160p" },
    { key: "media.movie.quality.cutoff", value: "web-1080p" },
    { key: "media.tv.quality.upgrade_allowed", value: false },
    { key: "media.movie.naming.template", value: "{title}.{ext}" },
    { key: "media.tv.naming.folder_template", value: "{series}/Season {season:02}" },
    { key: "media.music.indexers.categories", value: [300, 311] },
    {
      key: "media.movie.indexers.tiers",
      value: [["torrentleech-torrentleech"], ["knaben-knaben"]],
    },
  ]);
  assert.equal(valid.ok, true, JSON.stringify(valid.ok ? [] : valid.errors));
  if (valid.ok) {
    assert.equal(valid.resolved.media.music.quality.profile, "lossless-16");
    assert.equal(valid.resolved.media.movie.quality.ceiling, "web-2160p");
    assert.deepEqual(valid.resolved.media.music.indexers.categories, [300, 311]);
    assert.deepEqual(valid.resolved.media.movie.indexers.tiers, [
      ["torrentleech-torrentleech"],
      ["knaben-knaben"],
    ]);
  }

  const cases: [string, unknown][] = [
    ["media.music.quality.profile", "best"],
    ["media.music.quality.ceiling", "none"],
    ["media.movie.quality.cutoff", "bogus"],
    ["media.tv.quality.upgrade_allowed", "yes"],
    ["media.music.naming.template", ""],
    ["media.music.indexers.categories", [999]],
    ["media.music.indexers.categories", [300, 300]],
    ["media.movie.indexers.tiers", "torrentleech-torrentleech"],
    ["media.movie.indexers.tiers", ["torrentleech-torrentleech"]],
    ["media.movie.indexers.tiers", [[]]],
    ["media.movie.indexers.tiers", [[""]]],
    ["media.movie.indexers.tiers", [[" torrentleech-torrentleech "]]],
    ["media.movie.indexers.tiers", [["knaben-knaben", "knaben-knaben"]]],
    ["media.movie.indexers.tiers", [["knaben-knaben"], ["knaben-knaben"]]],
    ["media.movie.indexers.tiers", [[42]]],
  ];
  for (const [key, value] of cases) {
    const refused = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(refused.ok, false, `${key}=${JSON.stringify(value)} should be refused`);
    if (!refused.ok) assert.ok(refused.errors.some((error) => error.path === key));
  }

  const badShape = settings.defaults() as unknown as Record<string, unknown>;
  const media = badShape.media as Record<string, Record<string, unknown>>;
  (media.music?.quality as Record<string, unknown>).bogus = 1;
  const shape = settings.validate(badShape);
  assert.equal(shape.ok, false);
  if (!shape.ok) {
    assert.ok(shape.errors.some((error) => error.path === "media.music.quality.bogus"));
  }
});

test("wanted cap leaves validate as bounded integers and keep music on by default", () => {
  const musicDay = described("media.music.wanted.max_per_day");
  assert.equal(musicDay.kind, "integer");
  assert.equal(musicDay.scope, "music");
  assert.equal(musicDay.group, "wanted");
  assert.equal(musicDay.default, 25);
  assert.equal(musicDay.min, 0);
  assert.equal(musicDay.max, 1_000);
  const musicTotal = described("media.music.wanted.max_total");
  assert.equal(musicTotal.default, 200);
  assert.equal(described("media.movie.wanted.max_total").default, 0);
  assert.equal(described("media.tv.wanted.max_per_day").default, 0);

  const valid = settings.applyUpdates(new Map(), [
    { key: "media.music.wanted.max_per_day", value: 5 },
    { key: "media.music.wanted.max_total", value: 0 },
  ]);
  assert.equal(valid.ok, true, JSON.stringify(valid.ok ? [] : valid.errors));
  if (valid.ok) {
    assert.equal(valid.resolved.media.music.wanted.max_per_day, 5);
    assert.equal(valid.resolved.media.music.wanted.max_total, 0);
  }

  for (const [key, value] of [
    ["media.music.wanted.max_per_day", -1],
    ["media.music.wanted.max_per_day", 1.5],
    ["media.music.wanted.max_per_day", 1_001],
    ["media.music.wanted.max_total", 10_001],
    ["media.tv.wanted.max_total", "20"],
  ] as const) {
    const refused = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(refused.ok, false, `${key}=${JSON.stringify(value)} should be refused`);
    if (!refused.ok) assert.ok(refused.errors.some((error) => error.path === key));
  }
});

test("the Lidarr import source is a hidden music setting with no database path", () => {
  const keys = settings.leafKeys();
  assert.equal(keys.includes("library.lidarr_db_path"), false, "no foreign database setting");
  for (const key of [
    "library.lidarr_url",
    "library.lidarr_api_key",
    "library.lidarr_concurrency",
    "library.lidarr_max_artists",
  ]) {
    assert.ok(keys.includes(key), `missing ${key}`);
    const metadata = settings.settingMetadata(key);
    assert.equal(metadata?.scope, "music", `${key} affects music only`);
    assert.equal(metadata?.group, "migration", `${key} belongs to the import source`);
    assert.equal(metadata?.hidden, true, `${key} is edited on Scan & import, not Settings`);
    assert.equal(described(key).hidden, true, `${key} publishes its hidden flag`);
  }
  assert.equal(described("library.lidarr_api_key").writeOnly, true);
  assert.equal(
    settings.leafKeys().includes("library.lidarr_db_path"),
    false,
    "the database path is not resurrected as a leaf",
  );
});

test("metadata and artwork leaves live under the Metadata & artwork group on their media scope", () => {
  for (const [media, leaves] of [
    ["music", [
      "metadata.mode",
      "metadata.nfo",
      "metadata.json",
      "metadata.tag_fields.basic",
      "artwork.write",
      "artwork.format",
      "artwork.size",
      "artwork.filename",
    ]],
    ["movie", ["metadata.mode", "metadata.layout", "metadata.nfo", "metadata.json", "artwork.write"]],
    ["tv", ["metadata.mode", "metadata.layout", "metadata.nfo", "metadata.json", "artwork.write"]],
  ] as const) {
    for (const leaf of leaves) {
      const key = `media.${media}.${leaf}`;
      const metadata = settings.settingMetadata(key);
      assert.ok(metadata, `missing ${key}`);
      assert.equal(metadata.group, "metadata", `${key} group`);
      assert.equal(metadata.scope, media, `${key} scope`);
    }
  }
  const writer = settings.settingMetadata("library.write_metadata");
  assert.equal(writer?.group, "metadata");
  assert.equal(writer?.scope, "shared");
});

test("the media switches are three literal leaves, described from one spec each", () => {
  const keys = settings.leafKeys();
  const expected = [
    ["media.music.enabled", "music"],
    ["media.movie.enabled", "movie"],
    ["media.tv.enabled", "tv"],
  ] as const;

  for (const [key, scope] of expected) {
    assert.ok(keys.includes(key), `missing ${key}`);

    const metadata = settings.settingMetadata(key);
    assert.ok(metadata, `${key} needs metadata`);
    assert.equal(metadata.kind, "boolean", `${key} kind`);
    assert.equal(metadata.group, "media", `${key} group`);
    assert.equal(metadata.scope, scope, `${key} scope`);

    const entry = described(key);
    assert.equal(entry.kind, "boolean");
    assert.equal(entry.group, "media");
    assert.equal(entry.scope, scope);
    assert.equal(entry.default, true, `${key} defaults to on`);
    assert.equal(entry.value, true);
    assert.ok(entry.help && entry.help.length > 20, `${key} must explain what it switches`);
  }

  // `configGroups()` strips one prefix segment, so a projected media group
  // would become a literal `music.enabled` leaf. The defaults are literal, and
  // the container segments stay containers.
  assert.ok(!keys.includes("media"), "media is a container, not a leaf");
  assert.ok(!keys.includes("media.music"), "a media type is a container, not a leaf");
});

test("music auto-discovery is published as a music-scope boolean leaf", () => {
  const entry = described("media.music.discover");
  assert.equal(entry.kind, "boolean");
  assert.equal(entry.group, "media");
  assert.equal(entry.scope, "music");
  assert.equal(entry.default, true);
  assert.equal(entry.value, true);
  assert.ok(entry.help && entry.help.length > 20, "the leaf must explain what it switches");
});

test("the media switch round-trips and refuses a non-boolean", () => {
  const written = settings.writeSettings(
    [{ key: "media.tv.enabled", value: false }],
    "test:media",
  );
  assert.equal(written.ok, true);
  assert.equal(settings.effectiveSettings().media.tv.enabled, false);
  assert.equal(described("media.tv.enabled").isOverride, true);
  assert.equal(settings.effectiveSettings().media.music.enabled, true, "siblings are untouched");

  const refused = settings.writeSettings(
    [{ key: "media.tv.enabled", value: "yes" }],
    "test:media",
  );
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.errors[0]?.path, "media.tv.enabled");

  assert.equal(settings.resetSetting("media.tv.enabled", "test:media"), true);
  assert.equal(settings.effectiveSettings().media.tv.enabled, true);
  assert.equal(described("media.tv.enabled").isOverride, false);
});

test("an unknown or missing media type is refused by name", () => {
  const withPodcast = settings.defaults() as unknown as Record<string, unknown>;
  (withPodcast.media as Record<string, unknown>).podcast = { enabled: true };
  const unknownResult = settings.validate(withPodcast);
  assert.equal(unknownResult.ok, false);
  if (!unknownResult.ok) {
    const error = unknownResult.errors.find((entry) => entry.path === "media.podcast");
    assert.ok(error, JSON.stringify(unknownResult.errors));
    assert.match(error.message, /unknown media type "podcast"/);
  }

  const withoutMovie = settings.defaults() as unknown as Record<string, unknown>;
  delete (withoutMovie.media as Record<string, unknown>).movie;
  const missingResult = settings.validate(withoutMovie);
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) {
    assert.ok(
      missingResult.errors.some((error) => error.path === "media.movie"),
      JSON.stringify(missingResult.errors),
    );
  }
});

test("every job manifest generates its settings leaves exactly once", () => {
  const flat = config.configDefaults();
  const tokens = new Set<string>();
  for (const manifest of JOB_MANIFESTS) {
    const keys = jobSettingKeys(manifest.id);
    assert.ok(flat[keys.enabled] !== undefined, `${manifest.id} has no enabled leaf`);
    assert.ok(tokens.has(manifest.id) === false);
    tokens.add(manifest.id);
    if (manifest.schedule.kind === "interval") {
      assert.ok(keys.intervalSeconds !== null);
      assert.equal(
        flat[keys.intervalSeconds],
        Math.round(manifest.schedule.everyMs / 1_000),
        `${manifest.id} interval default disagrees with its manifest`,
      );
    } else {
      assert.equal(keys.intervalSeconds, null);
    }
  }
});

test("a job's generated interval is bounded like every other setting", () => {
  const keys = jobSettingKeys("download-poll");
  const applied = settings.writeSettings(
    [{ key: keys.enabled, value: false }],
    "test:jobs",
  );
  assert.equal(applied.ok, true);
  assert.equal(settings.effectiveSettings().jobs.download_poll_enabled, false);
  assert.equal(settings.resetSetting(keys.enabled, "test:jobs"), true);
  assert.equal(settings.effectiveSettings().jobs.download_poll_enabled, true);

  const intervalKey = keys.intervalSeconds;
  assert.notEqual(intervalKey, null);
  if (intervalKey === null) return;
  const tooFast = settings.writeSettings(
    [{ key: intervalKey, value: 1 }],
    "test:jobs",
  );
  assert.equal(tooFast.ok, false);
  if (!tooFast.ok) assert.equal(tooFast.errors[0]?.path, intervalKey);

  const valid = settings.writeSettings(
    [{ key: intervalKey, value: 45 }],
    "test:jobs",
  );
  assert.equal(valid.ok, true);
  assert.equal(settings.effectiveSettings().jobs.download_poll_interval_seconds, 45);
  assert.equal(settings.resetSetting(intervalKey, "test:jobs"), true);
  assert.equal(settings.effectiveSettings().jobs.download_poll_interval_seconds, 30);
});

test("recovery retention is published as hidden metadata and carries its config bounds", () => {
  const row = described("recovery.retention_days");
  assert.equal(row.kind, "number");
  assert.equal(row.group, "recovery");
  assert.equal(row.hidden, true);
  assert.equal(row.min, 0);
  assert.equal(row.max, 3650);
  assert.equal(row.default, 30);
  const tooLarge = settings.applyUpdates(new Map(), [
    { key: "recovery.retention_days", value: 3651 },
  ]);
  assert.equal(tooLarge.ok, false);
});

test("event retention is published as hidden metadata and carries its config bounds", () => {
  const row = described("events.retention_days");
  assert.equal(row.kind, "number");
  assert.equal(row.group, "events");
  assert.equal(row.hidden, true);
  assert.equal(row.min, 0);
  assert.equal(row.max, 3650);
  assert.equal(row.default, 120);
  const tooLarge = settings.applyUpdates(new Map(), [
    { key: "events.retention_days", value: 3651 },
  ]);
  assert.equal(tooLarge.ok, false);
});

test("discover region and language are typed pickers, not free text", () => {
  const region = described("discover.region");
  assert.equal(region.kind, "region");
  assert.equal(region.group, "discover");
  assert.equal(region.scope, "shared");
  assert.equal(region.allowEmpty, true);
  assert.equal(region.values, null, "the picker list is a catalogue, not an enum");

  const language = described("discover.language");
  assert.equal(language.kind, "language");
  assert.equal(language.group, "tmdb");
  assert.equal(language.scope, "shared");
  assert.equal(language.values, null);
  assert.equal(language.allowEmpty, false);
  assert.equal(language.default, "en-US", "media titles default to English");
  assert.match(language.help ?? "", /dashboard interface/i);
  assert.match(language.help ?? "", /indexers search/i);

  const originalTitles = described("discover.display_original_titles");
  assert.equal(originalTitles.kind, "boolean");
  assert.equal(originalTitles.group, "tmdb");
  assert.equal(originalTitles.default, false);

  const spacing = described("discover.tmdb_request_interval_ms");
  assert.equal(spacing.group, "tmdb");
  assert.equal(spacing.kind, "integer");
});

test("discover locale validators refuse free text and accept canonical values", () => {
  for (const [key, value] of [
    ["discover.region", "Sweden"],
    ["discover.region", "se"],
    ["discover.language", "sv_SE"],
    ["discover.language", "Swedish"],
    ["discover.language", ""],
  ] as const) {
    const result = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(result.ok, false, `${key}=${JSON.stringify(value)} should be refused`);
    if (!result.ok) assert.ok(result.errors.some((error) => error.path === key));
  }

  for (const [key, value] of [
    ["discover.region", ""],
    ["discover.region", "SE"],
    ["discover.language", "sv-SE"],
    ["discover.language", "cn-CN"],
  ] as const) {
    const result = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(result.ok, true, `${key}=${JSON.stringify(value)} should be accepted`);
  }
});

test("discover count and window settings refuse fractions", () => {
  for (const [key, value] of [
    ["discover.shelf_size", 20.5],
    ["discover.new_series_days", 90.5],
    ["discover.snapshot_ttl_ms", 1.5],
    ["discover.tmdb_request_interval_ms", 0.5],
  ] as const) {
    const result = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(result.ok, false, `${key}=${value} should be refused`);
  }
});

test("discover settings sit with the consumer they describe", () => {
  assert.equal(described("discover.tv_want").scope, "tv");
  assert.equal(described("discover.tv_want").group, "tv_want");
  assert.equal(described("discover.shelf_size").kind, "integer");
  assert.equal(described("discover.new_series_days").kind, "integer");
  assert.equal(described("discover.snapshot_ttl_ms").kind, "integer");
});

test("playlist defaults are on with a 12-month retention and refuse bad values", () => {
  const defaults = settings.defaults();
  assert.deepEqual(defaults.playlists, {
    enabled: true,
    new_this_month_enabled: true,
    new_this_month_name: "New this month",
    discovery_enabled: true,
    discovery_name_template: "Discovery — {month} {year}",
    retention_months: 12,
  });
  assert.equal(described("playlists.enabled").group, "playlists");
  assert.equal(described("playlists.retention_months").kind, "integer");
  assert.equal(
    settings.applyUpdates(new Map(), [{ key: "playlists.enabled", value: false }]).ok,
    true,
  );
  for (const [key, value] of [
    ["playlists.enabled", "yes"],
    ["playlists.new_this_month_name", ""],
    ["playlists.retention_months", -1],
    ["playlists.retention_months", 12.5],
    ["playlists.discovery_name_template", ""],
  ] as const) {
    const result = settings.applyUpdates(new Map(), [{ key, value }]);
    assert.equal(result.ok, false, `${key}=${JSON.stringify(value)} should be refused`);
  }
});

test("actor headshots default to local files and refuse an unknown mode or relative path", () => {
  for (const key of [
    "media.movie.metadata.cast_images",
    "media.tv.metadata.cast_images",
  ] as const) {
    assert.equal(described(key).kind, "enum");
    assert.equal(described(key).values?.join(","), "local,remote,off");
    const result = settings.applyUpdates(new Map(), [{ key, value: "remote" }]);
    assert.equal(result.ok, true, `${key}=remote should be accepted`);
    const refused = settings.applyUpdates(new Map(), [{ key, value: "tmdb" }]);
    assert.equal(refused.ok, false, `${key}=tmdb should be refused`);
  }
  for (const key of [
    "media.movie.metadata.cast_images_path",
    "media.tv.metadata.cast_images_path",
  ] as const) {
    assert.equal(settings.applyUpdates(new Map(), [{ key, value: "/media/movies" }]).ok, true);
    assert.equal(settings.applyUpdates(new Map(), [{ key, value: "" }]).ok, true);
    const refused = settings.applyUpdates(new Map(), [{ key, value: "media/movies" }]);
    assert.equal(refused.ok, false, `${key} must be absolute or blank`);
    if (!refused.ok) assert.ok(refused.errors.some((error) => error.path === key));
  }
});
