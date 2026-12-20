/**
 * Resolution: a sparse override map turned into the whole settings object, and
 * the validation that refuses a value before it is stored.
 *
 * The rule this module exists to enforce is in the file's old header and is worth
 * keeping in front of a reader: **a settings row exists only while the value
 * differs from the code default**, so an improved default reaches an existing
 * install on upgrade. `resolve()` overlays the rows on `DEFAULTS`; `isDefault()`
 * is what lets a write delete a row instead of storing a copy of the default.
 *
 * `preferred_genres` and `radio.station_labels` are deliberately opaque single
 * values: writing one genre must replace the whole map, never merge into it, or
 * a single override wipes the other genre multipliers. That is why
 * `isOpaqueLeaf` exists and why `setPath` refuses to descend into one.
 *
 * The whole resolved object is validated before anything is written, so an
 * invalid update can never leave a half-applied settings table behind.
 */

import { checkConfigValue, configSpecForKey } from "../config/index.js";
import {
  INVALID_LANGUAGE_MESSAGE,
  INVALID_REGION_MESSAGE,
  isValidLanguageTag,
  isValidRegion,
} from "../locales.js";
import { isValidTimeZone } from "../time.js";
import { MEDIA_TYPES, isMediaType, type MediaType } from "../domain.js";
import { CATEGORY_TREE } from "../indexers/categories.js";
// The id and genre shapes live in `taste/` and are imported, not restated: the
// picker that produces a value and the validator that accepts it must agree on
// one pattern.
import { normaliseGenre } from "../taste/index.js";
import { parseRadioStationRef } from "../radio/refs.js";
import {
  DEFAULTS,
  DOWNLOAD_KEYS,
  IMPORT_KEYS,
  INDEXER_KEYS,
  LOG_KEYS,
  MAX_NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_KEYS,
  RADIO_KEYS,
  SETTING_SPECS,
  SUBTITLES_KEYS,
  TOP_LEVEL_KEYS,
  WEIGHT_KEYS,
  mediaLeafPathsFor,
  specOf,
  type Settings,
} from "./specs.js";
import {
  MEDIA_INDEXER_CATEGORIES_LEAF,
  MEDIA_INDEXER_TIERS_LEAF,
  mediaTiersProblems,
} from "./media-indexers.js";
import { isRecord } from "../json.js";

export type OverrideValue = unknown;

export interface ValidationError {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: ValidationError[] };

/**
 * Structural equality: object key order is irrelevant, array order is not.
 * Settings values are JSON-shaped, so this is all the comparison needed.
 */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every(
      (key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]),
    );
  }
  return false;
}

/** A map replaced whole; the spec's `opaque` flag is the one declaration. */
function isOpaqueLeaf(name: string): boolean {
  return SETTING_SPECS[name]?.opaque === true;
}

