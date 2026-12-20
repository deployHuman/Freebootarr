/**
 * The one chunk size for an `IN (…)` built from caller-supplied ids.
 *
 * SQLite's ceiling on bound variables is a build flag, not a number we own, and
 * a request may legally name tens of thousands of ids. Five hundred keeps every
 * statement well inside the smallest common ceiling (32 766) while turning a
 * 100 000-id selection into 200 statements rather than 100 000. Both readers
 * that build such a list import it, so one cannot drift from the other.
 */
export const SQL_PARAMETER_CHUNK = 500;

/** Split a list into chunks; the final chunk may be short. */
export function chunksOf<T>(
  items: readonly T[],
  size: number = SQL_PARAMETER_CHUNK,
): T[][] {
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError("chunk size must be a positive integer");
  }
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/** `?, ?, ?` for one statement; the count is the caller's chunk length. */
export function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}
