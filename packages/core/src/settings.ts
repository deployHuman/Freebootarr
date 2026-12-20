/**
 * The settings store: read the overrides, describe them, write them, reset one.
 *
 * The whole resolved object is validated before anything is written, so an
 * invalid update can never leave a half-applied settings table behind. A write
 * that changes nothing inserts nothing, and a value that returns to its default
 * deletes its row rather than storing a copy of the default.
 *
 * The surface lives in `settings/specs.ts` and the resolution in
 * `settings/resolve.ts`; both are re-exported here so every existing caller keeps
 * one import path.
 */

import {
  inSettingsTransaction,
  selectSettingDetails,
  selectSettingKeys,
  type SettingRow,
} from "./persist/settings.js";
import { appendEvent, listEvents } from "./events/stream.js";
import { isRecord, tryParseJson } from "./json.js";
import { requireTrimmedText } from "./validators.js";
import { loggerFor } from "./logs/root.js";
import {
  isWriteOnlySetting,
  maskedSettingValue,
  SETTINGS_CHANGED_EVENT,
  publicSettingOverrides,
} from "./settings/public.js";
import {
  DEFAULTS,
  HELP,
  specOf,
  type SettingKind,
  type SettingScope,
  type Settings,
} from "./settings/specs.js";
import { defaultSecretStore, SecretEnvelopeError } from "./secrets/index.js";
import {
  LEAF_SET,
  applyUpdates,
  deepEqual,
  getPath,
  isDefault,
  leafKeys,
  resolve,
  type OverrideValue,
  type ValidationError,
} from "./settings/resolve.js";

/**
 * The public surface, named rather than starred.
 *
 * The two modules export their own internals for the store's benefit — `specOf`,
 * `HELP`, the key lists, `deepEqual`, `LEAF_SET`. A `export *` would publish all
 * of that through the core barrel, which is how an implementation detail becomes
 * a contract somebody's CLI has to honour. This list is exactly what
 * `settings.ts` exported before the split.
 */
export {
  DEFAULTS,
  SETTING_SPECS,
  settingMetadata,
  type SettingItemKind,
  type MediaMetadataLayout,
  type ScreenCastImages,
  type SettingKind,
  type SettingMetadata,
  type SettingScope,
  type SettingSpecEntry,
  type Settings,
} from "./settings/specs.js";
export {
  applyUpdates,
  defaults,
  getPath,
  isDefault,
  leafKeys,
  resolve,
  validate,
  type OverrideValue,
  type ValidationError,
  type ValidationResult,
} from "./settings/resolve.js";

export interface SettingDescription {
  key: string;
  value: OverrideValue;
  default: OverrideValue;
  isOverride: boolean;
  note: string | null;
  help: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  /** The control a client should render; never inferred from the runtime value. */
  kind: SettingKind;
  /** Allowed values for an enum, otherwise null. */
  values: string[] | null;
  /** Scalar bounds, or the per-item bounds of a numeric list or map. */
  min: number | null;
  max: number | null;
  /** The element type of a list, or the value type of a map. */
  itemKind: string | null;
  /** The value is replaced whole, never merged key by key. */
  opaque: boolean;
  /** The page bucket, derived from the key prefix unless the spec says otherwise. */
  group: string;
  /** Which media type the value affects; shared when it affects all. */
  scope: SettingScope;
  unit: string | null;
  /** Blank is a stored value (text), not a mistake. */
  allowEmpty: boolean;
  /** Lists only: the fewest entries a value may hold. */
  minItems: number | null;
  /** The API accepts a replacement but does not return the stored text. */
  writeOnly?: true;
  /** Has a dedicated editor where it is consumed; the Settings page leaves it out. */
  hidden?: true;
}

export interface SettingUpdate {
  key: string;
  value: OverrideValue;
  note?: string | null;
}

export interface SettingsChange {
  id: number;
  at: string;
  by: string;
  key: string;
  before: unknown;
  after: unknown;
  note: string | null;
}

/** Every field `describeSettings()` publishes, with nulls for "not declared". */

/**
 * The raw rows, decrypted for the write-only leaves that are sealed.
 *
 * A sealed value is stored as a JSON string holding the envelope; anything else
 * on a write-only key is a legacy plaintext row and is returned as it is, so a
 * database written before this feature keeps working. An undecryptable row
 * becomes `""` and is recorded by the secret store: a page load reports "not
 * configured" and the Encryption page names the row, rather than every request
 * failing on one damaged secret.
 */