function collectLeaves(value: unknown, prefix: string, out: string[]): void {
  if (prefix.length > 0 && isOpaqueLeaf(prefix)) {
    out.push(prefix);
    return;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      collectLeaves(child, prefix.length > 0 ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  out.push(prefix);
}

const LEAF_KEYS: readonly string[] = (() => {
  const keys: string[] = [];
  collectLeaves(DEFAULTS, "", keys);
  return keys;
})();

export const LEAF_SET: ReadonlySet<string> = new Set(LEAF_KEYS);

export function defaults(): Settings {
  return structuredClone(DEFAULTS);
}

export function leafKeys(): string[] {
  return [...LEAF_KEYS];
}

export function getPath(obj: unknown, dotted: string): unknown {
  if (dotted.length === 0) return undefined;
  let cursor: unknown = obj;
  for (const part of dotted.split(".")) {
    if (!isRecord(cursor)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function setPath(target: Record<string, unknown>, dotted: string, value: unknown): void {
  const parts = dotted.split(".");
  const leaf = parts[parts.length - 1];
  if (leaf === undefined) return;
  let cursor: Record<string, unknown> = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const name = parts[index];
    if (name === undefined) return;
    const next = cursor[name];
    // A caller-supplied override must never reshape the tree.
    if (!isRecord(next)) return;
    cursor = next;
  }
  cursor[leaf] = value;
}

export function resolve(overrides: Map<string, OverrideValue>): Settings {
  const resolved = defaults();
  for (const [key, value] of overrides) {
    // A stale row from an older schema is ignored rather than breaking reads.
    if (!LEAF_SET.has(key)) continue;
    setPath(resolved as unknown as Record<string, unknown>, key, value);
  }
  return resolved;
}

/** Structural equality, so a reordered map is still the default map. */
export function isDefault(key: string, value: OverrideValue): boolean {
  if (!LEAF_SET.has(key)) return false;
  return deepEqual(value, getPath(DEFAULTS, key));
}

/**
 * A finite number inside the published bounds. Two bounds keep the "between"
 * wording the tests assert; a lone minimum keeps "at least", which the radio
 * play floor has always used.
 */

function checkNumber(
  value: unknown,
  path: string,
  min: number | null,
  max: number | null,
  integer: boolean,
  errors: ValidationError[],
): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push({ path, message: "must be a finite number" });
    return;
  }
  if (integer && !Number.isInteger(value)) {
    errors.push({ path, message: `must be a whole number (got ${value})` });
    return;
  }
  if (min !== null && max !== null) {
    if (value < min || value > max) {
      errors.push({ path, message: `must be between ${min} and ${max} (got ${value})` });
    }
    return;
  }
  if (min !== null && value < min) {
    errors.push({ path, message: `must be at least ${min} (got ${value})` });
  }
  if (max !== null && value > max) {
    errors.push({ path, message: `must be at most ${max} (got ${value})` });
  }
}

/**
 * Validate one scalar leaf against the metadata `describeSettings()` publishes,
 * so a published bound and an enforced bound cannot drift. Text delegates to
 * `config/` ("blank means unset" lives there); lists and maps have shape-aware
 * validators beside this one and must not be squeezed through a scalar check.
 */
function validateSetting(key: string, value: unknown, errors: ValidationError[]): void {
  const metadata = specOf(key);
  switch (metadata.kind) {
    case "number":
    case "integer":
      checkNumber(value, key, metadata.min, metadata.max, metadata.kind === "integer", errors);
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        errors.push({ path: key, message: "must be true or false" });
      }
      return;
    case "enum":
      if (typeof value !== "string" || !(metadata.values ?? []).includes(value)) {
        errors.push({
          path: key,
          message: `must be one of ${(metadata.values ?? []).join(", ")}`,
        });
      }
      return;
    case "timezone":
      // A zone is validated by the runtime that will format with it, regardless of
      // where the leaf is declared. It used to defer to `checkConfigValue`, which
      // only knows *config* keys, so a settings-owned zone could never validate.
      if (typeof value !== "string" || !isValidTimeZone(value)) {
        errors.push({ path: key, message: "must be an IANA time zone name this server can format" });
      }
      return;
    case "region":
      if (typeof value !== "string") {
        errors.push({ path: key, message: INVALID_REGION_MESSAGE });
        return;
      }
      if (value.length === 0 && metadata.allowEmpty) return;
      if (!isValidRegion(value)) errors.push({ path: key, message: INVALID_REGION_MESSAGE });
      return;
    case "language":
      if (typeof value !== "string") {
        errors.push({ path: key, message: INVALID_LANGUAGE_MESSAGE });
        return;
      }
      if (value.length === 0 && metadata.allowEmpty) return;
      if (!isValidLanguageTag(value)) errors.push({ path: key, message: INVALID_LANGUAGE_MESSAGE });
      return;
    case "text":
    case "path": {
      if (typeof value !== "string") {
        errors.push({ path: key, message: "must be a string" });
        return;
      }
      // `checkConfigValue` is the authority only for a **config-owned** leaf; it
      // answers "not a known setting" for everything else, which made every
      // settings-owned text leaf unwritable — the per-media library root found
      // this. A settings-owned text leaf gets the one rule its metadata carries.
      if (configSpecForKey(key) !== null) {
        const verdict = checkConfigValue(key, value);
        if (!verdict.ok) errors.push({ path: key, message: verdict.message });
        return;
      }
      if (value.trim().length === 0 && metadata.allowEmpty !== true) {
        errors.push({ path: key, message: "must be a non-empty string" });
      }
      if (metadata.format === "url" && value.trim().length > 0) {
        let parsed: URL | null = null;
        try {
          parsed = new URL(value.trim());
        } catch {
          parsed = null;
        }
        if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
          errors.push({
            path: key,
            message: "must be an absolute http or https URL, or blank for the default",
          });
        }
      }
      if (metadata.format === "path" && value.trim().length > 0) {
        if (!value.trim().startsWith("/")) {
          errors.push({ path: key, message: "must be an absolute path, or blank for the default" });
        }
      }
      return;
    }
    case "list":
    case "map":
    case "tiers":
      throw new TypeError(`${key} is a ${metadata.kind}; validate it by shape`);
    default: {
      const exhaustive: never = metadata.kind;
      throw new TypeError(`${key} has a setting kind with no validator: ${String(exhaustive)}`);
    }
  }
}

