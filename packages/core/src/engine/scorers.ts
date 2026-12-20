/**
 * Scorers add components; they never reorder quality.
 *
 * A scorer is how a preference is installed without touching a rater: a
 * release group, an edition, a language. Each owns exactly one component name,
 * because the registry sums components and two owners of one name would make
 * the sum ambiguous.
 */

import type { Scorer } from "./types.js";

function normalise(value: string): string {
  return value.trim().toLowerCase();
}

function contribution(value: number | undefined, field: string): number {
  const resolved = value ?? 1;
  if (typeof resolved !== "number" || !Number.isFinite(resolved) || resolved < 0 || resolved > 1) {
    throw new TypeError(`${field} must be a finite number in 0..1`);
  }
  return resolved;
}

export interface PreferenceScorerOptions {
  id: string;
  version?: number;
  priority?: number;
  component?: string;
  /** The component value when the preference matches; defaults to 1. */
  score?: number;
  /** Case-insensitive; blank entries are ignored. */
  values: readonly string[];
}

function createMatchScorer<TCandidate>(
  options: PreferenceScorerOptions,
  read: (candidate: TCandidate) => string | undefined,
  defaultComponent: string,
): Scorer<TCandidate> {
  const wanted = new Set(
    options.values.map(normalise).filter((value) => value.length > 0),
  );
  if (wanted.size === 0) {
    throw new Error(`scorer ${options.id} needs at least one non-empty value`);
  }
  const hit = contribution(options.score, "score");

  return {
    id: options.id,
    version: options.version ?? 1,
    priority: options.priority,
    component: options.component ?? defaultComponent,
    score(candidate: TCandidate): number {
      const value = read(candidate);
      if (value === undefined) return 0;
      return wanted.has(normalise(value)) ? hit : 0;
    },
  };
}

/**
 * The component an edition preference lands in. It is a named constant because
 * the upgrade comparator has to read *this* component to answer "is the edition
 * better", and a second string literal is how the two would drift.
 */
export const EDITION_COMPONENT = "preferred_edition";

export function preferredGroupScorer<TCandidate extends { releaseGroup?: string }>(
  options: PreferenceScorerOptions,
): Scorer<TCandidate> {
  return createMatchScorer(options, (candidate) => candidate.releaseGroup, "preferred_group");
}

export function preferredEditionScorer<TCandidate extends { edition?: string }>(
  options: PreferenceScorerOptions,
): Scorer<TCandidate> {
  return createMatchScorer(options, (candidate) => candidate.edition, EDITION_COMPONENT);
}
