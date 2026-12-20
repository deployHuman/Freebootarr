/** Keep write-only settings out of representations that may leave the process. */

import { EVENT_TYPE } from "../events/types.js";
import { SETTING_SPECS } from "./specs.js";

/** The one event type a settings write records. */
export const SETTINGS_CHANGED_EVENT = EVENT_TYPE.settingsChanged;

export function isWriteOnlySetting(key: string): boolean {
  return SETTING_SPECS[key]?.writeOnly === true;
}

/** Blank and configured are distinguishable without exposing the stored text. */
export function maskedSettingValue(value: unknown): "" | null {
  return typeof value === "string" && value.trim().length === 0 ? "" : null;
}

export function publicSettingOverrides<T>(overrides: ReadonlyMap<string, T>): Map<string, T> {
  return new Map([...overrides].filter(([key]) => !isWriteOnlySetting(key)));
}

/** Also safe to apply to existing audit rows; the append-only record stays intact. */
export function publicSettingsEventPayload(
  type: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (type !== SETTINGS_CHANGED_EVENT || typeof payload.key !== "string" || !isWriteOnlySetting(payload.key)) {
    return payload;
  }
  return {
    key: payload.key,
    before: maskedSettingValue(payload.before),
    after: maskedSettingValue(payload.after),
    note: null,
  };
}
