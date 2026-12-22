import type { MediaType } from "../domain.js";

/**
 * The one megabyte. Every field whose unit is `megabytes` is multiplied by
 * this, so a limit and the space check that guards it cannot disagree by a
 * factor of 1,024.
 */
export const BYTES_PER_MB = 1024 * 1024;

export type ConfigKind =
  | "number"
  | "boolean"
  | "enum"
  | "text"
  | "path"
  | "timezone"
  | "region"
  | "language";

/** Settings-page buckets that deliberately differ from a key's first segment. */
export const SETTINGS_GROUPS = Object.freeze({
  tmdb: "tmdb",
  discover: "discover",
  tvWant: "tv_want",
} as const);

/** The discover.* keys, named once for the specs, the routes and the tests. */
export const DISCOVER_SETTING_KEYS = Object.freeze({
  region: "discover.region",
  language: "discover.language",
  displayOriginalTitles: "discover.display_original_titles",
  tmdbRequestIntervalMs: "discover.tmdb_request_interval_ms",
  shelfSize: "discover.shelf_size",
  snapshotTtlMs: "discover.snapshot_ttl_ms",
  tvWant: "discover.tv_want",
  newSeriesDays: "discover.new_series_days",
} as const);

/**
 * The unit a numeric setting is expressed in, so a client can label the input
 * without parsing the key. It is metadata, not a conversion: the stored value
 * stays in this unit.
 */
export type SettingUnit =
  | "days"
  | "hours"
  | "minutes"
  | "seconds"
  | "milliseconds"
  | "megabytes"
  | "ratio"
  | "multiplier"
  | "count";

export interface SettingSpec<T = unknown> {
  /** The settings key, or null when the value is not operator-editable. */
  readonly key: string | null;
  readonly kind: ConfigKind;
  readonly default: T;
  readonly min?: number;
  readonly max?: number;
  readonly values?: readonly string[];
  readonly help: string;
  /**
   * Text only: the empty string is a value, not a mistake. For a setting whose
   * default is "unset", blank is the only honest default, so refusing it would
   * make the spec unsatisfiable.
   */
  readonly allowEmpty?: boolean;
  /** The unit the number is expressed in; absent for a dimensionless value. */
  readonly unit?: SettingUnit;
  /**
   * Text only: an absolute http(s) URL, or an absolute path for `"path"` (or
   * blank when `allowEmpty`), is the only accepted shape. Declared here so the
   * validator reads the same metadata the client does, rather than restating
   * the rule at each call site.
   */
  readonly format?: "url" | "path";
  /** Lists only: the fewest entries an accepted value may hold. */
  readonly minItems?: number;
  /**
   * Numbers only: a fraction is refused. Set this only where validation
   * actually rejects one — declaring it here must never make the published
   * type stricter than what `checkConfigValue` enforces.
   */
  readonly integer?: boolean;
  /**
   * A dedicated settings pane owns the editor; the generic Settings page
   * leaves the leaf out while the key stays a normal validated override.
   */
  readonly hidden?: true;
  /** The one media type this leaf affects; absent means shared. */
  readonly scope?: MediaType;
  /**
   * The settings-page bucket when it differs from the key's first segment.
   * Used when one historical key prefix no longer describes every consumer.
   */
  readonly group?: string;
}

/** Attach the media scope to a config leaf without restating its value. */
export const scopedTo = <T extends SettingSpec>(scope: MediaType, spec: T): T => ({
  ...spec,
  scope,
});

export const inGroup = <T extends SettingSpec>(group: string, spec: T): T => ({
  ...spec,
  group,
});

/** A leaf reachable through the API/CLI but left out of the generic Settings page. */
export const hiddenFromSettings = <T extends SettingSpec>(spec: T): T => ({
  ...spec,
  hidden: true,
});

export const num = (
  key: string | null,
  value: number,
  min: number,
  max: number,
  help: string,
  unit?: SettingUnit,
  integer = false,
): SettingSpec<number> => ({
  key,
  kind: "number",
  default: value,
  min,
  max,
  help,
  ...(unit === undefined ? {} : { unit }),
  ...(integer ? { integer: true } : {}),
});

export const bool = (key: string | null, value: boolean, help: string): SettingSpec<boolean> => ({
  key,
  kind: "boolean",
  default: value,
  help,
});

export const en = <T extends string>(
  key: string,
  value: T,
  values: readonly T[],
  help: string,
): SettingSpec<T> => ({ key, kind: "enum", default: value, values, help });

/** An IANA zone name. A client renders a picker, not a text box. */
export const zoneOf = (key: string, value: string, help: string): SettingSpec<string> => ({
  key,
  kind: "timezone",
  default: value,
  help,
});

/** An ISO 3166-1 alpha-2 region. A client renders the published region list. */
export const regionOf = (
  key: string,
  value: string,
  help: string,
  allowEmpty = false,
): SettingSpec<string> => ({
  key,
  kind: "region",
  default: value,
  help,
  ...(allowEmpty ? { allowEmpty: true } : {}),
});

/** A canonical TMDB language tag. A client renders the published tag list. */
export const languageOf = (key: string, value: string, help: string): SettingSpec<string> => ({
  key,
  kind: "language",
  default: value,
  help,
});

export const textOf = (
  key: string | null,
  value: string,
  help: string,
  allowEmpty = false,
): SettingSpec<string> => ({
  key,
  kind: "text",
  default: value,
  help,
  ...(allowEmpty ? { allowEmpty: true } : {}),
});

/** A directory path. A client renders the folder browser, not a bare text box. */
export const pathOf = (
  key: string | null,
  value: string,
  help: string,
  allowEmpty = false,
): SettingSpec<string> => ({
  key,
  kind: "path",
  default: value,
  help,
  ...(allowEmpty ? { allowEmpty: true } : {}),
});