function validateWeights(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "weights", message: "must be an object of numbers" });
    return;
  }
  for (const key of Object.keys(value)) {
    if (!WEIGHT_KEYS.includes(key)) {
      errors.push({ path: `weights.${key}`, message: "unknown weight component" });
    }
  }
  for (const key of WEIGHT_KEYS) {
    const path = `weights.${key}`;
    if (!(key in value)) {
      errors.push({ path, message: "is required" });
      continue;
    }
    validateSetting(path, value[key], errors);
  }
}

/** A map of numbers bounded per value, e.g. the genre multipliers. */
function validateNumberMap(name: string, value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: name, message: "must be an object of numbers" });
    return;
  }
  const { min, max } = specOf(name);
  for (const [entry, amount] of Object.entries(value)) {
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      errors.push({ path: name, message: `${entry} must be a finite number` });
      continue;
    }
    if (min !== null && max !== null && (amount < min || amount > max)) {
      errors.push({
        path: name,
        message: `${entry} must be between ${min} and ${max} (got ${amount})`,
      });
    } else if (min !== null && amount < min) {
      errors.push({ path: name, message: `${entry} must be at least ${min} (got ${amount})` });
    } else if (max !== null && amount > max) {
      errors.push({ path: name, message: `${entry} must be at most ${max} (got ${amount})` });
    }
  }
}

function validateStationLabels(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "radio.station_labels", message: "must be an object of strings" });
    return;
  }
  for (const [entry, label] of Object.entries(value)) {
    if (parseRadioStationRef(entry) === null) {
      errors.push({
        path: "radio.station_labels",
        message: `${entry} must be a source-qualified station reference`,
      });
    }
    if (typeof label !== "string") {
      errors.push({ path: "radio.station_labels", message: `${entry} must be a string` });
    }
  }
}

function validateStations(value: unknown, errors: ValidationError[]): void {
  if (!Array.isArray(value)) {
    errors.push({ path: "radio.stations", message: "must be an array" });
    return;
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || parseRadioStationRef(entry) === null) {
      errors.push({
        path: "radio.stations",
        message: `entry ${index} must be a source-qualified station reference`,
      });
      continue;
    }
    if (seen.has(entry)) {
      errors.push({ path: "radio.stations", message: `duplicate station ${entry}` });
    }
    seen.add(entry);
  }
}

/**
 * An extra or excluded genre list. Names are stored canonical, so an
 * un-normalised entry is refused rather than silently rewritten: the caller
 * owns normalisation (`normaliseGenre`), and a value the store quietly changed
 * would not match what the person clicked.
 */
