/**
 * The settings *surface*: what a leaf is called, what shape it holds, its bounds
 * and its operator-facing help.
 *
 * Data plus the lookups over it. Nothing here reads the database, validates a
 * value or resolves an override — that is `resolve.ts` and the store in
 * `settings.ts`. The split exists because this was the densest module in the
 * tree: a declaration table, a resolver and a reader/writer, and each one is
 * easier to check alone.
 *
 * `DEFAULTS` keeps the distinction the single file always made: the operating
 * groups come from `config/` through `configGroups()` and are never restated
 * here, because two copies of a number drift.
 */

export type {
  MediaArtworkSettings,
  MediaMetadataLayout,
  MediaMetadataSettings,
  MediaSettings,
  MusicArtworkSettings,
  MusicMetadataSettings,
  MusicMetadataTagFields,
  ScreenCastImages,
  ScreenMetadataSettings,
} from "./specs/media-types.js";
export type { Settings } from "./specs/settings-types.js";
export type {
  SettingItemKind,
  SettingKind,
  SettingMetadata,
  SettingScope,
  SettingSpecEntry,
} from "./specs/spec-types.js";
export { SETTING_SPECS } from "./specs/table.js";
export { settingMetadata, specOf } from "./specs/metadata.js";
export {
  DEFAULTS,
  DOWNLOAD_KEYS,
  IMPORT_KEYS,
  INDEXER_KEYS,
  LOG_KEYS,
  MAX_NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_KEYS,
  RADIO_KEYS,
  SUBTITLES_KEYS,
  TOP_LEVEL_KEYS,
  WEIGHT_KEYS,
  mediaLeafPathsFor,
} from "./specs/defaults.js";
export { HELP } from "./specs/help.js";
