import { test } from "node:test";
import assert from "node:assert/strict";

import {
  categoryForSettingKey,
  legacyAlias,
  pageOf,
  pagesForScope,
  tabForSettingKey,
} from "../lib/settingsCategories";

test("a setting key resolves to the task page that now holds it", () => {
  assert.deepEqual(categoryForSettingKey("media.movie.metadata.nfo"), {
    scope: "movie",
    category: "metadata",
  });
  assert.deepEqual(categoryForSettingKey("media.music.artwork.write"), {
    scope: "music",
    category: "metadata",
  });
  assert.deepEqual(categoryForSettingKey("media.music.wanted.max_per_day"), {
    scope: "music",
    category: "wanted",
  });
  assert.deepEqual(categoryForSettingKey("media.movie.quality.profile"), {
    scope: "movie",
    category: "media",
  });
  assert.deepEqual(categoryForSettingKey("discover.tv_want"), {
    scope: "tv",
    category: "wanted",
  });
  assert.deepEqual(categoryForSettingKey("library.write_metadata"), {
    scope: "shared",
    category: "media",
  });
  assert.deepEqual(categoryForSettingKey("general.timezone"), {
    scope: "shared",
    category: "server",
  });
  assert.deepEqual(categoryForSettingKey("music.write_tags"), {
    scope: "music",
    category: "metadata",
  });
});

test("key exceptions still land on their tab, not just their prefix", () => {
  assert.equal(tabForSettingKey("providers", "discover.language"), "metadata");
  assert.equal(tabForSettingKey("providers", "discover.tmdb_request_interval_ms"), "metadata");
  assert.equal(tabForSettingKey("providers", "lookups.opensubtitles_api_key"), "subtitles");
  assert.equal(tabForSettingKey("providers", "indexers.retry_count"), "indexers");
  assert.equal(tabForSettingKey("downloads", "jobs.rss_sync_enabled"), "schedule");
  assert.equal(tabForSettingKey("downloads", "import.mode"), "import");
  assert.equal(tabForSettingKey("downloads", "downloads.stall_hours"), "policy");
});

test("stored groups fold into task pages and unknown future groups keep a page", () => {
  assert.equal(pageOf("shared", "acquisition"), "downloads");
  assert.equal(pageOf("shared", "metadata"), "media");
  assert.equal(pageOf("shared", "general"), "server");
  assert.equal(pageOf("shared", "notifications"), "providers");
  assert.equal(pageOf("music", "radio"), "taste");
  assert.equal(pageOf("music", "scoring"), "wanted");
  assert.equal(pageOf("tv", "tv_want"), "wanted");
  assert.equal(pageOf("music", "music"), "metadata");
  assert.deepEqual(legacyAlias("shared", "jobs"), { category: "downloads", tab: "schedule" });
  assert.deepEqual(legacyAlias("shared", "auth"), { category: "server" });
  const future = pagesForScope("music", ["future_group"]);
  assert.equal(future.at(-1)?.id, "future_group");
});
