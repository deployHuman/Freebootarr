/**
 * One home for every operational default and its bounds.
 *
 * The rule this module exists to enforce: a module may take an option, but it
 * may not invent a default. Before this, the indexer timeout lived in
 * `torznab.ts`, the metadata interval in `throttle.ts`, the grab backoff in
 * `manager.ts` and the stall windows in `machine.ts` — four homes for numbers a
 * single settings page claimed to control.
 *
 * Two audiences:
 * - a module reads `CONFIG.<group>.<field>.default` when it needs a fallback;
 * - the settings store builds its defaults from `configDefaults()`, so an
 *   override row still wins.
 *
 * `key` is the settings key this value overrides. A field with no key is a
 * structural constant (a byte cap, a redirect limit) that is deliberately not
 * operator-editable.
 */

import {
  INVALID_LANGUAGE_MESSAGE,
  INVALID_REGION_MESSAGE,
  isValidLanguageTag,
  isValidRegion,
} from "../locales.js";
import { isValidTimeZone } from "../time.js";
import { artwork } from "./artwork.js";
import { auth, metrics } from "./auth.js";
import { arrImport, backup } from "./backup.js";
import { acquisition, grab } from "./downloads.js";
import { discover } from "./discover.js";
import { events } from "./events.js";
import { general, http, list, listener, provider, queue } from "./general.js";
import { importConfig } from "./imports.js";
import { indexer } from "./indexers.js";
import { integrations } from "./integrations.js";
import { jobsConfig } from "./jobs.js";
import { library } from "./library.js";
import { logs } from "./logs.js";
import { music } from "./music.js";
import { discovery } from "./network-discovery.js";
import { playlists } from "./playlists.js";
import { plugins } from "./plugins.js";
import { radio } from "./radio.js";
import { recovery } from "./recovery.js";
import { registry } from "./registry.js";
import { search } from "./search.js";
import { parser, setup } from "./setup.js";
import type { SettingSpec } from "./spec.js";
import { subtitles } from "./subtitles.js";

export { BYTES_PER_MB, DISCOVER_SETTING_KEYS, SETTINGS_GROUPS } from "./spec.js";
export type { ConfigKind, SettingSpec, SettingUnit } from "./spec.js";

export const CONFIG = Object.freeze({
  general,
  http,
  list,
  radio,
  provider,
  subtitles,
  discover,
  discovery,
  integrations,
  artwork,
  playlists,
  recovery,
  backup,
  arrImport,
  indexer,
  search,
  events,
  grab,
  import: importConfig,
  setup,
  parser,
  library,
  music,
  auth,
  acquisition,
  metrics,
  listener,
  logs,
  plugins,
  queue,
  jobs: jobsConfig,
  registry,
} as const);

type Group = keyof typeof CONFIG;

function groups(): readonly Group[] {
  return Object.keys(CONFIG) as Group[];
}

/** Every spec, flattened, for validation and for the settings store. */
export function configSpecs(): readonly SettingSpec[] {
  const out: SettingSpec[] = [];
  for (const group of groups()) {
    for (const value of Object.values(CONFIG[group])) out.push(value);
  }
  return out;
}

export function configSpecForKey(key: string): SettingSpec | null {
  for (const candidate of configSpecs()) {
    if (candidate.key === key) return candidate;
  }
  return null;
}

/** Settings-keyed defaults, which is what the sparse store resolves over. */
export function configDefaults(): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const candidate of configSpecs()) {
    if (candidate.key !== null) out[candidate.key] = candidate.default;
  }
  return Object.freeze(out);
}

/**
 * Validates one value against its spec. Shared by the settings store and by
 * anything that accepts an option from a caller, so a bound is enforced once.
 */
export function checkConfigValue(
  key: string,
  value: unknown,
): { ok: true } | { ok: false; message: string } {
  const candidate = configSpecForKey(key);
  if (candidate === null) return { ok: false, message: `${key} is not a known setting` };

  switch (candidate.kind) {
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, message: "must be a finite number" };
      }
      // The marker is enforced here so declaring `integer` can never publish a
      // type stricter than the validator behind it.
      if (candidate.integer === true && !Number.isInteger(value)) {
        return { ok: false, message: "must be a whole number" };
      }
      if (candidate.min !== undefined && value < candidate.min) {
        return { ok: false, message: `must be at least ${candidate.min}` };
      }
      if (candidate.max !== undefined && value > candidate.max) {
        return { ok: false, message: `must be at most ${candidate.max}` };
      }
      return { ok: true };
    case "boolean":
      return typeof value === "boolean"
        ? { ok: true }
        : { ok: false, message: "must be true or false" };
    case "enum":
      return typeof value === "string" && (candidate.values ?? []).includes(value)
        ? { ok: true }
        : { ok: false, message: `must be one of ${(candidate.values ?? []).join(", ")}` };
    case "timezone":
      if (typeof value !== "string") return { ok: false, message: "must be an IANA time zone name" };
      return isValidTimeZone(value)
        ? { ok: true }
        : { ok: false, message: "must be an IANA time zone name this server can format in" };
    case "region":
      if (typeof value !== "string") return { ok: false, message: INVALID_REGION_MESSAGE };
      if (value.length === 0 && candidate.allowEmpty === true) return { ok: true };
      return isValidRegion(value)
        ? { ok: true }
        : { ok: false, message: INVALID_REGION_MESSAGE };
    case "language":
      return typeof value === "string" && isValidLanguageTag(value)
        ? { ok: true }
        : { ok: false, message: INVALID_LANGUAGE_MESSAGE };
    case "text":
    case "path":
      if (typeof value !== "string") return { ok: false, message: "must be a non-empty string" };
      if (value.trim().length > 0) return { ok: true };
      // Whitespace is never "unset": only the exact empty string is.
      if (value.length === 0 && candidate.allowEmpty === true) return { ok: true };
      return { ok: false, message: "must be a non-empty string" };
    default: {
      const exhaustive: never = candidate.kind;
      throw new TypeError(`${key} has a config kind with no validator: ${String(exhaustive)}`);
    }
  }
}

export * from "./discovery.js";
