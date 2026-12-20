import { isRecord } from "../../json.js";
import { normaliseGenre } from "../../taste/index.js";
import { WEIGHT_KEYS, specOf } from "../specs.js";
import type { ValidationContext, ValidationError } from "./types.js";

export function validateWeights(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!isRecord(value)) {
    errors.push({ path: "weights", message: "must be an object of numbers" });
    return;
  }
  for (const key of Object.keys(value)) {
    if (!WEIGHT_KEYS.includes(key)) {
      errors.push({ path: `weights.${key}`, message: "unknown weight component" });
    }
  }
  for (const key of WEIGHT_KEYS) {
    const path = `weights.${key}`;
    if (!(key in value)) {
      errors.push({ path, message: "is required" });
      continue;
    }
    context.validateSetting(path, value[key], errors);
  }
}

/** A map of numbers bounded per value, e.g. the genre multipliers. */
export function validateNumberMap(name: string, value: unknown, errors: ValidationError[]): void {
  if (!isRecord(value)) {
    errors.push({ path: name, message: "must be an object of numbers" });
    return;
  }
  const { min, max } = specOf(name);
  for (const [entry, amount] of Object.entries(value)) {
    if (typeof amount !== "number" || !Number.isFinite(amount)) {
      errors.push({ path: name, message: `${entry} must be a finite number` });
      continue;
    }
    if (min !== null && max !== null && (amount < min || amount > max)) {
      errors.push({
        path: name,
        message: `${entry} must be between ${min} and ${max} (got ${amount})`,
      });
    } else if (min !== null && amount < min) {
      errors.push({ path: name, message: `${entry} must be at least ${min} (got ${amount})` });
    } else if (max !== null && amount > max) {
      errors.push({ path: name, message: `${entry} must be at most ${max} (got ${amount})` });
    }
  }
}

/**
 * An extra or excluded genre list. Names are stored canonical, so an
 * un-normalised entry is refused rather than silently rewritten: the caller
 * owns normalisation (`normaliseGenre`), and a value the store quietly changed
 * would not match what the person clicked.
 */
export function validateGenreList(
  name: string,
  value: unknown,
  errors: ValidationError[],
): string[] {
  if (!Array.isArray(value)) {
    errors.push({ path: name, message: "must be an array of genre names" });
    return [];
  }
  const seen = new Set<string>();
  const genres: string[] = [];
  for (const [index, entry] of value.entries()) {
    const genre = normaliseGenre(entry);
    if (genre.length === 0) {
      errors.push({ path: name, message: `entry ${index} must be a non-empty genre name` });
      continue;
    }
    if (genre !== entry) {
      errors.push({
        path: name,
        message: `entry ${index} must be lowercase, trimmed and single-spaced ("${genre}")`,
      });
      continue;
    }
    if (seen.has(genre)) {
      errors.push({ path: name, message: `duplicate genre ${genre}` });
      continue;
    }
    seen.add(genre);
    genres.push(genre);
  }
  return genres;
}
