import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-media-scope-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;

type SettingsModule = typeof import("../src/settings.js");
type MediaModule = typeof import("../src/media/index.js");
type MigrationsModule = typeof import("../src/migrations.js");
type DbModule = typeof import("../src/db.js");

let settings: SettingsModule;
let media: MediaModule;
let migrationsmod: MigrationsModule;
let dbmod: DbModule;

before(async () => {
  dbmod = await import("../src/db.js");
  migrationsmod = await import("../src/migrations.js");
  settings = await import("../src/settings.js");
  media = await import("../src/media/index.js");
  migrationsmod.migrate();
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const ALL_TYPES = ["music", "movie", "tv"] as const;

test("every media type is on by default, in MEDIA_TYPES order", () => {
  assert.equal(media.MEDIA_SCOPE_PREFIX, "media");
  assert.deepEqual(media.enabledMediaTypes(), ALL_TYPES);
  for (const type of ALL_TYPES) {
    assert.equal(media.mediaEnabled(type), true, `${type} defaults to on`);
  }
});

test("disabling one type removes only that type and keeps the order", () => {
  const cases = [
    ["music", ["movie", "tv"]],
    ["movie", ["music", "tv"]],
    ["tv", ["music", "movie"]],
  ] as const;

  for (const [type, remaining] of cases) {
    const written = settings.writeSettings(
      [{ key: `media.${type}.enabled`, value: false }],
      "test:media",
    );
    assert.equal(written.ok, true, `${type} must be switchable`);
    assert.equal(media.mediaEnabled(type), false, `${type} reads its own row`);
    for (const other of ALL_TYPES) {
      if (other === type) continue;
      assert.equal(media.mediaEnabled(other), true, `${type} must not affect ${other}`);
    }
    assert.deepEqual(media.enabledMediaTypes(), remaining);
    assert.equal(settings.resetSetting(`media.${type}.enabled`, "test:media"), true);
  }

  assert.deepEqual(media.enabledMediaTypes(), ALL_TYPES);
});

test("all three off is an empty list, never a fallback to everything", () => {
  const written = settings.writeSettings(
    ALL_TYPES.map((type) => ({ key: `media.${type}.enabled`, value: false })),
    "test:media",
  );
  assert.equal(written.ok, true);
  assert.deepEqual(media.enabledMediaTypes(), []);
  for (const type of ALL_TYPES) {
    assert.equal(settings.resetSetting(`media.${type}.enabled`, "test:media"), true);
  }
  assert.deepEqual(media.enabledMediaTypes(), ALL_TYPES);
});

test("the declared scoped leaf wins, an undeclared one falls back to the shared leaf", () => {
  const defaults = settings.defaults();

  // Declared under the namespace: `media.<type>.enabled`.
  assert.equal(media.scopedSetting<boolean>("enabled", "movie", defaults), true);

  // Not declared under the namespace: the shared leaf still serves.
  assert.equal(media.scopedSetting<number>("min_score", "music", defaults), defaults.min_score);
  assert.equal(
    media.scopedSetting<number>("lookback_days", "tv", defaults),
    defaults.lookback_days,
  );

  // Resolution is declaration-first, not row-first: a value sitting under an
  // undeclared scoped key must not shadow the shared leaf.
  const withCopiedValue = settings.defaults();
  (withCopiedValue.media.music as unknown as Record<string, unknown>).min_score = 9.9;
  assert.equal(
    media.scopedSetting<number>("min_score", "music", withCopiedValue),
    defaults.min_score,
  );

  const switched = settings.defaults();
  switched.media.movie.enabled = false;
  assert.equal(media.scopedSetting<boolean>("enabled", "movie", switched), false);
  assert.equal(media.scopedSetting<boolean>("enabled", "tv", switched), true);
});

test("a key declared in neither place throws instead of resolving to undefined", () => {
  const defaults = settings.defaults();

  assert.throws(
    () => media.scopedSetting("min_scor", "music", defaults),
    /neither a shared setting nor declared/,
  );
  assert.throws(
    () => media.scopedSetting("media.music.enabled", "music", defaults),
    /already namespaced/,
  );
  assert.throws(() => media.scopedSetting("", "music", defaults), /non-empty dotted leaf/);
  assert.throws(
    () => media.scopedSetting("enabled", "podcast" as never, defaults),
    /media type must be one of music, movie, tv/,
  );

  // "Declared and present": a settings object with no namespace cannot resolve
  // the switch, because there is no shared `enabled` leaf to fall back to.
  const withoutNamespace = settings.defaults() as unknown as Record<string, unknown>;
  delete withoutNamespace.media;
  assert.throws(
    () => media.scopedSetting("enabled", "music", withoutNamespace as never),
    /neither a shared setting nor declared/,
  );
});

test("a per-media library root wins, and blank falls back to the shared one", () => {
  const base = settings.defaults();
  const withShared = {
    ...base,
    import: { ...base.import, library_root: "/library" },
    media: {
      ...base.media,
      music: { ...base.media.music, library_root: "/music" },
      movie: { ...base.media.movie, library_root: "   " },
    },
  };

  // Music names its own tree, so it wins.
  assert.equal(media.libraryRootFor("music", withShared), "/music");
  // Whitespace is not a path: the shared root is still the answer, and the value
  // is trimmed because a trailing space is a mount that does not exist.
  assert.equal(media.libraryRootFor("movie", withShared), "/library");
  assert.equal(media.libraryRootFor("tv", withShared), "/library");

  // Every type in one call, for a report.
  assert.deepEqual(media.libraryRoots(withShared), {
    music: "/music",
    movie: "/library",
    tv: "/library",
  });
});

test("no root anywhere is a blank answer, not a throw", () => {
  const base = settings.defaults();
  const empty = {
    ...base,
    import: { ...base.import, library_root: "" },
  };
  // A half-finished install must not turn every placement into a 500; the setup
  // check is what reports "no root yet".
  assert.equal(media.libraryRootFor("music", empty), "");
});

test("disabling a media type also disables acquisition and leaves acquire alone", () => {
  const base = settings.defaults();
  assert.equal(media.acquisitionEnabled("music", base), true);
  const disabled = structuredClone(base);
  disabled.media.music.enabled = false;
  assert.equal(media.mediaEnabled("music", disabled), false);
  assert.equal(media.acquisitionEnabled("music", disabled), false);
  assert.equal(disabled.media.music.acquire, true, "the narrower row is unchanged");
  const libraryOnly = structuredClone(base);
  libraryOnly.media.movie.acquire = false;
  assert.equal(media.acquisitionEnabled("movie", libraryOnly), false);
  assert.equal(media.acquisitionEnabled("tv", libraryOnly), true);
});

test("music auto-discovery is a separate switch from auto-download", () => {
  const base = settings.defaults();
  assert.equal(media.musicDiscoveryEnabled(base), true);

  const noDiscovery = structuredClone(base);
  noDiscovery.media.music.discover = false;
  assert.equal(media.musicDiscoveryEnabled(noDiscovery), false);
  assert.equal(media.acquisitionEnabled("music", noDiscovery), true, "auto-download stays on");

  const noAcquire = structuredClone(base);
  noAcquire.media.music.acquire = false;
  assert.equal(media.musicDiscoveryEnabled(noAcquire), true, "auto-discovery stays on");
  assert.equal(media.acquisitionEnabled("music", noAcquire), false);
});

test("quality profile, cutoff, upgrade switch and categories read their own type", () => {
  const base = settings.defaults();
  assert.equal(media.mediaQualityProfileFloor("music", base), null);
  assert.equal(media.mediaQualityCeilingRank("music", base), null);
  assert.equal(media.mediaQualityCutoffRank("music", base), null);
  assert.equal(media.mediaQualityUpgradesAllowed("music", base), true);
  assert.deepEqual(media.mediaIndexerCategories("music", base), []);
  assert.deepEqual(media.mediaIndexerTiers("music", base), []);

  const configured = structuredClone(base);
  configured.media.music.quality.profile = "lossless-16";
  configured.media.music.quality.ceiling = "lossless-24";
  configured.media.music.quality.cutoff = "lossless-24";
  configured.media.music.quality.upgrade_allowed = false;
  configured.media.music.indexers.categories = [300, 311];
  configured.media.music.indexers.tiers = [["knaben-knaben"], ["torrentleech-torrentleech"]];
  assert.equal(media.mediaQualityProfileFloor("music", configured), 4);
  assert.equal(media.mediaQualityCeilingRank("music", configured), 5);
  assert.equal(media.mediaQualityCutoffRank("music", configured), 5);
  assert.equal(media.mediaQualityUpgradesAllowed("music", configured), false);
  assert.deepEqual(media.mediaIndexerCategories("music", configured), [300, 311]);
  assert.deepEqual(media.mediaIndexerTiers("music", configured), [
    ["knaben-knaben"],
    ["torrentleech-torrentleech"],
  ]);
  assert.deepEqual(media.mediaIndexerTiers("movie", configured), []);
  assert.equal(media.mediaQualityProfileFloor("movie", configured), null);
  assert.equal(media.mediaQualityCeilingRank("movie", configured), null);
});