function validateGenreList(name: string, value: unknown, errors: ValidationError[]): string[] {
  if (!Array.isArray(value)) {
    errors.push({ path: name, message: "must be an array of genre names" });
    return [];
  }
  const seen = new Set<string>();
  const genres: string[] = [];
  for (const [index, entry] of value.entries()) {
    const genre = normaliseGenre(entry);
    if (genre.length === 0) {
      errors.push({ path: name, message: `entry ${index} must be a non-empty genre name` });
      continue;
    }
    if (genre !== entry) {
      errors.push({
        path: name,
        message: `entry ${index} must be lowercase, trimmed and single-spaced ("${genre}")`,
      });
      continue;
    }
    if (seen.has(genre)) {
      errors.push({ path: name, message: `duplicate genre ${genre}` });
      continue;
    }
    seen.add(genre);
    genres.push(genre);
  }
  return genres;
}

function validateRadio(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "radio", message: "must be an object" });
    return;
  }
  for (const key of Object.keys(value)) {
    if (!RADIO_KEYS.includes(key)) {
      errors.push({ path: `radio.${key}`, message: "unknown setting" });
    }
  }
  for (const key of RADIO_KEYS) {
    if (!(key in value)) errors.push({ path: `radio.${key}`, message: "is required" });
  }
  if ("stations" in value) validateStations(value.stations, errors);
  if ("station_labels" in value) validateStationLabels(value.station_labels, errors);
  if ("country" in value) validateSetting("radio.country", value.country, errors);
  if ("language" in value) validateSetting("radio.language", value.language, errors);
  if ("min_plays" in value) validateSetting("radio.min_plays", value.min_plays, errors);
}

/**
 * One absolute http(s) URL, or the exact empty string. "Blank is off" is the
 * published `allowEmpty`, and anything that is neither blank nor a URL would
 * only fail later inside the HTTP client — where the operator would see a job
 * failure instead of a refused save.
 */
function validateWebhookUrl(value: unknown, errors: ValidationError[]): void {
  if (typeof value !== "string") {
    errors.push({ path: "notifications.webhook_url", message: "must be a string" });
    return;
  }
  if (value.trim().length === 0) return;
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    errors.push({
      path: "notifications.webhook_url",
      message: "must be an absolute http or https URL, or blank to switch delivery off",
    });
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    errors.push({
      path: "notifications.webhook_url",
      message: "must be an absolute http or https URL, or blank to switch delivery off",
    });
  }
}

/**
 * Event types are the stream's open vocabulary, so this checks shape and
 * uniqueness, not membership: a subscription to a type nothing emits yet is
 * legitimate, and closing the list here would be a second, drifting home for
 * what `appendEvent` accepts.
 */
function validateNotificationEvents(value: unknown, errors: ValidationError[]): void {
  const path = "notifications.events";
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of event types" });
    return;
  }
  if (value.length > MAX_NOTIFICATION_EVENT_TYPES) {
    errors.push({ path, message: `must hold at most ${MAX_NOTIFICATION_EVENT_TYPES} event types` });
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (
      typeof entry !== "string" ||
      entry.trim().length === 0 ||
      entry !== entry.trim() ||
      !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(entry)
    ) {
      errors.push({
        path,
        message: `entry ${index} must be a lowercase event type such as job.failed`,
      });
      continue;
    }
    if (seen.has(entry)) {
      errors.push({ path, message: `duplicate event type ${entry}` });
      continue;
    }
    seen.add(entry);
  }
}

function validateNotifications(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("notifications", value, NOTIFICATION_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  if ("webhook_url" in settings) validateWebhookUrl(settings.webhook_url, errors);
  if ("events" in settings) validateNotificationEvents(settings.events, errors);
}

function validateSubtitleProviders(value: unknown, errors: ValidationError[]): void {
  const path = "subtitles.providers";
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of provider ids" });
    return;
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || !/^[a-z0-9][a-z0-9_-]{0,49}$/.test(entry)) {
      errors.push({
        path,
        message: `entry ${index} must be a lowercase provider id such as opensubtitles`,
      });
      continue;
    }
    if (seen.has(entry)) errors.push({ path, message: `duplicate provider ${entry}` });
    seen.add(entry);
  }
}

