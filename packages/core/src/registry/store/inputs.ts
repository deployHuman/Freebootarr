import { isRecord } from "../../json.js";
import type { ProviderRow } from "../../persist/registry.js";
import { implementationFor } from "../implementations.js";
import {
  isProviderKind,
  ProviderDuplicateError,
  ProviderUnavailableError,
  PROVIDER_ID_MAX_LENGTH,
  type ProviderFieldError,
  type ProviderImplementation,
  type ProviderKind,
} from "../types.js";
import {
  CREATE_KEYS,
  ID_PATTERN,
  IMMUTABLE_KEYS,
  MAX_NAME_LENGTH,
  RESERVED_IDS,
  UPDATE_KEYS,
} from "./constants.js";
import { parseObject } from "./rows.js";
import { checkFields, checkSecrets, push, text } from "./validation.js";

export interface ValidatedCreate {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly implementation: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly settings: Record<string, unknown>;
  readonly cleaned: Record<string, string> | null;
  readonly descriptor: ProviderImplementation | null;
}

export function validateCreateInput(
  raw: Record<string, unknown>,
  findRow: (id: string) => ProviderRow | null,
  errors: ProviderFieldError[],
): ValidatedCreate {
  for (const key of Object.keys(raw)) {
    if (!CREATE_KEYS.includes(key)) push(errors, key, "is not a provider field");
  }

  const id = text(raw.id) ?? "";
  if (id.length === 0) push(errors, "id", "is required");
  else if (id.length > PROVIDER_ID_MAX_LENGTH) push(errors, "id", `must be at most ${PROVIDER_ID_MAX_LENGTH} characters`);
  else if (!ID_PATTERN.test(id)) push(errors, "id", "must be a kebab-case slug (a-z, 0-9, single hyphens)");
  else if (RESERVED_IDS.has(id)) push(errors, "id", `is reserved by a provider sub-route`);

  // A taken id is a duplicate whatever the body says; the existing row is
  // never touched, so this is checked before anything else can fail.
  if (id.length > 0 && findRow(id) !== null) throw new ProviderDuplicateError(id);

  const kind = raw.kind;
  if (!isProviderKind(kind)) {
    push(errors, "kind", `must be one of ${["download-client", "site"].join(", ")}`);
  }

  const implementation = text(raw.implementation) ?? "";
  if (implementation.length === 0) push(errors, "implementation", "is required");

  const descriptor =
    isProviderKind(kind) && implementation.length > 0
      ? implementationFor(kind, implementation)
      : null;
  if (descriptor === null && implementation.length > 0 && isProviderKind(kind)) {
    push(
      errors,
      "implementation",
      `is not an implementation this build knows for ${String(kind)}`,
    );
  }

  const name = text(raw.name) ?? "";
  if (name.length === 0) push(errors, "name", "is required");
  else if (name.length > MAX_NAME_LENGTH) push(errors, "name", `must be at most ${MAX_NAME_LENGTH} characters`);

  // Field validation only runs once the implementation is known: the field
  // list of a typo'd id would not describe anything.
  let settings: Record<string, unknown> = {};
  let cleaned: Record<string, string> | null = null;
  if (descriptor !== null) {
    settings = checkFields(descriptor, raw.settings, errors);

    let secrets: Record<string, string> | null = null;
    if (raw.secrets !== undefined && raw.secrets !== null) {
      if (!isRecord(raw.secrets)) {
        push(errors, "secrets", "must be an object");
      } else {
        secrets = {};
        for (const [key, value] of Object.entries(raw.secrets)) {
          if (value === null || value === undefined) continue;
          if (typeof value !== "string") {
            push(errors, `secrets.${key}`, "must be a string");
            continue;
          }
          if (value.trim().length > 0) secrets[key] = value.trim();
        }
      }
    }
    cleaned = checkSecrets(descriptor, secrets, new Set(), settings, errors);
  } else if (raw.secrets !== undefined) {
    cleaned = {};
  }

  let enabled = raw.enabled === undefined ? (descriptor?.available ?? false) : raw.enabled === true;
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    push(errors, "enabled", "must be a boolean");
  }
  if (enabled && descriptor !== null && !descriptor.available) {
    enabled = false;
    push(
      errors,
      "enabled",
      `${implementation} is unavailable (${descriptor.unavailableReason}); it must stay disabled`,
    );
  }

  return {
    id,
    kind: kind as ProviderKind,
    implementation,
    name,
    enabled,
    settings,
    cleaned,
    descriptor,
  };
}

export interface ValidatedUpdate {
  readonly descriptor: ProviderImplementation;
  readonly name: string;
  readonly enabled: boolean;
  readonly settings: Record<string, unknown>;
  readonly cleaned: Record<string, string> | null;
}

export function validateUpdateInput(
  row: ProviderRow,
  raw: Record<string, unknown>,
  decrypt: () => Record<string, string>,
  errors: ProviderFieldError[],
): ValidatedUpdate {
  for (const key of Object.keys(raw)) {
    if (UPDATE_KEYS.includes(key)) continue;
    if (IMMUTABLE_KEYS.includes(key)) {
      push(errors, key, "is immutable; archive this provider and create another");
    } else {
      push(errors, key, "is not an updatable provider field");
    }
  }

  const descriptor = implementationFor(row.kind as ProviderKind, row.implementation);
  if (descriptor === null) {
    // Editing a row this build cannot interpret would validate the fields of
    // the wrong adapter. The only safe mutations are disable and archive.
    throw new ProviderUnavailableError(row.implementation, "unknown-implementation");
  }

  const name = raw.name === undefined ? row.name : text(raw.name) ?? "";
  if (name.length === 0) push(errors, "name", "is required");
  else if (name.length > MAX_NAME_LENGTH) push(errors, "name", `must be at most ${MAX_NAME_LENGTH} characters`);

  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    push(errors, "enabled", "must be a boolean");
  }
  const enabled = raw.enabled === undefined ? row.enabled === 1 : raw.enabled === true;
  if (enabled && !descriptor.available) {
    push(
      errors,
      "enabled",
      `${row.implementation} is unavailable (${descriptor.unavailableReason}); it must stay disabled`,
    );
  }

  const settings =
    raw.settings === undefined
      ? parseObject(row.settings_json, "settings_json")
      : checkFields(descriptor, raw.settings, errors);

  const storedHint = row.secret_hint_json === null
    ? {}
    : parseObject(row.secret_hint_json, "secret_hint_json");
  let secretValues: Record<string, string> | null = null;
  let present = new Set(Object.keys(storedHint));
  if (raw.secrets !== undefined && raw.secrets !== null) {
    if (!isRecord(raw.secrets)) {
      push(errors, "secrets", "must be an object");
    } else {
      const merged = decrypt();
      for (const [key, value] of Object.entries(raw.secrets)) {
        if (value === null || value === undefined) {
          delete merged[key];
          continue;
        }
        if (typeof value !== "string") {
          push(errors, `secrets.${key}`, "must be a string");
          continue;
        }
        const trimmed = value.trim();
        if (trimmed.length === 0) delete merged[key];
        else merged[key] = trimmed;
      }
      secretValues = merged;
      present = new Set(Object.keys(merged));
    }
  }
  const cleaned = checkSecrets(descriptor, secretValues, present, settings, errors);

  return { descriptor, name, enabled, settings, cleaned };
}
