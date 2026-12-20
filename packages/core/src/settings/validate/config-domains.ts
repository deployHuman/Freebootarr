import { checkConfigValue } from "../../config/index.js";
import { isRecord } from "../../json.js";
import { DEFAULTS } from "../specs.js";
import { validateShape } from "./shape.js";
import type { ValidationError } from "./types.js";

const GENERAL_KEYS: readonly string[] = Object.keys(DEFAULTS.general);

const SEARCH_KEYS: readonly string[] = Object.keys(DEFAULTS.search);

const AUTH_KEYS: readonly string[] = Object.keys(DEFAULTS.auth);

const METRICS_KEYS: readonly string[] = Object.keys(DEFAULTS.metrics);

const RECOVERY_KEYS: readonly string[] = Object.keys(DEFAULTS.recovery);

const EVENTS_KEYS: readonly string[] = Object.keys(DEFAULTS.events);

const PLAYLISTS_KEYS: readonly string[] = Object.keys(DEFAULTS.playlists);

/**
 * Shape-checked config-owned groups delegate every leaf's bound to `config/`
 * in one place. Each domain keeps its own key list and path prefix; the check
 * itself has one home here rather than one copy per domain.
 */
function validateConfigBlock(
  name: string,
  value: unknown,
  keys: readonly string[],
  errors: ValidationError[],
): void {
  if (!validateShape(name, value, keys, errors)) return;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const verdict = checkConfigValue(`${name}.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `${name}.${key}`, message: verdict.message });
  }
}

/**
 * Namespaces with no fixed key list let `checkConfigValue` refuse an unknown
 * key rather than a shape pass. Discovery and discover own their keys in
 * `config/`, so the check stays about the value it can name.
 */
function validateConfigNamespace(name: string, value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: name, message: "must be an object" });
    return;
  }
  for (const [key, candidate] of Object.entries(value)) {
    const verdict = checkConfigValue(`${name}.${key}`, candidate);
    if (!verdict.ok) errors.push({ path: `${name}.${key}`, message: verdict.message });
  }
}

/**
 * General is text and delegates its shape to `config/`, like search and auth.
 * The base URL is allowed to be empty: "not configured" is the honest default
 * for a value a deployment must fill in.
 */
export function validateGeneral(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("general", value, GENERAL_KEYS, errors);
}

/**
 * Search has bounds in `config/` already, so this delegates rather than
 * restating them. A validator that repeats a range is a second home for it, and
 * the one that wins is whichever the reader did not open.
 */
export function validateSearch(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("search", value, SEARCH_KEYS, errors);
}

/**
 * Auth joins search in delegating its bounds to `config/`. The switch is a
 * boolean and the coalesce window is a number with a range; both already exist
 * once, and a second copy of a range is a second answer to the same question.
 */
export function validateAuth(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("auth", value, AUTH_KEYS, errors);
}

/** Discovery's caps, backend choice and naabu bounds; all declared in `config/`. */
export function validateDiscovery(value: unknown, errors: ValidationError[]): void {
  validateConfigNamespace("discovery", value, errors);
}

/** Screen discovery shelves and the TV Want default; bounds live in `config/`. */
export function validateDiscover(value: unknown, errors: ValidationError[]): void {
  validateConfigNamespace("discover", value, errors);
}

/** Recovery's retention; the bound lives in `config/` beside the default. */
export function validateRecovery(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("recovery", value, RECOVERY_KEYS, errors);
}

/** Event retention: one config-bounded day count, edited on the Event log pane. */
export function validateEvents(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("events", value, EVENTS_KEYS, errors);
}

/** Playlists: names and switches are plain leaves; the bounds live in `config/`. */
export function validatePlaylists(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("playlists", value, PLAYLISTS_KEYS, errors);
}

/** Metrics is one boolean; its bound lives in `config/` like auth's. */
export function validateMetrics(value: unknown, errors: ValidationError[]): void {
  validateConfigBlock("metrics", value, METRICS_KEYS, errors);
}
