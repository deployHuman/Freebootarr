/**
 * Search form for a query and a haystack.
 *
 * Mirrors `normaliseSearch`, `searchTokens` and `matchesTokens` in
 * `packages/ui/lib/text.ts`: the dashboard cannot import core, so the UI keeps
 * the one allowed copy. Keep the two in step.
 */

/** Search form: lower-case, every run outside `[a-z0-9]+` becomes one space, ends trimmed. */
export function normaliseSearch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Split a query into the tokens `matchesTokens` checks. */
export function searchTokens(query: string): string[] {
  return normaliseSearch(query).split(" ").filter((token) => token.length > 0);
}

/** Every token must appear in the normalised haystack; no tokens matches anything. */
export function matchesTokens(haystack: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const text = normaliseSearch(haystack);
  return tokens.every((token) => text.includes(token));
}