export function overrideMap(): Map<string, OverrideValue> {
  const rows = selectSettingKeys();
  const overrides = new Map<string, OverrideValue>();
  for (const row of rows) {
    const value = decodeStoredValue(row.key, row.value_json);
    if (value !== undefined) overrides.set(row.key, value);
  }
  return overrides;
}

function decodeStoredValue(key: string, valueJson: string): OverrideValue {
  const parsed = tryParseJson(valueJson);
  if (!parsed.ok) {
    loggerFor("settings").warn("a stored setting row is not valid JSON; treating it as unset", { key });
    return undefined;
  }
  const value = parsed.value;
  if (!isWriteOnlySetting(key)) return value;
  if (typeof value !== "string" || value.length === 0) return value;
  const store = defaultSecretStore();
  if (!store.isSealed(value)) return value;
  try {
    return store.open("setting", key, value);
  } catch (error) {
    if (!(error instanceof SecretEnvelopeError)) throw error;
    // Already recorded by the store. The value is unusable, so it reads as
    // blank for every consumer and the Encryption page carries the reason.
    loggerFor("settings").warn("a stored secret is unreadable", { key, code: error.code });
    return "";
  }
}

/** A non-blank write-only value is sealed; everything else keeps the old shape. */
function encodeStoredValue(key: string, value: OverrideValue): string {
  if (isWriteOnlySetting(key) && typeof value === "string" && value.trim().length > 0) {
    return JSON.stringify(defaultSecretStore().seal("setting", key, value));
  }
  return JSON.stringify(value);
}

export function effectiveSettings(): Settings {
  return resolve(overrideMap());
}

/** Public effective values never contain stored write-only settings. */
export function publicSettingsValues(): Settings {
  return resolve(publicSettingOverrides(overrideMap()));
}

export function describeSettings(): SettingDescription[] {
  const rows = new Map<string, SettingRow>();
  for (const row of selectSettingDetails()) rows.set(row.key, row);

  const resolved = effectiveSettings();
  return leafKeys().map((key) => {
    const row = rows.get(key);
    const metadata = specOf(key);
    const writeOnly = isWriteOnlySetting(key);
    const value = getPath(resolved, key);
    return {
      key,
      value: writeOnly ? maskedSettingValue(value) : value,
      default: getPath(DEFAULTS, key),
      isOverride: row !== undefined,
      note: writeOnly ? null : row?.note ?? null,
      // `HELP` holds the wording an operator sees; the spec's help is the
      // fallback, so a new setting is describable from the day it is declared.
      help: HELP[key] ?? metadata.help,
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
      kind: metadata.kind,
      values: metadata.values === null ? null : [...metadata.values],
      min: metadata.min,
      max: metadata.max,
      itemKind: metadata.itemKind,
      opaque: metadata.opaque,
      group: metadata.group,
      scope: metadata.scope,
      unit: metadata.unit,
      allowEmpty: metadata.allowEmpty,
      minItems: metadata.minItems,
      ...(writeOnly ? { writeOnly: true } : {}),
      ...(metadata.hidden === true ? { hidden: true } : {}),
    };
  });
}

function normalizeUpdates(updates: SettingUpdate[]): Map<string, SettingUpdate> {
  if (!Array.isArray(updates)) throw new TypeError("updates must be an array");
  const normalized = new Map<string, SettingUpdate>();
  for (const update of updates) {
    if (!isRecord(update) || typeof update.key !== "string" || update.key.length === 0) {
      throw new TypeError("each update requires a non-empty key");
    }
    const note = update.note ?? null;
    if (note !== null && typeof note !== "string") {
      throw new TypeError("note must be a string or null");
    }
    // Last write for a key wins; the map also gives us de-duplication.
    normalized.set(update.key, { key: update.key, value: update.value, note });
  }
  return normalized;
}

/** One update that would change the effective value, with both sides. */
export interface PlannedSettingChange {
  readonly key: string;
  readonly value: OverrideValue;
  readonly note: string | null;
  readonly before: unknown;
  readonly after: unknown;
}

