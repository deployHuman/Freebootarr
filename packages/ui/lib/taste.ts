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
