import { checkConfigValue } from "../../config/index.js";
import { isRecord } from "../../json.js";
import {
  DEFAULTS,
  DOWNLOAD_KEYS,
  IMPORT_KEYS,
  INDEXER_KEYS,
  LOG_KEYS,
} from "../specs.js";
import { validateShape } from "./shape.js";
import type { ValidationContext, ValidationError } from "./types.js";

const LOOKUP_KEYS: readonly string[] = Object.keys(DEFAULTS.lookups);

const ACQUISITION_KEYS: readonly string[] = ["require_approval", "grab_limit", "grab_window_minutes"];
const ACQUISITION_AUTO_KEYS: readonly string[] = Object.keys(DEFAULTS.acquisition.auto);

const JOB_KEYS: readonly string[] = Object.keys(DEFAULTS.jobs);

/**
 * The lookup credentials and addresses are flat, settings-owned leaves. They
 * had no validator at all, which let a number be stored where a key belongs;
 * each leaf's own spec now answers for its shape and format.
 */
export function validateLookups(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("lookups", value, LOOKUP_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of LOOKUP_KEYS) {
    if (!(key in settings)) continue;
    context.validateSetting(`lookups.${key}`, settings[key], errors);
  }
}

/**
 * The grab guard's switch, limit and window are config-bounded; the automatic
 * acquisition bounds live in `SETTING_SPECS` under `acquisition.auto.*`.
 */
export function validateAcquisition(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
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
    context.validateSetting(`acquisition.auto.${key}`, auto[key], errors);
  }
}

/**
 * The generated job leaves. The shape is the registry's, not a literal here;
 * each leaf validates through the metadata `config/` generated for it.
 */
export function validateJobs(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("jobs", value, JOB_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of JOB_KEYS) {
    if (key in settings) context.validateSetting(`jobs.${key}`, settings[key], errors);
  }
}

export function validateIndexers(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("indexers", value, INDEXER_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of INDEXER_KEYS) {
    if (!(key in settings)) continue;
    context.validateSetting(`indexers.${key}`, settings[key], errors);
  }
}

export function validateDownloads(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("downloads", value, DOWNLOAD_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of DOWNLOAD_KEYS) {
    if (!(key in settings)) continue;
    context.validateSetting(`downloads.${key}`, settings[key], errors);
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

export function validateImport(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("import", value, IMPORT_KEYS, errors)) return;
  // The roots read "blank means unset" from `config/`; every other leaf reads
  // its own metadata. A second answer here would disagree the day the rule
  // changes.
  const settings = value as Record<string, unknown>;
  for (const key of IMPORT_KEYS) {
    if (!(key in settings)) continue;
    context.validateSetting(`import.${key}`, settings[key], errors);
  }
}

export function validateLogs(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("logs", value, LOG_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of LOG_KEYS) {
    if (!(key in settings)) continue;
    context.validateSetting(`logs.${key}`, settings[key], errors);
  }
}