export interface SettingsPlan {
  readonly ok: boolean;
  readonly errors: readonly ValidationError[];
  /** Keys with no override today whose effective value would move. */
  readonly added: readonly PlannedSettingChange[];
  /** Keys with an override today whose effective value would move. */
  readonly changed: readonly PlannedSettingChange[];
  readonly unchanged: readonly string[];
}

/**
 * What a batch would do, without writing it.
 *
 * The apply route's dry run and the CLI's preview both need this, and the write
 * path uses the same plan: a preview computed by a second implementation is a
 * preview that can disagree with the write it describes.
 */
export function planSettings(updates: SettingUpdate[]): SettingsPlan {
  const normalized = normalizeUpdates(updates);
  const current = overrideMap();
  const applied = applyUpdates(current, [...normalized.values()]);
  if (!applied.ok) {
    return { ok: false, errors: applied.errors, added: [], changed: [], unchanged: [] };
  }

  const before = resolve(current);
  const after = applied.resolved;
  const added: PlannedSettingChange[] = [];
  const changed: PlannedSettingChange[] = [];
  const unchanged: string[] = [];

  for (const update of normalized.values()) {
    const previous = getPath(before, update.key);
    const next = getPath(after, update.key);
    if (deepEqual(previous, next)) {
      unchanged.push(update.key);
      continue;
    }
    const entry: PlannedSettingChange = {
      key: update.key,
      value: update.value,
      note: update.note ?? null,
      before: previous,
      after: next,
    };
    if (current.has(update.key)) changed.push(entry);
    else added.push(entry);
  }

  return { ok: true, errors: [], added, changed, unchanged };
}

export function writeSettings(
  updates: SettingUpdate[],
  actor: string,
): { ok: true; changed: string[] } | { ok: false; errors: ValidationError[] } {
  const by = requireTrimmedText(actor, "actor");
  const plan = planSettings(updates);
  if (!plan.ok) return { ok: false, errors: [...plan.errors] };

  const planned = [...plan.added, ...plan.changed];
  if (planned.length === 0) return { ok: true, changed: [] };

  const at = new Date().toISOString();
  inSettingsTransaction((writer) => {
    for (const change of planned) {
      const { key, after: next, before: previous, note } = change;
      if (isDefault(key, next)) writer.remove(key);
      else writer.upsert({ key, valueJson: encodeStoredValue(key, next), note, at, by });

      appendEvent({
        type: SETTINGS_CHANGED_EVENT,
        actor: by,
        at,
        payload: { key, before: previous, after: next, note },
      });
    }
  });

  const keys = planned.map((change) => change.key);
  // `settings.changed` events are the record; this line is only a breadcrumb
  // for diagnostics, so the default level never carries it.
  loggerFor("settings").debug("settings written", { actor: by, keys, changed: keys.length });

  return { ok: true, changed: keys };
}

export function resetSetting(key: string, actor: string): boolean {
  const by = requireTrimmedText(actor, "actor");
  if (!LEAF_SET.has(key)) return false;

  const reset = inSettingsTransaction((writer) => {
    const row = writer.read(key);
    if (!row) return false;

    const before = decodeStoredValue(key, row.value_json);
    const after = getPath(DEFAULTS, key);
    writer.remove(key);
    appendEvent({
      type: SETTINGS_CHANGED_EVENT,
      actor: by,
      payload: { key, before, after, note: "reset to default" },
    });
    return true;
  });

  if (reset) {
    loggerFor("settings").debug("settings reset", { actor: by, keys: [key], changed: 1 });
  }
  return reset;
}

export function settingsHistory(key?: string, limit = 50): SettingsChange[] {
  const capped = Math.min(Math.max(Math.trunc(limit), 1), 1000);
  // listEvents pages newest first; filtering by payload key happens here so a
  // key-specific history still reads through the shared event feed.
  const events = listEvents({ type: SETTINGS_CHANGED_EVENT, limit: 1000 });
  return events
    .filter((event) => key === undefined || event.payload.key === key)
    .slice(0, capped)
    .map((event) => ({
      id: event.id,
      at: event.at,
      by: event.actor,
      key: typeof event.payload.key === "string" ? event.payload.key : "",
      before: event.payload.before,
      after: event.payload.after,
      note: typeof event.payload.note === "string" ? event.payload.note : null,
    }));
}
