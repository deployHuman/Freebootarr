import { INVALID_LANGUAGE_MESSAGE, isValidLanguageTag } from "../../locales.js";
import { SUBTITLES_KEYS } from "../specs.js";
import { validateShape } from "./shape.js";
import type { ValidationContext, ValidationError } from "./types.js";

function validateSubtitleProviders(value: unknown, errors: ValidationError[]): void {
  const path = "subtitles.providers";
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of provider ids" });
    return;
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || !/^[a-z0-9][a-z0-9_-]{0,49}$/.test(entry)) {
      errors.push({
        path,
        message: `entry ${index} must be a lowercase provider id such as opensubtitles`,
      });
      continue;
    }
    if (seen.has(entry)) errors.push({ path, message: `duplicate provider ${entry}` });
    seen.add(entry);
  }
}

function validateSubtitleLanguages(value: unknown, errors: ValidationError[]): void {
  const path = "subtitles.languages";
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of language tags" });
    return;
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || !isValidLanguageTag(entry)) {
      errors.push({
        path,
        message: `entry ${index} ${INVALID_LANGUAGE_MESSAGE}`,
      });
      continue;
    }
    if (seen.has(entry)) errors.push({ path, message: `duplicate language ${entry}` });
    seen.add(entry);
  }
}

export function validateSubtitles(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!validateShape("subtitles", value, SUBTITLES_KEYS, errors)) return;
  const settings = value as Record<string, unknown>;
  for (const key of SUBTITLES_KEYS) {
    if (!(key in settings)) continue;
    if (key === "providers") {
      validateSubtitleProviders(settings[key], errors);
      continue;
    }
    if (key === "languages") {
      validateSubtitleLanguages(settings[key], errors);
      continue;
    }
    context.validateSetting(`subtitles.${key}`, settings[key], errors);
  }
}
