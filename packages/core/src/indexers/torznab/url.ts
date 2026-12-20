/**
 * Link resolution for feed items and download links.
 *
 * A feed is untrusted input, so a relative href is resolved against the
 * configured endpoint and only http(s) and magnet links survive. Anything else
 * is treated as absent rather than fetched.
 */

export function absoluteOrNull(href: string, base: URL): string | null {
  const trimmed = href.trim();
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed, base);
    if (
      url.protocol !== "http:" &&
      url.protocol !== "https:" &&
      url.protocol !== "magnet:"
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}
