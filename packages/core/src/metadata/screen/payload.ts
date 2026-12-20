/**
 * Low-level field readers for TMDB screen payloads.
 *
 * A wrong shape raises `ProviderError("invalid-response")` rather than mapping
 * into an empty object, and an absent optional field is null: absence is a
 * value.
 */

import { isRecord } from "../../json.js";
import { parseProviderDate } from "../dates.js";
import { invalidResponse } from "../types.js";
import type { ScreenArtwork, ScreenArtworkKind, ScreenMediaKind } from "./types.js";

export type JsonRecord = Record<string, unknown>;

export function requiredString(record: JsonRecord, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidResponse(`${what}.${key} must be a non-empty string`);
  }
  return value;
}

export function optionalString(record: JsonRecord, key: string, what: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidResponse(`${what}.${key} must be a string`);
  return value.trim() === "" ? null : value;
}

/** Provider ids are numbers in the document and strings everywhere here. */
export function requiredId(record: JsonRecord, what: string): string {
  const value = record.id;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw invalidResponse(`${what}.id must be a positive integer`);
}

export function requiredInteger(record: JsonRecord, key: string, what: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw invalidResponse(`${what}.${key} must be a non-negative integer`);
  }
  return value;
}

export function optionalCount(value: unknown, key: string, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw invalidResponse(`${what}.${key} must be a non-negative integer`);
  }
  return value;
}

/** A runtime of zero is TMDB's "unknown", not a zero-minute film or episode. */
export function positiveRuntime(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(`${field} must be a number`);
  }
  return value > 0 ? value : null;
}

export function yearOf(value: unknown, field: string): number | null {
  const date = parseProviderDate(value, field);
  if (date.value === "") return null;
  return Number(date.value.slice(0, 4));
}

export function dateOf(value: unknown, field: string): string | null {
  const parsed = parseProviderDate(value, field);
  return parsed.value === "" ? null : parsed.value;
}

export function artworkOf(
  record: JsonRecord,
  key: string,
  kind: ScreenArtworkKind,
  what: string,
): ScreenArtwork | null {
  const path = optionalString(record, key, what);
  if (path === null) return null;
  // TMDB does not return dimensions with these paths; null says "not known",
  // where a number would be a claim about the image file.
  return { provider: "tmdb", path, kind, width: null, height: null, language: null };
}

function imageArtworkOf(entry: unknown, kind: ScreenArtworkKind): ScreenArtwork | null {
  if (!isRecord(entry)) return null;
  const path = entry.file_path;
  if (typeof path !== "string" || path.trim() === "") return null;
  const width =
    typeof entry.width === "number" && Number.isInteger(entry.width) && entry.width > 0
      ? entry.width
      : null;
  const height =
    typeof entry.height === "number" && Number.isInteger(entry.height) && entry.height > 0
      ? entry.height
      : null;
  const language =
    typeof entry.iso_639_1 === "string" && entry.iso_639_1.trim() !== ""
      ? entry.iso_639_1.trim()
      : null;
  return { provider: "tmdb", path: path.trim(), kind, width, height, language };
}

export function imageList(
  images: JsonRecord | null,
  key: string,
  kind: ScreenArtworkKind,
  what: string,
  limit: number,
): ScreenArtwork[] {
  if (images === null) return [];
  const value = images[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.images.${key} must be an array`);
  const entries: ScreenArtwork[] = [];
  for (const entry of value) {
    const mapped = imageArtworkOf(entry, kind);
    if (mapped !== null) entries.push(mapped);
    if (entries.length >= limit) break;
  }
  return entries;
}

export function appendArtwork(
  target: ScreenArtwork[],
  seen: Set<string>,
  entries: readonly ScreenArtwork[],
): void {
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(entry);
  }
}

export function namedList(value: unknown, key: string, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.${key} must be an array`);
  const names: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${what}.${key}[${index}] must be an object`);
    const name = entry.name;
    if (typeof name === "string" && name.trim() !== "") names.push(name.trim());
  }
  return [...new Set(names)];
}

export function genreNames(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.genres must be an array`);
  const entries: unknown[] = value;
  return entries.map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`${what}.genres[${index}] must be an object`);
    const name = entry.name;
    if (typeof name !== "string" || name.trim() === "") {
      throw invalidResponse(`${what}.genres[${index}].name must be a non-empty string`);
    }
    return name.trim();
  });
}

/** A show's runtimes are a list; the first positive value is the episode length. */
export function episodeRuntime(value: unknown, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw invalidResponse(`${what}.episode_run_time must be an array`);
  const entries: unknown[] = value;
  let runtime: number | null = null;
  for (const entry of entries) {
    if (typeof entry !== "number" || !Number.isFinite(entry)) {
      throw invalidResponse(`${what}.episode_run_time entries must be numbers`);
    }
    if (runtime === null && entry > 0) runtime = entry;
  }
  return runtime;
}

export function titleFields(kind: ScreenMediaKind): {
  readonly title: string;
  readonly original: string;
  readonly date: string;
} {
  return kind === "movie"
    ? { title: "title", original: "original_title", date: "release_date" }
    : { title: "name", original: "original_name", date: "first_air_date" };
}

export function optionalProviderId(record: JsonRecord, key: string, what: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw invalidResponse(`${what}.${key} must be a positive integer`);
}
