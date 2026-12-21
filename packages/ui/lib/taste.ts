/**
 * The canonical genre name.
 *
 * The settings validator owns this rule. The dashboard cannot import core, so
 * this is the one copy the UI has: the taste page and the settings controls
 * both call it, and a name the server still refuses comes back as a 400 path.
 */
export function canonicalGenre(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** The weight range the server's settings describe for `preferred_genres`. */
export interface GenreWeightBounds {
  min: number;
  max: number;
}

/** A neutral genre weight: the value a new extra starts at and reset returns to. */
export const GENRE_NEUTRAL_WEIGHT = 1;

/** The visible readout for a genre weight: `6×`, `4.5×`. */
export function formatGenreWeight(weight: number): string {
  return Number.isFinite(weight) ? `${String(weight)}×` : "0×";
}

/**
 * The artist search's two client-side bounds. The server refuses a shorter
 * query too, but raising the floor here is what keeps a two-letter prefix from
 * becoming a provider request at all.
 */
export const ARTIST_SEARCH_MIN_CHARS = 3;

/** The quiet period after the last keystroke before a lookup is sent. */
export const ARTIST_SEARCH_DEBOUNCE_MS = 350;

/**
 * The comparison form of an artist name for matching a portrait to a hit.
 * A name is display only, so this never leaves the page; the server does its
 * own folding when it decides whether a portrait is ambiguous.
 */
export function foldArtistName(value: string): string {
  return value.trim().toLowerCase();
}
