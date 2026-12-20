/**
 * "1 item", "2 items".
 *
 * Mirrors `packages/core/src/text/plural.ts`: the dashboard cannot import core,
 * so this is the one allowed UI copy of the rule.
 */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Lower-case ASCII id form: `Amélie` and `Amelie` share `amelie`, `AC/DC` is
 * `ac-dc`.
 *
 * Mirrors `asciiSlug` in `packages/core/src/text/names.ts`: the dashboard
 * cannot import core, so this is the one allowed UI copy of the rule. Keep
 * the two in step.
 */
export function asciiSlug(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Search form: lower-case, every run outside `[a-z0-9]+` becomes one space,
 * ends trimmed.
 */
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