function validateSubtitleLanguages(value: unknown, errors: ValidationError[]): void {
  const path = "subtitles.languages";
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of language tags" });
    return;
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || !isValidLanguageTag(entry)) {
      errors.push({
        path,
        message: `entry ${index} ${INVALID_LANGUAGE_MESSAGE}`,
      });
      continue;
    }
    if (seen.has(entry)) errors.push({ path, message: `duplicate language ${entry}` });
    seen.add(entry);
  }
}

function validateSubtitles(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("subtitles", value, SUBTITLES_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of SUBTITLES_KEYS) {
    if (!(key in settings)) continue;
    if (key === "providers") {
      validateSubtitleProviders(settings[key], errors);
      continue;
    }
    if (key === "languages") {
      validateSubtitleLanguages(settings[key], errors);
      continue;
    }
    validateSetting(`subtitles.${key}`, settings[key], errors);
  }
}

function validateShape(
  name: string,
  value: unknown,
  keys: readonly string[],
  errors: ValidationError[],
): boolean {
  if (!isRecord(value)) {
    errors.push({ path: name, message: "must be an object" });
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) errors.push({ path: `${name}.${key}`, message: "unknown setting" });
  }
  for (const key of keys) {
    if (!(key in value)) errors.push({ path: `${name}.${key}`, message: "is required" });
  }
  return true;
}

const GENERAL_KEYS: readonly string[] = Object.keys(DEFAULTS.general);

const LOOKUP_KEYS: readonly string[] = Object.keys(DEFAULTS.lookups);

/**
 * The lookup credentials and addresses are flat, settings-owned leaves. They
 * had no validator at all, which let a number be stored where a key belongs;
 * each leaf's own spec now answers for its shape and format.
 */
function validateLookups(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("lookups", value, LOOKUP_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of LOOKUP_KEYS) {
    if (!(key in settings)) continue;
    validateSetting(`lookups.${key}`, settings[key], errors);
  }
}

const SEARCH_KEYS: readonly string[] = Object.keys(DEFAULTS.search);

const AUTH_KEYS: readonly string[] = Object.keys(DEFAULTS.auth);

const METRICS_KEYS: readonly string[] = Object.keys(DEFAULTS.metrics);

const ACQUISITION_KEYS: readonly string[] = ["require_approval", "grab_limit", "grab_window_minutes"];
const ACQUISITION_AUTO_KEYS: readonly string[] = Object.keys(DEFAULTS.acquisition.auto);

const JOB_KEYS: readonly string[] = Object.keys(DEFAULTS.jobs);

const RECOVERY_KEYS: readonly string[] = Object.keys(DEFAULTS.recovery);

const EVENTS_KEYS: readonly string[] = Object.keys(DEFAULTS.events);

const PLAYLISTS_KEYS: readonly string[] = Object.keys(DEFAULTS.playlists);

/**
 * General is text and delegates its shape to `config/`, like search and auth.
 * The base URL is allowed to be empty: "not configured" is the honest default
 * for a value a deployment must fill in.
 */
function validateGeneral(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("general", value, GENERAL_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`general.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `general.${key}`, message: verdict.message });
  }
}

/**
 * Search has bounds in `config/` already, so this delegates rather than
 * restating them. A validator that repeats a range is a second home for it, and
 * the one that wins is whichever the reader did not open.
 */
function validateSearch(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("search", value, SEARCH_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`search.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `search.${key}`, message: verdict.message });
  }
}

/**
 * Auth joins search in delegating its bounds to `config/`. The switch is a
 * boolean and the coalesce window is a number with a range; both already exist
 * once, and a second copy of a range is a second answer to the same question.
 */
function validateAuth(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("auth", value, AUTH_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`auth.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `auth.${key}`, message: verdict.message });
  }
}

/** Discovery's caps, backend choice and naabu bounds; all declared in `config/`. */
function validateDiscovery(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "discovery", message: "must be an object" });
    return;
  }
  for (const [key, candidate] of Object.entries(value)) {
    const verdict = checkConfigValue(`discovery.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `discovery.${key}`, message: verdict.message });
  }
}

