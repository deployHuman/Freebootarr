import { parseRadioStationRef } from "../../radio/refs.js";
import { isRecord } from "../../json.js";
import { RADIO_KEYS } from "../specs.js";
import type { ValidationContext, ValidationError } from "./types.js";

function validateStationLabels(value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: "radio.station_labels", message: "must be an object of strings" });
    return;
  }
  for (const [entry, label] of Object.entries(value)) {
    if (parseRadioStationRef(entry) === null) {
      errors.push({
        path: "radio.station_labels",
        message: `${entry} must be a source-qualified station reference`,
      });
    }
    if (typeof label !== "string") {
      errors.push({ path: "radio.station_labels", message: `${entry} must be a string` });
    }
  }
}

function validateStations(value: unknown, errors: ValidationError[]): void {
  if (!Array.isArray(value)) {
    errors.push({ path: "radio.stations", message: "must be an array" });
    return;
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || parseRadioStationRef(entry) === null) {
      errors.push({
        path: "radio.stations",
        message: `entry ${index} must be a source-qualified station reference`,
      });
      continue;
    }
    if (seen.has(entry)) {
      errors.push({ path: "radio.stations", message: `duplicate station ${entry}` });
    }
    seen.add(entry);
  }
}

export function validateRadio(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!isRecord(value)) {
    errors.push({ path: "radio", message: "must be an object" });
    return;
  }
  for (const key of Object.keys(value)) {
    if (!RADIO_KEYS.includes(key)) {
      errors.push({ path: `radio.${key}`, message: "unknown setting" });
    }
  }
  for (const key of RADIO_KEYS) {
    if (!(key in value)) errors.push({ path: `radio.${key}`, message: "is required" });
  }
  if ("stations" in value) validateStations(value.stations, errors);
  if ("station_labels" in value) validateStationLabels(value.station_labels, errors);
  if ("country" in value) context.validateSetting("radio.country", value.country, errors);
  if ("language" in value) context.validateSetting("radio.language", value.language, errors);
  if ("min_plays" in value) context.validateSetting("radio.min_plays", value.min_plays, errors);
}
