/**
 * Reading a value out of an untrusted payload, one way.
 *
 * Every adapter, planner and reader faces the same three questions about a JSON
 * field: is it text at all, is it text with nothing in it, and what is it
 * without the whitespace someone put around it. Answered by hand, "missing" and
 * "empty" and "not a string" drift: one adapter treats `"  "` as a value and
 * another as absent, and a `null` becomes the string `"null"` in a third.
 *
 * These are the three answers, named:
 *
 * - `trimmedText` — `""` for anything that is not a non-blank string. For a
 *   field whose absence is simply an empty value.
 * - `optionalText` — `null` for anything that is not a non-blank string. For a
 *   field whose absence is a decision ("no album", "no API key").
 * - `stripTrailingSlash` — a base URL with one spelling. Nine call sites wrote
 *   this by hand in three variants; three of them trimmed first and the rest did
 *   not, so `" https://x/ "` was a different base URL depending on which module
 *   read it.
 *
 * Nothing here is a parser: what a value *means* stays with the module that
 * knows the schema.
 */

/** True when the value is a string with at least one character; whitespace counts. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** True when the value is a string with something other than whitespace in it. */
export function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Text with the surrounding whitespace removed; `""` when it is not text at all. */
export function trimmedText(value: unknown): string {
  return isNonBlankString(value) ? value.trim() : "";
}

/** Text with the surrounding whitespace removed, or null when there is none. */
export function optionalText(value: unknown): string | null {
  const text = trimmedText(value);
  return text.length === 0 ? null : text;
}

/**
 * A base URL with no trailing slashes, and with the spaces someone pasted around
 * it removed. `/` stays `/` — stripping it would leave an empty base and turn
 * every request into a path on the current origin.
 */
export function stripTrailingSlash(value: string): string {
  const trimmed = value.trim();
  const bare = trimmed.replace(/\/+$/, "");
  return bare.length === 0 ? "/" : bare;
}

/**
 * A path with either slash as `/`, repeated slashes collapsed, and no trailing
 * slash. Server paths and relative file paths are compared after this, so a
 * Windows answer and a POSIX one name the same file.
 */
export function normalisePortablePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/{2,}/g, "/").replace(/\/+$/, "");
}
