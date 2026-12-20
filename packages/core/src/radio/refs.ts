/**
 * Source-qualified station references: "sr:164", "radio-browser:<uuid>".
 *
 * One grammar, imported by the settings validator and every radio source, so a
 * reference the picker produces is the same one the validator accepts.
 */

import type { RadioStationRef } from "./types.js";

export const RADIO_SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const RADIO_STATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function formatRadioStationRef(source: string, id: string): string {
  return `${source}:${id}`;
}

export function parseRadioStationRef(value: string): RadioStationRef | null {
  if (typeof value !== "string") return null;
  const separator = value.indexOf(":");
  if (separator <= 0 || separator === value.length - 1) return null;
  const source = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if (!RADIO_SOURCE_ID_PATTERN.test(source) || !RADIO_STATION_ID_PATTERN.test(id)) {
    return null;
  }
  return { source, id };
}

export function isRadioStationRef(value: unknown): value is string {
  return typeof value === "string" && parseRadioStationRef(value) !== null;
}
