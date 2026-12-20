/** The same shape as an HTML `pattern`, so the input and the store agree. */
export const MBID_PATTERN =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

const CANONICAL_MBID = new RegExp(`^(?:${MBID_PATTERN})$`);

/** The 8-4-4-4-12 hex shape the server stores, not a name and not a URL. */
export function isCanonicalMbid(value: string): boolean {
  return CANONICAL_MBID.test(value.trim());
}

/** MusicBrainz ids are case-insensitive; the stored form is lowercase. */
export function normalizeMbid(value: string): string {
  return value.trim().toLowerCase();
}
