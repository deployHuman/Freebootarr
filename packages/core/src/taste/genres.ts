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
import { GENRE_CATALOGUE } from "./catalogue.js";

/** A genre as a map key: trimmed, lowercase, single-spaced. Blank becomes "". */
export function normaliseGenre(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * A tag that names a family rather than a genre — a chart label like "Metal"
 * or "Electro" — still says something about which gains apply, but less than a
 * tag that names the genre itself: it places the release in the family, not in
 * one of its subgenres. Half the key's weight keeps the family a real signal
 * without letting a broad chart label outrank a precise tag.
 */
export const GENRE_FAMILY_CONFIDENCE = 0.5;

/**
 * Coarse provider labels that name a catalogue group rather than one of its
 * genres. Deezer's chart genres call the electronic family "Electro" and
 * "Dance", hip hop "Rap", and the soul group "R&B"; the aliases join them to
 * the group ids the catalogue already defines.
 */
export const GENRE_FAMILY_ALIAS: Readonly<Record<string, string>> = Object.freeze({
  alternative: "rock",
  electro: "electronic",
  edm: "electronic",
  dance: "electronic",
  rap: "hip-hop",
  "r&b": "soul-funk",
  "soul & funk": "soul-funk",
  "soul and funk": "soul-funk",
});

const GROUP_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  GENRE_CATALOGUE.map((group) => [
    group.id,
    new Set([
      normaliseGenre(group.id),
      normaliseGenre(group.label),
      ...group.genres.map(normaliseGenre),
    ]),
  ]),
);

function familyGroupOf(genre: string): string | null {
  if (Object.hasOwn(GENRE_FAMILY_ALIAS, genre)) return GENRE_FAMILY_ALIAS[genre] ?? null;
  for (const group of GENRE_CATALOGUE) {
    if (normaliseGenre(group.id) === genre || normaliseGenre(group.label) === genre) return group.id;
  }
  return null;
}

function isWordChar(value: string | undefined): boolean {
  return value !== undefined && /[a-z0-9]/.test(value);
}

/** True when `needle` appears in `haystack` as a whole word, not inside one. */
function containsWholeWord(haystack: string, needle: string): boolean {
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    if (!isWordChar(haystack[at - 1]) && !isWordChar(haystack[at + needle.length])) return true;
    from = at + 1;
  }
  return false;
}

/** The strongest gain a tag earns, and which preferred key earned it. */
export interface GenreMatch {
  /** The weighted score: the key's weight, damped for a family-only match. */
  readonly weight: number;
  /** The preferred-genre key that matched. */
  readonly key: string;
  /** True when the tag named a family of the key rather than the genre itself. */
  readonly family: boolean;
}

/**
 * Match one tag against the weighted taste map.
 *
 * `preferred_genres` keys are stems, not exact tags: "metal" is meant to cover
 * power metal, symphonic metal and death metal, and the strongest matching key
 * wins so a specific "power metal" at 4.5 beats a generic "metal" at 4.0. That
 * is the Overture rule and the precise direction: the tag contains the key.
 *
 * The reverse direction is how a coarse chart label meets a specific gain: a
 * release tagged "Metal" on the metal chart earns a "power metal" gain at
 * family confidence, because the chart says it is somewhere in that family.
 * The same applies when the tag names one of the catalogue's groups
 * ("Electro" against a "trance" gain) or a known alias of one. A whole-word
 * check keeps a short family tag from matching inside a longer word.
 */
export function genreMatchFor(
  rawGenre: string,
  preferredGenres: Readonly<Record<string, number>>,
): GenreMatch | null {
  const genre = normaliseGenre(rawGenre);
  if (genre.length === 0) return null;
  const familyGroup = familyGroupOf(genre);
  const members = familyGroup === null ? undefined : GROUP_MEMBERS.get(familyGroup);
  let best: GenreMatch | null = null;
  for (const [rawKey, weight] of Object.entries(preferredGenres)) {
    const key = normaliseGenre(rawKey);
    if (key.length === 0 || typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
      continue;
    }
    const precise = genre === key || genre.includes(key);
    const family =
      !precise &&
      (containsWholeWord(key, genre) || (members !== undefined && members.has(key)));
    if (!precise && !family) continue;
    const candidate: GenreMatch = {
      weight: precise ? weight : weight * GENRE_FAMILY_CONFIDENCE,
      key: rawKey,
      family,
    };
    if (
      best === null ||
      candidate.weight > best.weight ||
      (candidate.weight === best.weight && best.family && !candidate.family)
    ) {
      best = candidate;
    }
  }
  return best;
}

/** The weight a genre name earns, by stem or family match. */
export function genreWeightFor(
  rawGenre: string,
  preferredGenres: Readonly<Record<string, number>>,
): number {
  return genreMatchFor(rawGenre, preferredGenres)?.weight ?? 0;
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
