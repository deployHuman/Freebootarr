/**
 * The bounded payload cache the metadata adapters share.
 *
 * A provider answers slowly and its payloads are stable for hours, so an
 * adapter keeps the raw response beside the parsed view instead of asking
 * twice. Two ceilings are needed because neither is a memory bound on its own:
 * the entry count stops thousands of tiny payloads, and the byte budget stops a
 * few very large ones. A single payload bigger than the whole budget is served
 * once and not kept — caching it would mean either breaking the budget or
 * evicting everything else for the least likely thing to be asked for again.
 *
 * The cache stores what the provider said, not what we parsed: a parse bug
 * fixed later then applies to a payload already in the cache, and a payload
 * that fails to parse can be forgotten without touching the rest.
 */

/**
 * The entry ceiling every metadata cache starts from.
 *
 * The byte budget is the real memory bound; the entry count is what stops a
 * provider that answers thousands of tiny payloads. One number, imported by the
 * three adapters, so "the same ceiling" is a fact rather than three literals.
 */
export const DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES = 500;

/**
 * How long an expired payload may still stand in during a provider outage.
 *
 * A fresh answer is the cache's contract; an expired one served only after a
 * transport refusal is a trade a person would take every time, because the
 * alternative is a failed album. Thirty days is long enough to cover an outage
 * and a backfill retry loop, and short enough that a wrong answer ages out.
 */
export const DEFAULT_PAYLOAD_CACHE_STALE_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

export interface CachedPayload {
  readonly payload: unknown;
  readonly fetchedAtMs: number;
  readonly expiresAtMs: number;
  /** The size `approximateBytes` measured when the entry was stored. */
  readonly bytes: number;
}

export interface PayloadCachePruneOptions {
  readonly now: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly staleMaxAgeMs: number;
}

/**
 * The persistent second level behind the in-memory cache.
 *
 * Synchronous because the store it wraps is SQLite on the same connection the
 * rest of the kernel uses; a network-backed store would have needed a different
 * cache. A store that throws is ignored: the cache is an optimisation and must
 * never turn a lookup into a failure.
 */
export interface PayloadCacheStore {
  read(provider: string, key: string): CachedPayload | null;
  write(provider: string, key: string, entry: CachedPayload): void;
  forget(provider: string, key: string): void;
  prune(provider: string, options: PayloadCachePruneOptions): void;
}

export interface PayloadCacheOptions {
  readonly ttlMs: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
  /** Clock for expiry; injected so tests never wait. */
  readonly now?: () => number;
  /** False serves nothing and keeps nothing; for a caller that wants no cache. */
  readonly enabled?: boolean;
  /** Persistent second level; needs `provider`. Absent keeps the cache in memory. */
  readonly store?: PayloadCacheStore;
  /** The namespace this cache files its rows under in `store`. */
  readonly provider?: string;
  /** Oldest `fetchedAt` still served by `readStale`; defaults to 30 days. */
  readonly staleMaxAgeMs?: number;
}

/**
 * A cheap size for a parsed payload: every string counts its characters and
 * every node a small constant. It is deliberately not `JSON.stringify(value)`
 * — measuring a payload must not allocate a second copy of it — and it stops
 * as soon as the total passes `ceiling`, because the only decision the number
 * feeds is "does this fit". Node and depth caps keep a hostile payload from
 * turning the measurement into its own denial of service.
 */
export function approximateBytes(value: unknown, ceiling: number): number {
  const NODE_BYTES = 16;
  const MAX_NODES = 200_000;
  let total = 0;
  let nodes = 0;
  const pending: unknown[] = [value];

  while (pending.length > 0) {
    if (total > ceiling || nodes > MAX_NODES) return total;
    const current = pending.pop();
    nodes += 1;
    total += NODE_BYTES;

    if (typeof current === "string") {
      total += current.length;
    } else if (typeof current === "number" || typeof current === "boolean") {
      total += 8;
    } else if (Array.isArray(current)) {
      const take = Math.min(current.length, MAX_NODES - pending.length);
      total += take * 8;
      for (let index = 0; index < take; index += 1) pending.push(current[index]);
    } else if (typeof current === "object" && current !== null) {
      for (const [key, item] of Object.entries(current)) {
        total += key.length;
        if (pending.length < MAX_NODES) pending.push(item);
      }
    }
  }

  return total;
}

