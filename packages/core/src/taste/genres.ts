/**
 * Genre names, the active taste, and the whole-map merge.
 *
 * `preferred_genres` is one opaque settings value, not a set of dotted leaves.
 * Adding a single genre therefore means reading the map, building a
 * replacement, and writing the map back whole. If two callers each build their
 * replacement from the same snapshot, the second silently undoes the first —
 * `mergeGenreMap` cannot fix that, but it makes the replacement explicit and
 * refuses the inputs that can only be a mistake, so the route and the CLI
 * replace one whole value with a shape that can be validated before it is
 * stored.
 */

import type { ValidationError } from "../settings.js";

/** A genre as a map key: trimmed, lowercase, single-spaced. Blank becomes "". */
export function normaliseGenre(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The weight a genre name earns, by substring.
 *
 * `preferred_genres` keys are stems, not exact tags: "metal" is meant to cover
 * power metal, symphonic metal and death metal, and the strongest matching key
 * wins so a specific "power" at 4.5 beats a generic "metal" at 4.0. This is the
 * behaviour the Overture taste had; an exact lookup silently drops every
 * subgenre, which is the opposite of what the map is for.
 */
export function genreWeightFor(
  rawGenre: string,
  preferredGenres: Readonly<Record<string, number>>,
): number {
  const genre = normaliseGenre(rawGenre);
  if (genre.length === 0) return 0;
  let best = 0;
  for (const [rawKey, weight] of Object.entries(preferredGenres)) {
    const key = normaliseGenre(rawKey);
    if (key.length === 0 || !genre.includes(key)) continue;
    if (typeof weight === "number" && Number.isFinite(weight) && weight > best) best = weight;
  }
  return best;
}

/** One genre the taste actually applies, with where it came from. */
export interface ActiveGenre {
  /** Canonical name — the key in `preferred_genres`. */
  readonly genre: string;
  readonly weight: number;
  /**
   * `default` means the genre came from the weighted map (a click, a default,
   * or an extra that was later given a weight). `extra` means it is present
   * only because it was listed as an extra and has not been weighted yet.
   */
  readonly origin: "default" | "extra";
}

/**
 * The taste that will be applied: map entries in insertion order first, then
 * extras in their own order, de-duplicated, with exclusions removed entirely.
 *
 * An extra the map already holds is not duplicated and keeps the map's weight;
 * an extra the map does not hold weighs 1.0. The result is a fresh array and
 * the inputs are never touched, so a caller can hold a settings object across
 * the call.
 */
export function activeGenres(
  preferredGenres: Readonly<Record<string, number>>,
  extraGenres: readonly string[],
  excludeGenres: readonly string[],
): ActiveGenre[] {
  const excluded = new Set<string>();
  for (const value of excludeGenres) {
    const genre = normaliseGenre(value);
    if (genre.length > 0) excluded.add(genre);
  }

  const active: ActiveGenre[] = [];
  const seen = new Set<string>();

  const consider = (raw: string, weight: unknown, origin: ActiveGenre["origin"]): void => {
    const genre = normaliseGenre(raw);
    if (genre.length === 0 || seen.has(genre) || excluded.has(genre)) return;
    seen.add(genre);
    active.push({ genre, weight: finiteWeight(weight), origin });
  };

  for (const [genre, weight] of Object.entries(preferredGenres)) {
    consider(genre, weight, "default");
  }
  for (const genre of extraGenres) {
    consider(genre, 1.0, "extra");
  }
  return active;
}

/**
 * The stored map is validated when it is written, so a non-finite weight here
 * can only come from a torn write or a caller's fixture. Falling back to 1.0
 * keeps the page renderable; NaN would serialise as `null` and fail the next
 * whole-object validation with no hint of where it came from.
 */
function finiteWeight(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 1.0;
}

export type GenreMap = Record<string, number>;

export type GenreMapMerge =
  | { ok: true; genres: GenreMap }
  | { ok: false; errors: ValidationError[] };

/**
 * Build a replacement for the whole `preferred_genres` map.
 *
 * `current` is copied and re-keyed into canonical names, additions set or
 * overwrite a weight, removals delete a key. The result is a new object; no
 * input is mutated. A genre may not be added and removed in the same call, and
 * a blank name is refused — both are caller bugs, not preferences.
 *
 * This checks the shape, not every bound: the 0..100 ceiling belongs to the
 * settings validator and is deliberately not repeated here, so a weight the
 * store would refuse is refused at the store.
 */
export function mergeGenreMap(
  current: Readonly<Record<string, number>>,
  additions: Readonly<Record<string, number>>,
  removals: readonly string[],
): GenreMapMerge {
  const errors: ValidationError[] = [];
  const genres: GenreMap = {};

  for (const [raw, weight] of Object.entries(current)) {
    const genre = normaliseGenre(raw);
    if (genre.length === 0) {
      errors.push({ path: "preferred_genres", message: "contains a blank genre name" });
      continue;
    }
    genres[genre] = finiteWeight(weight);
  }

  const removed = new Set<string>();
  for (const raw of removals) {
    const genre = normaliseGenre(raw);
    if (genre.length === 0) {
      errors.push({ path: "preferred_genres", message: "a removal must name a genre" });
      continue;
    }
    removed.add(genre);
  }

  for (const [raw, weight] of Object.entries(additions)) {
    const genre = normaliseGenre(raw);
    if (genre.length === 0) {
      errors.push({ path: "preferred_genres", message: "an addition must name a genre" });
      continue;
    }
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
      errors.push({
        path: `preferred_genres.${genre}`,
        message: "weight must be a non-negative finite number",
      });
      continue;
    }
    if (removed.has(genre)) {
      errors.push({
        path: `preferred_genres.${genre}`,
        message: "cannot be added and removed in the same write",
      });
      continue;
    }
    genres[genre] = weight;
  }

  for (const genre of removed) delete genres[genre];

  return errors.length > 0 ? { ok: false, errors } : { ok: true, genres };
}
