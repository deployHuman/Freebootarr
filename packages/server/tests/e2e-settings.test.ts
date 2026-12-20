/**
 * The settings document is the contract every settings client reads.
 *
 * Two things must hold over HTTP, not just in-process: every leaf publishes
 * the metadata a control needs (`kind`, `group`, bounds, element type,
 * opacity), and the four non-scalar shapes a client must be able to edit — a
 * boolean, an enum, an MBID list and an opaque map — round-trip through a
 * write and a second read. A refused write must still be the same 400 with
 * the same error path.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  deleteJson,
  patchJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function described(body: any, key: string): any {
  const entry = (body?.settings as { key: string }[] | undefined)?.find(
    (candidate) => candidate.key === key,
  );
  assert.ok(entry, `GET /api/settings should describe ${key}`);
  return entry;
}

test("a settings update note must be a string or null", async () => {
  const refused = await patchJson(app, "/api/settings", {
    updates: [{ key: "import.mode", value: "apply", note: { shape: "object" } }],
  });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(refused.body), /note must be a string or null/);
});

test("the media-server bounds and Plex identity are published as settings", async () => {
  const response = await callJson(app, "/api/settings");
  assert.equal(response.status, 200);

  for (const key of [
    "integrations.search_limit",
    "integrations.search_limit_max",
    "integrations.refresh_max_sections",
    "integrations.plex_product",
    "integrations.plex_version",
    "integrations.plex_platform",
    "integrations.plex_client_identifier_prefix",
  ]) {
    const entry = described(response.body, key);
    assert.equal(entry.group, "integrations", `${key} belongs to the integrations group`);
    assert.equal(entry.scope, "shared", `${key} applies to every media type`);
  }
  assert.equal(described(response.body, "integrations.search_limit").kind, "number");
  assert.equal(described(response.body, "integrations.plex_product").kind, "text");
});

test("every settings leaf publishes a non-empty kind and group", async () => {
  const response = await callJson(app, "/api/settings");
  assert.equal(response.status, 200);

  const settings = response.body.settings as any[];
  assert.ok(Array.isArray(settings));
  assert.equal(settings.length, response.body.leafKeys.length);
  assert.ok(settings.length >= 46, `expected the audited leaves, got ${settings.length}`);

  for (const entry of settings) {
    assert.ok(
      typeof entry.kind === "string" && entry.kind.length > 0,
      `${entry.key} has no kind`,
    );
    assert.ok(
      typeof entry.group === "string" && entry.group.length > 0,
      `${entry.key} has no group`,
    );
    for (const field of [
      "values",
      "min",
      "max",
      "itemKind",
      "opaque",
      "group",
      "unit",
      "allowEmpty",
      "minItems",
    ]) {
      assert.ok(field in entry, `${entry.key} is missing ${field}`);
    }
  }

  // The group is the settings prefix, never the CONFIG object name.
  assert.equal(described(response.body, "downloads.seed_goal_ratio").group, "downloads");
  const timezone = described(response.body, "general.timezone");
  // A zone name is a closed, machine-readable set, so it is its own kind and a
  // client renders a picker. It is not an enum: the allowed values live in the
  // runtime's tz database, not in this payload.
  assert.equal(timezone.kind, "timezone");
  assert.equal(timezone.values, null, "the zone list is the runtime's");
  assert.equal(timezone.values, null);
  assert.equal(described(response.body, "extra_genres").itemKind, "genre");
  assert.equal(described(response.body, "preferred_genres").opaque, true);
  assert.equal(described(response.body, "radio.station_labels").opaque, true);

  // The external unpacker is a choice between known values, so a client renders
  // a picker and the values travel with the leaf; its timeout is a bound.
  const unpackTool = described(response.body, "import.unpack_tool");
  assert.equal(unpackTool.kind, "enum");
  assert.equal(unpackTool.group, "import");
  assert.deepEqual(unpackTool.values, ["auto", "none", "7zz"]);
  const unpackTimeout = described(response.body, "import.unpack_timeout_seconds");
  assert.equal(unpackTimeout.kind, "number");
  assert.equal(unpackTimeout.unit, "seconds");
  assert.equal(unpackTimeout.default, 7200);

  // Folder roots are published as paths so the UI renders the same browser for
  // every media type instead of guessing from the key.
  for (const key of [
    "import.download_root",
    "import.library_root",
    "media.music.library_root",
    "media.movie.library_root",
    "media.tv.library_root",
  ]) {
    assert.equal(described(response.body, key).kind, "path", `${key} is a folder path`);
    assert.equal(described(response.body, key).allowEmpty, true, `${key} allows blank`);
  }
});

test("the lookup credentials are writable, masked, and absent from events and export", async () => {
  const secrets = /test-tmdb-key|test-acoustid-key/;
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "lookups.tmdb_api_key", value: "test-tmdb-key", note: "set from /setup" },
      { key: "lookups.acoustid_api_key", value: "test-acoustid-key", note: "set from /setup" },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.doesNotMatch(JSON.stringify(written.body), secrets);

  const read = await callJson(app, "/api/settings");
  assert.equal(read.status, 200);
  assert.doesNotMatch(JSON.stringify(read.body), secrets);
  // The contact is the program's; it is not published as an editable leaf.
  assert.equal(
    (read.body.settings as { key: string }[]).some(
      (entry) => entry.key === "lookups.musicbrainz_contact",
    ),
    false,
  );
  assert.equal(described(read.body, "lookups.tmdb_api_key").value, null);
  assert.equal(described(read.body, "lookups.tmdb_api_key").writeOnly, true);
  assert.equal(described(read.body, "lookups.acoustid_api_key").value, null);
  assert.equal(described(read.body, "lookups.acoustid_api_key").writeOnly, true);
  assert.equal(read.body.values.lookups.tmdb_api_key, "");
  assert.equal(read.body.values.lookups.acoustid_api_key, "");

  const events = app.core.listEvents({ type: "settings.changed", limit: 50 });
  assert.doesNotMatch(JSON.stringify(events), secrets);
  const tmdbEvent = events.find((event) => event.payload.key === "lookups.tmdb_api_key");
  assert.ok(tmdbEvent, "the write is audited");
  assert.equal(tmdbEvent.payload.after, null);
  assert.equal(tmdbEvent.payload.before, "");

  const exported = await callJson(app, "/api/settings/export");
  assert.equal(exported.status, 200);
  assert.doesNotMatch(JSON.stringify(exported.body), secrets);
  assert.equal(Object.hasOwn(exported.body.settings, "lookups.tmdb_api_key"), false);
  assert.equal(Object.hasOwn(exported.body.settings, "lookups.acoustid_api_key"), false);
  assert.equal(Object.hasOwn(exported.body.settings, "lookups.musicbrainz_contact"), false);

  // The clear is the explicit remove the wizard sends.
  const cleared = await patchJson(app, "/api/settings", {
    updates: [{ key: "lookups.tmdb_api_key", value: "", note: "set from /setup" }],
  });
  assert.equal(cleared.status, 200);
  assert.equal(app.core.effectiveSettings().lookups.tmdb_api_key, "");

  for (const key of ["lookups.acoustid_api_key"]) {
    const reset = await deleteJson(app, `/api/settings/${encodeURIComponent(key)}`);
    assert.equal(reset.status, 200, `reset ${key}`);
  }
});

test("a boolean, an enum, a genre list and an opaque map round-trip with metadata", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "downloads.delete_files_after_import", value: true },
      { key: "import.mode", value: "apply" },
      { key: "extra_genres", value: ["krautrock"] },
      { key: "preferred_genres", value: { metal: 4.5 } },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.deepEqual(
    [...written.body.changed].sort(),
    ["downloads.delete_files_after_import", "extra_genres", "import.mode", "preferred_genres"],
  );

  const read = await callJson(app, "/api/settings");
  assert.equal(read.status, 200);
  assert.equal(settingValue(read.body, "downloads.delete_files_after_import"), true);
  assert.equal(settingValue(read.body, "import.mode"), "apply");
  assert.deepEqual(settingValue(read.body, "extra_genres"), ["krautrock"]);
  assert.deepEqual(settingValue(read.body, "preferred_genres"), { metal: 4.5 });

  const boolean = described(read.body, "downloads.delete_files_after_import");
  assert.equal(boolean.kind, "boolean");
  assert.equal(boolean.isOverride, true);

  const mode = described(read.body, "import.mode");
  assert.equal(mode.kind, "enum");
  assert.deepEqual(mode.values, ["dry-run", "apply"]);

  const genresList = described(read.body, "extra_genres");
  assert.equal(genresList.kind, "list");
  assert.equal(genresList.itemKind, "genre");
  assert.deepEqual(genresList.value, ["krautrock"]);

  const genres = described(read.body, "preferred_genres");
  assert.equal(genres.kind, "map");
  assert.equal(genres.itemKind, "number");
  assert.equal(genres.opaque, true);
  assert.equal(genres.min, 0);
  assert.equal(genres.max, 100);

  for (const key of [
    "downloads.delete_files_after_import",
    "import.mode",
    "extra_genres",
    "preferred_genres",
  ]) {
    const reset = await deleteJson(app, `/api/settings/${encodeURIComponent(key)}`);
    assert.equal(reset.status, 200, `reset ${key}`);
  }
});

test("the Lidarr import source is a hidden music setting and the database path is refused", async () => {
  const read = await callJson(app, "/api/settings");
  assert.equal(read.status, 200);
  for (const key of [
    "library.lidarr_url",
    "library.lidarr_api_key",
    "library.lidarr_concurrency",
    "library.lidarr_max_artists",
  ]) {
    const entry = described(read.body, key);
    assert.equal(entry.scope, "music", `${key} affects music only`);
    assert.equal(entry.group, "migration", `${key} belongs to the import source`);
    assert.equal(entry.hidden, true, `${key} is edited on Scan & import, not Settings`);
  }
  assert.equal(described(read.body, "library.lidarr_api_key").writeOnly, true);
  assert.equal(
    (read.body.settings as { key: string }[]).some(
      (entry) => entry.key === "library.lidarr_db_path",
    ),
    false,
  );
  assert.equal(read.body.leafKeys.includes("library.lidarr_db_path"), false);

  const refused = await patchJson(app, "/api/settings", {
    updates: [{ key: "library.lidarr_db_path", value: "/lidarr/lidarr.db" }],
  });
  assert.equal(refused.status, 400, "the removed database path is an unknown key");
  assert.equal(refused.body.error.details[0].path, "library.lidarr_db_path");

  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "library.lidarr_url", value: "http://lidarr.lan:8686", note: "set from Scan & import" },
      { key: "library.lidarr_api_key", value: "lidarr-secret", note: "set from Scan & import" },
      { key: "library.lidarr_concurrency", value: 2, note: "set from Scan & import" },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.doesNotMatch(JSON.stringify(written.body), /lidarr-secret/);
  assert.equal(described(written.body, "library.lidarr_url").value, "http://lidarr.lan:8686");
  assert.equal(described(written.body, "library.lidarr_api_key").value, null);
  assert.equal(described(written.body, "library.lidarr_concurrency").value, 2);
  assert.equal(app.core.effectiveSettings().library.lidarr_url, "http://lidarr.lan:8686");

  for (const key of [
    "library.lidarr_url",
    "library.lidarr_api_key",
    "library.lidarr_concurrency",
  ]) {
    const reset = await deleteJson(app, `/api/settings/${encodeURIComponent(key)}`);
    assert.equal(reset.status, 200, `reset ${key}`);
  }
});

test("fingerprint and scan tuning leaves are hidden but still validated over HTTP", async () => {
  const read = await callJson(app, "/api/settings");
  assert.equal(read.status, 200);
  for (const key of [
    "library.fingerprint",
    "library.fingerprint_command",
    "library.fingerprint_timeout_ms",
    "library.fingerprint_max_per_group",
    "library.acoustid_min_score",
    "library.fingerprint_cache_days",
    "library.max_files",
    "library.read_concurrency",
    "discovery.naabu_path",
  ]) {
    const entry = described(read.body, key);
    assert.equal(entry.hidden, true, `${key} stays off the generic settings page`);
  }
  assert.equal(
    described(read.body, "library.write_metadata").hidden,
    undefined,
    "the NFO/artwork writer switch keeps its Library row",
  );

  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "library.fingerprint_command", value: "/opt/chromaprint/fpcalc" }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(described(written.body, "library.fingerprint_command").value, "/opt/chromaprint/fpcalc");
  assert.equal(app.core.effectiveSettings().library.fingerprint_command, "/opt/chromaprint/fpcalc");

  const reset = await deleteJson(app, "/api/settings/library.fingerprint_command");
  assert.equal(reset.status, 200);
  assert.equal(described(reset.body, "library.fingerprint_command").value, "fpcalc");
});

test("an out-of-range number is refused with the same 400 and error path", async () => {
  const cases: [string, number, RegExp][] = [
    ["downloads.attempts", 99, /between 1 and 50/], // config-backed bound
    ["weights.chart", -1, /between 0 and 20/], // settings-owned bound
  ];

  for (const [key, value, message] of cases) {
    const refused = await patchJson(app, "/api/settings", {
      updates: [{ key, value }],
    });
    assert.equal(refused.status, 400, `${key}=${value}`);
    assert.ok(Array.isArray(refused.body?.error?.details), `${key}: error details`);
    assert.ok(
      refused.body.error.details.some(
        (error: any) => error.path === key && message.test(error.message),
      ),
      `${key}: ${JSON.stringify(refused.body.error.details)}`,
    );
  }

  const read = await callJson(app, "/api/settings");
  assert.equal(settingValue(read.body, "downloads.attempts"), 5, "a refused batch writes nothing");
  assert.equal(settingValue(read.body, "weights.chart"), 1.5, "a refused batch writes nothing");
});