export class PayloadCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly store: PayloadCacheStore | undefined;
  private readonly provider: string | null;
  private readonly staleMaxAgeMs: number;
  private bytes = 0;
  private readonly entries = new Map<string, CachedPayload>();

  constructor(options: PayloadCacheOptions) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs < 0) {
      throw new RangeError("cache ttl must be a non-negative finite number");
    }
    if (!Number.isInteger(options.maxEntries) || options.maxEntries < 1) {
      throw new RangeError("cache maxEntries must be a positive integer");
    }
    if (!Number.isFinite(options.maxBytes) || options.maxBytes < 1) {
      throw new RangeError("cache maxBytes must be a positive finite number");
    }
    const staleMaxAgeMs = options.staleMaxAgeMs ?? DEFAULT_PAYLOAD_CACHE_STALE_MAX_AGE_MS;
    if (!Number.isFinite(staleMaxAgeMs) || staleMaxAgeMs < 0) {
      throw new RangeError("cache staleMaxAgeMs must be a non-negative finite number");
    }
    const provider = typeof options.provider === "string" ? options.provider.trim() : "";
    if (options.store !== undefined && provider === "") {
      throw new TypeError("a persistent cache store needs a provider namespace");
    }
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
    this.maxBytes = options.maxBytes;
    this.enabled = options.enabled !== false && options.ttlMs > 0;
    this.now = options.now ?? Date.now;
    this.store = options.store;
    this.provider = options.store !== undefined ? provider : null;
    this.staleMaxAgeMs = staleMaxAgeMs;
  }

  read(key: string): CachedPayload | null {
    if (!this.enabled) return null;
    const now = this.now();
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      if (entry.expiresAtMs > now) return entry;
      this.evictMemory(key);
    }
    const stored = this.readStored(key);
    if (stored === null || stored.expiresAtMs <= now) return null;
    this.keepInMemory(key, stored);
    return stored;
  }

  /**
   * An expired payload that is still young enough to stand in while the
   * provider is unreachable. Only a caller that already saw the transport
   * refusal may use this: the entry keeps its original `fetchedAt`, so the
   * record still says how old the answer is.
   */
  readStale(key: string): CachedPayload | null {
    if (!this.enabled) return null;
    const cutoff = this.now() - this.staleMaxAgeMs;
    const entry = this.entries.get(key) ?? this.readStored(key);
    if (entry === null || entry === undefined || entry.fetchedAtMs < cutoff) return null;
    return entry;
  }

  /**
   * Stores a payload fetched at `fetchedAtMs` and returns it either way, so the
   * caller has the `fetchedAt` to stamp on the entity even when nothing was
   * kept. `ttlMs` overrides the cache's own TTL for a payload with a different
   * shelf life (a search ranking, say).
   */
  write(
    key: string,
    payload: unknown,
    fetchedAtMs: number,
    ttlMs: number = this.ttlMs,
  ): CachedPayload {
    const ttl = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : this.ttlMs;
    const entry: CachedPayload = {
      payload,
      fetchedAtMs,
      expiresAtMs: fetchedAtMs + ttl,
      bytes: approximateBytes(payload, this.maxBytes),
    };
    if (!this.enabled || entry.bytes > this.maxBytes) return entry;

    this.keepInMemory(key, entry);
    const store = this.store;
    const provider = this.provider;
    if (store !== undefined && provider !== null) {
      this.attempt(() => store.write(provider, key, entry));
      this.attempt(() =>
        store.prune(provider, {
          now: this.now(),
          maxEntries: this.maxEntries,
          maxBytes: this.maxBytes,
          staleMaxAgeMs: this.staleMaxAgeMs,
        }),
      );
    }
    return entry;
  }

  forget(key: string): void {
    this.evictMemory(key);
    const store = this.store;
    const provider = this.provider;
    if (store !== undefined && provider !== null) {
      this.attempt(() => store.forget(provider, key));
    }
  }

  private evictMemory(key: string): void {
    const existing = this.entries.get(key);
    if (existing === undefined) return;
    this.entries.delete(key);
    this.bytes -= existing.bytes;
  }

  private keepInMemory(key: string, entry: CachedPayload): void {
    this.evictMemory(key);
    if (entry.bytes > this.maxBytes) return;
    while (
      this.entries.size >= this.maxEntries ||
      this.bytes + entry.bytes > this.maxBytes
    ) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.evictMemory(oldest.value);
    }
    this.entries.set(key, entry);
    this.bytes += entry.bytes;
  }

  private readStored(key: string): CachedPayload | null {
    const store = this.store;
    const provider = this.provider;
    if (store === undefined || provider === null) return null;
    try {
      return store.read(provider, key);
    } catch {
      return null;
    }
  }

  private attempt(operation: () => void): void {
    try {
      operation();
    } catch {
      // The cache is an optimisation; a store failure must not fail a lookup.
    }
  }
}
