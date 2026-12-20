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
 * The per-domain validators live in `settings/validate/`; this module owns the
 * resolver, the kind switch `validateSetting()` and the coordinator that runs
 * each domain's validator in one pass.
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
import { DEFAULTS, SETTING_SPECS, TOP_LEVEL_KEYS, specOf, type Settings } from "./specs.js";
import { isRecord } from "../json.js";
import type {
  ValidationContext,
  ValidationError,
  ValidationResult,
} from "./validate/types.js";
import { validateGenreList, validateNumberMap, validateWeights } from "./validate/collections.js";
import {
  validateAuth,
  validateDiscover,
  validateDiscovery,
  validateEvents,
  validateGeneral,
  validateMetrics,
  validatePlaylists,
  validateRecovery,
  validateSearch,
} from "./validate/config-domains.js";
import { validateMedia } from "./validate/media.js";
import { validateNotifications } from "./validate/notifications.js";
import { validateRadio } from "./validate/radio.js";
import {
  validateAcquisition,
  validateDownloads,
  validateImport,
  validateIndexers,
  validateJobs,
  validateLogs,
  validateLookups,
} from "./validate/settings-domains.js";
import { validateSubtitles } from "./validate/subtitles.js";

export type { ValidationError, ValidationResult } from "./validate/types.js";

export type OverrideValue = unknown;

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

export function validate(value: unknown): ValidationResult {
  if (!isRecord(value)) {
    return { ok: false, errors: [{ path: "settings", message: "must be an object" }] };
  }

  const errors: ValidationError[] = [];
  const context: ValidationContext = { validateSetting, getPath };

  for (const key of TOP_LEVEL_KEYS) {
    if (!(key in value)) errors.push({ path: key, message: "is required" });
  }
  for (const key of Object.keys(value)) {
    if (!TOP_LEVEL_KEYS.includes(key)) {
      errors.push({ path: key, message: "unknown setting" });
    }
  }

  if ("weights" in value) validateWeights(value.weights, errors, context);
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
  if ("lookups" in value) validateLookups(value.lookups, errors, context);
  if ("jobs" in value) validateJobs(value.jobs, errors, context);
  if ("radio" in value) validateRadio(value.radio, errors, context);
  if ("notifications" in value) validateNotifications(value.notifications, errors);
  if ("subtitles" in value) validateSubtitles(value.subtitles, errors, context);
  if ("indexers" in value) validateIndexers(value.indexers, errors, context);
  if ("downloads" in value) validateDownloads(value.downloads, errors, context);
  if ("import" in value) validateImport(value.import, errors, context);
  if ("logs" in value) validateLogs(value.logs, errors, context);
  if ("recovery" in value) validateRecovery(value.recovery, errors);
  if ("events" in value) validateEvents(value.events, errors);
  if ("playlists" in value) validatePlaylists(value.playlists, errors);
  if ("search" in value) validateSearch(value.search, errors);
  if ("auth" in value) validateAuth(value.auth, errors);
  if ("metrics" in value) validateMetrics(value.metrics, errors);
  if ("acquisition" in value) validateAcquisition(value.acquisition, errors, context);
  if ("discovery" in value) validateDiscovery(value.discovery, errors);
  if ("discover" in value) validateDiscover(value.discover, errors);
  if ("media" in value) validateMedia(value.media, errors, context);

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
