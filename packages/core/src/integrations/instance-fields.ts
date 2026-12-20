/**
 * Field validation and parsing for integration instances.
 *
 * Pure functions: an input or legacy JSON entry becomes a typed instance or
 * throws a field-level error, without touching the store.
 */

import { isRecord } from "../json.js";
import { IntegrationError } from "./errors.js";
import { isIntegrationKind } from "./instance-kinds.js";
import { normaliseBaseUrl } from "./url.js";
import type { IntegrationInstance } from "./instance.js";

export const FILE_VERSION = 1;
export const ENV_INSTANCE_ID = "jellyfin:env";
export const ENV_URL = "JELLYFIN_URL";
export const ENV_API_KEY = "JELLYFIN_API_KEY";

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new IntegrationError("invalid", `${field} must be a non-empty string`);
  }
  return value.trim();
}

/** A stored or parsed optional field; blank and absent both mean "not set". */
function parsedOptional(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

/** An input's optional field; blank and absent both mean "not set". */
export function addedOptional(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new IntegrationError("invalid", `${field} must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * An update's optional field. `null` keeps the stored value, an empty string
 * clears it, and any other string replaces it.
 */
export function updatedOptional(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") {
    throw new IntegrationError("invalid", `${field} must be a string`);
  }
  return value.trim();
}

export function parseInstance(value: unknown, index: number): IntegrationInstance {
  if (!isRecord(value)) throw new TypeError(`instances[${index}] must be an object`);
  const kind = value.kind;
  if (!isIntegrationKind(kind)) {
    throw new TypeError(`instances[${index}].kind is not a supported integration kind`);
  }
  if (typeof value.enabled !== "boolean") {
    throw new TypeError(`instances[${index}].enabled must be a boolean`);
  }
  const username = parsedOptional(value.username, `instances[${index}].username`);
  const category = parsedOptional(value.category, `instances[${index}].category`);
  const playlistUserId = parsedOptional(
    value.playlistUserId,
    `instances[${index}].playlistUserId`,
  );
  return {
    id: requireText(value.id, `instances[${index}].id`),
    kind,
    name: requireText(value.name, `instances[${index}].name`),
    baseUrl: normaliseBaseUrl(requireText(value.baseUrl, `instances[${index}].baseUrl`)),
    apiKey: requireText(value.apiKey, `instances[${index}].apiKey`),
    ...(username === undefined ? {} : { username }),
    ...(category === undefined ? {} : { category }),
    ...(playlistUserId === undefined ? {} : { playlistUserId }),
    enabled: value.enabled,
    createdAt: requireText(value.createdAt, `instances[${index}].createdAt`),
    createdBy: requireText(value.createdBy, `instances[${index}].createdBy`),
  };
}
