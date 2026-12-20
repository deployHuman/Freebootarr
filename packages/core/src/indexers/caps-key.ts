/**
 * The capability-cache key, alone in its own module.
 *
 * The cache (`caps-cache.ts`) and its durable store (`persist/caps.ts`) both
 * need this rule, and the store is imported *by* the cache. Keeping the rule
 * here means the store depends on nothing that depends on the store, so the
 * two modules have no cycle and neither needs lazy construction to survive
 * import order. A second copy of the format is the one thing that must not
 * happen: `capsCacheKeyParts` and `capsCacheKey` are two directions of one
 * rule, and a row written under a different key is a snapshot nobody finds.
 *
 * The key is `<indexer id>@<origin><pathname>`. The id anchors it to the
 * configured provider; the origin and path keep an edited base URL from
 * inheriting another tracker's snapshot. The query string is deliberately
 * excluded because it can carry an apikey.
 */

/** The two halves of a key, kept beside it in the row so a row is inspectable. */
export interface CapsCacheKeyParts {
  readonly indexerId: string;
  readonly endpoint: string;
}

export function capsCacheKey(indexerId: string, base: URL | string): string {
  const url = typeof base === "string" ? new URL(base) : base;
  return `${indexerId}@${url.origin}${url.pathname}`;
}

/**
 * Splits a key built by `capsCacheKey`. The format has one home — this module —
 * so the store never re-derives it; an id cannot contain `@`, and an origin
 * cannot either.
 */
export function capsCacheKeyParts(key: string): CapsCacheKeyParts {
  const at = key.indexOf("@");
  if (at <= 0 || at === key.length - 1) {
    throw new TypeError(`caps cache key must be <id>@<origin><path> (got "${key}")`);
  }
  return { indexerId: key.slice(0, at), endpoint: key.slice(at + 1) };
}