/** Screen discovery shelves and the TV Want default; bounds live in `config/`. */
function validateDiscover(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "discover", message: "must be an object" });
    return;
  }
  for (const [key, candidate] of Object.entries(value)) {
    const verdict = checkConfigValue(`discover.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `discover.${key}`, message: verdict.message });
  }
}

/** Recovery's retention; the bound lives in `config/` beside the default. */
function validateRecovery(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("recovery", value, RECOVERY_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`recovery.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `recovery.${key}`, message: verdict.message });
  }
}

/** Event retention: one config-bounded day count, edited on the Event log pane. */
function validateEvents(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("events", value, EVENTS_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`events.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `events.${key}`, message: verdict.message });
  }
}

/** Playlists: names and switches are plain leaves; the bounds live in `config/`. */
function validatePlaylists(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("playlists", value, PLAYLISTS_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`playlists.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `playlists.${key}`, message: verdict.message });
  }
}

/** Metrics is one boolean; its bound lives in `config/` like auth's. */
function validateMetrics(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("metrics", value, METRICS_KEYS, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`metrics.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `metrics.${key}`, message: verdict.message });
  }
}

/**
 * The grab guard's switch, limit and window are config-bounded; the automatic
 * acquisition bounds live in `SETTING_SPECS` under `acquisition.auto.*`.
 */
function validateAcquisition(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "acquisition", message: "must be an object" });
    return;
  }
  const allowed = new Set([...ACQUISITION_KEYS, "auto"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push({ path: `acquisition.${key}`, message: "unknown setting" });
  }
  for (const key of ACQUISITION_KEYS) {
    if (!(key in value)) {
      errors.push({ path: `acquisition.${key}`, message: "is required" });
      continue;
    }
    const verdict = checkConfigValue(`acquisition.${key}`, value[key]);
    if (!verdict.ok) errors.push({ path: `acquisition.${key}`, message: verdict.message });
  }
  if (!("auto" in value)) {
    errors.push({ path: "acquisition.auto", message: "is required" });
    return;
  }
  const auto = value.auto;
  if (!isRecord(auto)) {
    errors.push({ path: "acquisition.auto", message: "must be an object" });
    return;
  }
  for (const key of Object.keys(auto)) {
    if (!ACQUISITION_AUTO_KEYS.includes(key)) {
      errors.push({ path: `acquisition.auto.${key}`, message: "unknown setting" });
    }
  }
  for (const key of ACQUISITION_AUTO_KEYS) {
    if (!(key in auto)) {
      errors.push({ path: `acquisition.auto.${key}`, message: "is required" });
      continue;
    }
    validateSetting(`acquisition.auto.${key}`, auto[key], errors);
  }
}

/**
 * The generated job leaves. The shape is the registry's, not a literal here;
 * each leaf validates through the metadata `config/` generated for it.
 */
function validateJobs(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("jobs", value, JOB_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of JOB_KEYS) {
    if (key in settings) validateSetting(`jobs.${key}`, settings[key], errors);
  }
}

const MEDIA_LEAVES_BY_TYPE: Readonly<Record<MediaType, ReadonlySet<string>>> = {
  music: new Set(mediaLeafPathsFor("music")),
  movie: new Set(mediaLeafPathsFor("movie")),
  tv: new Set(mediaLeafPathsFor("tv")),
};
const CANONICAL_CATEGORY_IDS: ReadonlySet<number> = new Set(CATEGORY_TREE.map((node) => node.id));

function mediaLeafPaths(value: unknown, prefix = "", out: string[] = []): string[] {
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      mediaLeafPaths(child, prefix.length === 0 ? key : `${prefix}.${key}`, out);
    }
    return out;
  }
  if (prefix.length > 0) out.push(prefix);
  return out;
}

function validateMediaCategories(path: string, value: unknown, errors: ValidationError[]): void {
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of canonical category ids" });
    return;
  }
  const seen = new Set<number>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "number" || !Number.isInteger(entry) || entry < 0) {
      errors.push({ path, message: `entry ${index} must be a non-negative integer category id` });
      continue;
    }
    if (!CANONICAL_CATEGORY_IDS.has(entry)) {
      errors.push({ path, message: `entry ${index} (${entry}) is not a canonical category id` });
      continue;
    }
    if (seen.has(entry)) {
      errors.push({ path, message: `duplicate category ${entry}` });
      continue;
    }
    seen.add(entry);
  }
}

/**
 * The media namespace is one prefix with one declared leaf set per type. A
 * type this build does not know is refused by name rather than ignored: a row
 * under `media.podcast.` would otherwise be written and never read, which is
 * the silent hole a namespace is supposed to close. Each declared leaf goes
 * through `validateSetting`, so its rule has one home in `SETTING_SPECS`.
 */
function validateMedia(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "media", message: "must be an object keyed by media type" });
    return;
  }
  for (const type of Object.keys(value)) {
    if (!isMediaType(type)) {
      errors.push({
        path: `media.${type}`,
        message: `unknown media type "${type}"; expected one of ${MEDIA_TYPES.join(", ")}`,
      });
    }
  }
  for (const type of MEDIA_TYPES) {
    const path = `media.${type}`;
    if (!(type in value)) {
      errors.push({ path, message: "is required" });
      continue;
    }
    const block = value[type];
    if (!isRecord(block)) {
      errors.push({ path, message: "must be an object" });
      continue;
    }
    const allowedLeaves = MEDIA_LEAVES_BY_TYPE[type] ?? new Set<string>();
    for (const leaf of mediaLeafPaths(block)) {
      if (!allowedLeaves.has(leaf)) {
        errors.push({ path: `${path}.${leaf}`, message: "unknown setting" });
      }
    }
    for (const leaf of allowedLeaves) {
      const candidate = getPath(block, leaf);
      if (candidate === undefined) {
        errors.push({ path: `${path}.${leaf}`, message: "is required" });
        continue;
      }
      if (leaf === MEDIA_INDEXER_CATEGORIES_LEAF) {
        validateMediaCategories(`${path}.${leaf}`, candidate, errors);
        continue;
      }
      if (leaf === MEDIA_INDEXER_TIERS_LEAF) {
        for (const message of mediaTiersProblems(candidate)) {
          errors.push({ path: `${path}.${leaf}`, message });
        }
        continue;
      }
      validateSetting(`${path}.${leaf}`, candidate, errors);
    }
  }
}

function validateIndexers(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("indexers", value, INDEXER_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of INDEXER_KEYS) {
    if (!(key in settings)) continue;
    validateSetting(`indexers.${key}`, settings[key], errors);
  }
}

function validateDownloads(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("downloads", value, DOWNLOAD_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of DOWNLOAD_KEYS) {
    if (!(key in settings)) continue;
    validateSetting(`downloads.${key}`, settings[key], errors);
  }
  const stall = settings.stall_hours;
  const fail = settings.fail_hours;
  // A stall window longer than the fail window can never act.
  if (typeof stall === "number" && typeof fail === "number" && stall >= fail) {
    errors.push({
      path: "downloads.fail_hours",
      message: "must be greater than downloads.stall_hours, or a stall could never fail",
    });
  }
}

function validateImport(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("import", value, IMPORT_KEYS, errors)) return;
  // The roots read "blank means unset" from `config/`; every other leaf reads
  // its own metadata. A second answer here would disagree the day the rule
  // changes.
  const settings = value as Record<string, unknown>;
  for (const key of IMPORT_KEYS) {
    if (!(key in settings)) continue;
    validateSetting(`import.${key}`, settings[key], errors);
  }
}

function validateLogs(value: unknown, errors: ValidationError[]): void {
  if (!validateShape("logs", value, LOG_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of LOG_KEYS) {
    if (!(key in settings)) continue;
    validateSetting(`logs.${key}`, settings[key], errors);
  }
}

export function validate(value: unknown): ValidationResult {
  if (!isRecord(value)) {
    return { ok: false, errors: [{ path: "settings", message: "must be an object" }] };
  }

  const errors: ValidationError[] = [];

  for (const key of TOP_LEVEL_KEYS) {
    if (!(key in value)) errors.push({ path: key, message: "is required" });
  }
  for (const key of Object.keys(value)) {
    if (!TOP_LEVEL_KEYS.includes(key)) {
      errors.push({ path: key, message: "unknown setting" });
    }
  }

  if ("weights" in value) validateWeights(value.weights, errors);
  if ("min_score" in value) validateSetting("min_score", value.min_score, errors);
  if ("lookback_days" in value) {
    validateSetting("lookback_days", value.lookback_days, errors);
  }
  if ("max_subjects" in value) {
    validateSetting("max_subjects", value.max_subjects, errors);
  }
  if ("preferred_genres" in value) {
    validateNumberMap("preferred_genres", value.preferred_genres, errors);
  }

  const extraGenres =
    "extra_genres" in value ? validateGenreList("extra_genres", value.extra_genres, errors) : [];
  const excludeGenres =
    "exclude_genres" in value
      ? validateGenreList("exclude_genres", value.exclude_genres, errors)
      : [];
  const excludedGenres = new Set(excludeGenres);
  for (const genre of extraGenres) {
    if (excludedGenres.has(genre)) {
      errors.push({ path: "exclude_genres", message: `${genre} is also an extra genre` });
    }
  }

  if ("genre_top_n" in value) {
    validateSetting("genre_top_n", value.genre_top_n, errors);
  }

  if ("general" in value) validateGeneral(value.general, errors);
  if ("lookups" in value) validateLookups(value.lookups, errors);
  if ("jobs" in value) validateJobs(value.jobs, errors);
  if ("radio" in value) validateRadio(value.radio, errors);
  if ("notifications" in value) validateNotifications(value.notifications, errors);
  if ("subtitles" in value) validateSubtitles(value.subtitles, errors);
  if ("indexers" in value) validateIndexers(value.indexers, errors);
  if ("downloads" in value) validateDownloads(value.downloads, errors);
  if ("import" in value) validateImport(value.import, errors);
  if ("logs" in value) validateLogs(value.logs, errors);
  if ("recovery" in value) validateRecovery(value.recovery, errors);
  if ("events" in value) validateEvents(value.events, errors);
  if ("playlists" in value) validatePlaylists(value.playlists, errors);
  if ("search" in value) validateSearch(value.search, errors);
  if ("auth" in value) validateAuth(value.auth, errors);
  if ("metrics" in value) validateMetrics(value.metrics, errors);
  if ("acquisition" in value) validateAcquisition(value.acquisition, errors);
  if ("discovery" in value) validateDiscovery(value.discovery, errors);
  if ("discover" in value) validateDiscover(value.discover, errors);
  if ("media" in value) validateMedia(value.media, errors);

  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors };
}

export function applyUpdates(
  current: Map<string, OverrideValue>,
  updates: { key: string; value: OverrideValue }[],
):
  | { ok: true; overrides: Map<string, OverrideValue>; resolved: Settings }
  | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  const overrides = new Map(current);

  for (const update of updates) {
    if (typeof update?.key !== "string" || !LEAF_SET.has(update.key)) {
      errors.push({
        path: typeof update?.key === "string" ? update.key : String(update?.key),
        message: "unknown setting key",
      });
      continue;
    }
    if (isDefault(update.key, update.value)) overrides.delete(update.key);
    else overrides.set(update.key, update.value);
  }

  if (errors.length > 0) return { ok: false, errors };

  const resolved = resolve(overrides);
  const result = validate(resolved);
  if (!result.ok) return { ok: false, errors: result.errors };
  return { ok: true, overrides, resolved };
}
