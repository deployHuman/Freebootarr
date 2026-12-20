import { EVENT_TYPE } from "../../events/types.js";

export const PROVIDER_EVENTS = Object.freeze({
  created: EVENT_TYPE.providerCreated,
  updated: EVENT_TYPE.providerUpdated,
  enabled: EVENT_TYPE.providerEnabled,
  disabled: EVENT_TYPE.providerDisabled,
  archived: EVENT_TYPE.providerArchived,
} as const);

export const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * A sub-route word, not an instance. A provider whose id was `implementations`
 * could never be addressed by its own URL, so the store refuses it instead.
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set(["implementations"]);
export const MAX_NAME_LENGTH = 120;
/** One bound for every text-list setting, so a pasted config cannot grow without limit. */
export const MAX_TEXT_LIST_ENTRIES = 32;

export const CREATE_KEYS = ["id", "kind", "implementation", "name", "enabled", "settings", "secrets"];
export const UPDATE_KEYS = ["name", "enabled", "settings", "secrets"];
export const IMMUTABLE_KEYS = ["id", "kind", "implementation"];
