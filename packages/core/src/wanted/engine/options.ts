/**
 * Run planning: resolve numeric bounds, subject filters and the source list.
 *
 * Every input is validated before the first source is fetched, so a bad option
 * fails the run instead of producing partial decisions.
 */

import { requireText } from "../../validators.js";
import type { CandidateSource, RunDiscoveryOptions, WantedDomain } from "../types.js";

export const DEFAULT_SOURCE_LIMIT = 25;

export function positiveInteger(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive integer`);
  }
  return value;
}

export function finiteFloor(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError("floor must be a finite number greater than or equal to zero");
  }
  return value;
}

export function mergedWeights(
  defaults: Record<string, number>,
  supplied: Record<string, number> | undefined,
): Record<string, number> {
  const merged: Record<string, number> = { ...defaults };
  if (supplied === undefined) return merged;
  if (typeof supplied !== "object" || supplied === null || Array.isArray(supplied)) {
    throw new TypeError("weights must be an object of numbers");
  }
  for (const [name, value] of Object.entries(supplied)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new RangeError(`weights.${name} must be a finite number greater than or equal to zero`);
    }
    merged[name] = value;
  }
  return merged;
}

export interface SubjectFilters {
  readonly subjectIds: Set<string> | null;
  readonly subjectPrefixes: string[] | null;
}

export function resolveSubjectFilters(options: RunDiscoveryOptions): SubjectFilters {
  const subjectIds =
    options.subjectIds === undefined
      ? null
      : new Set(
          options.subjectIds.map((id) => {
            if (typeof id !== "string" || id.trim().length === 0) {
              throw new TypeError("subjectIds must contain non-empty strings");
            }
            return id.trim();
          }),
        );
  const subjectPrefixes =
    options.subjectPrefixes === undefined
      ? null
      : options.subjectPrefixes.map((prefix) => {
          if (typeof prefix !== "string" || prefix.length === 0) {
            throw new TypeError("subjectPrefixes must contain non-empty strings");
          }
          return prefix;
        });
  return { subjectIds, subjectPrefixes };
}

export function selectSources(
  domain: WantedDomain<unknown>,
  requested: RunDiscoveryOptions["sources"],
): readonly CandidateSource<unknown>[] {
  const configured = new Map(domain.sources.map((source) => [source.id, source]));
  let selected = domain.sources;
  if (requested !== undefined) {
    const rawSources: unknown = requested;
    if (!Array.isArray(rawSources)) throw new TypeError("sources must be an array of source ids");
    selected = requested.map((id) => {
      requireText(id, "sources[]");
      const source = configured.get(id);
      if (source === undefined) {
        const known = [...configured.keys()];
        throw new RangeError(
          `source ${id} is not configured for ${domain.id} ` +
            `(configured: ${known.length === 0 ? "none" : known.join(", ")})`,
        );
      }
      return source;
    });
  }
  return selected;
}
