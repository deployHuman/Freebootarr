/** Per-type quality, naming, indexer and wanted-cap leaf specs. */

import { MEDIA_INDEXER_CATEGORIES_HELP, MEDIA_INDEXER_TIERS_HELP } from "../media-indexers.js";
import type { SettingSpecEntry } from "./spec-types.js";
import { NAMING_TOKENS_HELP, QUALITY_CUTOFF_VALUES, QUALITY_PROFILE_VALUES } from "./spec-values.js";

export const MEDIA_POLICY_SPECS: Readonly<Record<string, SettingSpecEntry>> = {
  "media.music.indexers.categories": {
    kind: "list",
    group: "media",
    scope: "music",
    itemKind: "category",
    help: MEDIA_INDEXER_CATEGORIES_HELP,
  },
  "media.music.indexers.tiers": {
    kind: "tiers",
    group: "media",
    scope: "music",
    help: MEDIA_INDEXER_TIERS_HELP,
  },
  "media.music.wanted.max_per_day": {
    kind: "integer",
    group: "wanted",
    scope: "music",
    min: 0,
    max: 1_000,
    unit: "count",
    help:
      "Music wanted items admitted per rolling 24-hour window; 0 disables the daily cap.",
  },
  "media.music.wanted.max_total": {
    kind: "integer",
    group: "wanted",
    scope: "music",
    min: 0,
    max: 10_000,
    unit: "count",
    help:
      "Active music wanted items (wanted, found or grabbed) allowed at once; ignored and " +
      "imported items do not count, and 0 disables the total cap.",
  },
  "media.music.wanted.max_per_run": {
    kind: "integer",
    group: "wanted",
    scope: "music",
    min: 0,
    max: 1_000,
    unit: "count",
    help:
      "Most new music wanted items one discovery run may add; 0 disables the per-run cap.",
  },
  "media.movie.quality.profile": {
    kind: "enum",
    group: "media",
    scope: "movie",
    values: QUALITY_PROFILE_VALUES.movie,
    help:
      "Lowest quality rung accepted when a candidate is evaluated for this media type; " +
      "any admits every recognised rung. A lower candidate is rejected with quality_not_allowed. " +
      "quality.ceiling caps the highest accepted rung.",
  },
  "media.movie.quality.ceiling": {
    kind: "enum",
    group: "media",
    scope: "movie",
    values: QUALITY_PROFILE_VALUES.movie,
    help:
      "Highest quality rung accepted when a candidate is evaluated for this media type; " +
      "any admits every recognised rung above the floor. A higher candidate is rejected " +
      "with quality_not_allowed.",
  },
  "media.movie.quality.cutoff": {
    kind: "enum",
    group: "media",
    scope: "movie",
    values: QUALITY_CUTOFF_VALUES.movie,
    help:
      "Quality rung at which upgrades stop: once the imported file is at or above it, a " +
      "higher-quality replacement is refused with cutoff_met. none leaves no quality cutoff.",
  },
  "media.movie.quality.upgrade_allowed": {
    kind: "boolean",
    group: "media",
    scope: "movie",
    help:
      "Allow a strictly better release to replace an imported file of this media type. " +
      "Off keeps every existing file; import.allow_upgrades must also be on.",
  },
  "media.movie.naming.template": {
    kind: "text",
    group: "media",
    scope: "movie",
    help: `File name template for a movie file. ${NAMING_TOKENS_HELP}`,
  },
  "media.movie.naming.folder_template": {
    kind: "text",
    group: "media",
    scope: "movie",
    allowEmpty: true,
    help: `Folder path under the library root for a movie file; blank places it at the root. ${NAMING_TOKENS_HELP}`,
  },
  "media.movie.indexers.categories": {
    kind: "list",
    group: "media",
    scope: "movie",
    itemKind: "category",
    help: MEDIA_INDEXER_CATEGORIES_HELP,
  },
  "media.movie.indexers.tiers": {
    kind: "tiers",
    group: "media",
    scope: "movie",
    help: MEDIA_INDEXER_TIERS_HELP,
  },
  "media.movie.wanted.max_per_day": {
    kind: "integer",
    group: "wanted",
    scope: "movie",
    min: 0,
    max: 1_000,
    unit: "count",
    help:
      "Movie wanted items admitted per rolling 24-hour window; 0 disables the daily cap.",
  },
  "media.movie.wanted.max_total": {
    kind: "integer",
    group: "wanted",
    scope: "movie",
    min: 0,
    max: 10_000,
    unit: "count",
    help:
      "Active movie wanted items (wanted, found or grabbed) allowed at once; ignored and " +
      "imported items do not count, and 0 disables the total cap.",
  },
  "media.movie.wanted.max_per_run": {
    kind: "integer",
    group: "wanted",
    scope: "movie",
    min: 0,
    max: 1_000,
    unit: "count",
    help:
      "Most new movie wanted items one discovery run may add; 0 disables the per-run cap.",
  },
  "media.tv.quality.profile": {
    kind: "enum",
    group: "media",
    scope: "tv",
    values: QUALITY_PROFILE_VALUES.tv,
    help:
      "Lowest quality rung accepted when a candidate is evaluated for this media type; " +
      "any admits every recognised rung. A lower candidate is rejected with quality_not_allowed. " +
      "quality.ceiling caps the highest accepted rung.",
  },
  "media.tv.quality.ceiling": {
    kind: "enum",
    group: "media",
    scope: "tv",
    values: QUALITY_PROFILE_VALUES.tv,
    help:
      "Highest quality rung accepted when a candidate is evaluated for this media type; " +
      "any admits every recognised rung above the floor. A higher candidate is rejected " +
      "with quality_not_allowed.",
  },
  "media.tv.quality.cutoff": {
    kind: "enum",
    group: "media",
    scope: "tv",
    values: QUALITY_CUTOFF_VALUES.tv,
    help:
      "Quality rung at which upgrades stop: once the imported file is at or above it, a " +
      "higher-quality replacement is refused with cutoff_met. none leaves no quality cutoff.",
  },
  "media.tv.quality.upgrade_allowed": {
    kind: "boolean",
    group: "media",
    scope: "tv",
    help:
      "Allow a strictly better release to replace an imported file of this media type. " +
      "Off keeps every existing file; import.allow_upgrades must also be on.",
  },
  "media.tv.naming.template": {
    kind: "text",
    group: "media",
    scope: "tv",
    help: `File name template for a tv file. ${NAMING_TOKENS_HELP}`,
  },
  "media.tv.naming.folder_template": {
    kind: "text",
    group: "media",
    scope: "tv",
    allowEmpty: true,
    help: `Folder path under the library root for a tv file; blank places it at the root. ${NAMING_TOKENS_HELP}`,
  },
  "media.tv.indexers.categories": {
    kind: "list",
    group: "media",
    scope: "tv",
    itemKind: "category",
    help: MEDIA_INDEXER_CATEGORIES_HELP,
  },
  "media.tv.indexers.tiers": {
    kind: "tiers",
    group: "media",
    scope: "tv",
    help: MEDIA_INDEXER_TIERS_HELP,
  },
  "media.tv.wanted.max_per_day": {
    kind: "integer",
    group: "wanted",
    scope: "tv",
    min: 0,
    max: 1_000,
    unit: "count",
    help:
      "TV wanted items admitted per rolling 24-hour window; 0 disables the daily cap.",
  },
  "media.tv.wanted.max_total": {
    kind: "integer",
    group: "wanted",
    scope: "tv",
    min: 0,
    max: 10_000,
    unit: "count",
    help:
      "Active TV wanted items (wanted, found or grabbed) allowed at once; ignored and " +
      "imported items do not count, and 0 disables the total cap.",
  },
  "media.tv.wanted.max_per_run": {
    kind: "integer",
    group: "wanted",
    scope: "tv",
    min: 0,
    max: 1_000,
    unit: "count",
    help:
      "Most new TV wanted items one discovery run may add; 0 disables the per-run cap.",
  },
};
