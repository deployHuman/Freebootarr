import { MEDIA_TYPES, isMediaType, type MediaType } from "../../domain.js";
import { CATEGORY_TREE } from "../../indexers/categories.js";
import { isRecord } from "../../json.js";
import {
  MEDIA_INDEXER_CATEGORIES_LEAF,
  MEDIA_INDEXER_TIERS_LEAF,
  mediaTiersProblems,
} from "../media-indexers.js";
import { mediaLeafPathsFor } from "../specs.js";
import type { ValidationContext, ValidationError } from "./types.js";

const MEDIA_LEAVES_BY_TYPE: Readonly<Record<MediaType, ReadonlySet<string>>> = {
  music: new Set(mediaLeafPathsFor("music")),
  movie: new Set(mediaLeafPathsFor("movie")),
  tv: new Set(mediaLeafPathsFor("tv")),
};
const CANONICAL_CATEGORY_IDS: ReadonlySet<number> = new Set(CATEGORY_TREE.map((node) => node.id));

function mediaLeafPaths(value: unknown, prefix = "", out: string[] = []): string[] {
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      mediaLeafPaths(child, prefix.length === 0 ? key : `${prefix}.${key}`, out);
    }
    return out;
  }
  if (prefix.length > 0) out.push(prefix);
  return out;
}

function validateMediaCategories(path: string, value: unknown, errors: ValidationError[]): void {
  if (!Array.isArray(value)) {
    errors.push({ path, message: "must be an array of canonical category ids" });
    return;
  }
  const seen = new Set<number>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "number" || !Number.isInteger(entry) || entry < 0) {
      errors.push({ path, message: `entry ${index} must be a non-negative integer category id` });
      continue;
    }
    if (!CANONICAL_CATEGORY_IDS.has(entry)) {
      errors.push({ path, message: `entry ${index} (${entry}) is not a canonical category id` });
      continue;
    }
    if (seen.has(entry)) {
      errors.push({ path, message: `duplicate category ${entry}` });
      continue;
    }
    seen.add(entry);
  }
}

/**
 * The media namespace is one prefix with one declared leaf set per type. A
 * type this build does not know is refused by name rather than ignored: a row
 * under `media.podcast.` would otherwise be written and never read, which is
 * the silent hole a namespace is supposed to close. Each declared leaf goes
 * through `validateSetting`, so its rule has one home in `SETTING_SPECS`.
 */
export function validateMedia(
  value: unknown,
  errors: ValidationError[],
  context: ValidationContext,
): void {
  if (!isRecord(value)) {
    errors.push({ path: "media", message: "must be an object keyed by media type" });
    return;
  }
  for (const type of Object.keys(value)) {
    if (!isMediaType(type)) {
      errors.push({
        path: `media.${type}`,
        message: `unknown media type "${type}"; expected one of ${MEDIA_TYPES.join(", ")}`,
      });
    }
  }
  for (const type of MEDIA_TYPES) {
    const path = `media.${type}`;
    if (!(type in value)) {
      errors.push({ path, message: "is required" });
      continue;
    }
    const block = value[type];
    if (!isRecord(block)) {
      errors.push({ path, message: "must be an object" });
      continue;
    }
    const allowedLeaves = MEDIA_LEAVES_BY_TYPE[type] ?? new Set<string>();
    for (const leaf of mediaLeafPaths(block)) {
      if (!allowedLeaves.has(leaf)) {
        errors.push({ path: `${path}.${leaf}`, message: "unknown setting" });
      }
    }
    for (const leaf of allowedLeaves) {
      const candidate = context.getPath(block, leaf);
      if (candidate === undefined) {
        errors.push({ path: `${path}.${leaf}`, message: "is required" });
        continue;
      }
      if (leaf === MEDIA_INDEXER_CATEGORIES_LEAF) {
        validateMediaCategories(`${path}.${leaf}`, candidate, errors);
        continue;
      }
      if (leaf === MEDIA_INDEXER_TIERS_LEAF) {
        for (const message of mediaTiersProblems(candidate)) {
          errors.push({ path: `${path}.${leaf}`, message });
        }
        continue;
      }
      context.validateSetting(`${path}.${leaf}`, candidate, errors);
    }
  }
}
