/**
 * MusicBrainz ids are how the taste names an artist.
 *
 * A name is display, not identity: two artists share one, a provider renames an
 * artist, and a run report cannot be trusted to spell it the same way twice.
 * The id is the only stable handle, so the seed and blocked lists store ids and
 * resolve names at render time.
 *
 * The accepted shape is the canonical 8-4-4-4-12 hex UUID, case-insensitive.
 * The leniencies a generic UUID parser offers — braces, a `urn:uuid:` prefix, a
 * bare 32-character run, a query string on the end — are refused on purpose: a
 * value the provider will never return is a value that fails at the next
 * lookup, far from the paste that caused it.
 */

const MBID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a canonical MusicBrainz id. Case is ignored; nothing else is. */
export function isMbid(value: unknown): value is string {
  return typeof value === "string" && MBID_PATTERN.test(value);
}

/**
 * The comparison form: trimmed and lower-cased, or "" when the value is not a
 * MusicBrainz id. Two ids that differ only in case are the same artist, so a
 * duplicate or overlap check compares normalised ids, never raw strings.
 */
export function normaliseMbid(value: unknown): string {
  if (typeof value !== "string") return "";
  const candidate = value.trim().toLowerCase();
  return MBID_PATTERN.test(candidate) ? candidate : "";
}
