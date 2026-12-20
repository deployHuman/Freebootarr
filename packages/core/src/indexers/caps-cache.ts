/**
 * Capability snapshots that outlive the adapter that fetched them.
 *
 * The adapter is built per request, so a snapshot held in its own fields is
 * fetched again by the next request — and a caps outage then looks like every
 * indexer returning nothing. This cache lives at module scope, keyed by the
 * indexer id and its endpoint, so a rebuilt adapter reads the previous
 * document.
 *
 * The policy is last-known-good: once a document has been fetched, a later
 * refresh failure serves it again and marks the result `stale` with the reason.
 * With no previous document there is nothing to serve, so the failure is
 * rethrown and search reports the tracker as unavailable.
 *
 * In memory is the fast path. A durable copy in the `indexer_caps` table is the
 * fallback a restart needs: a cold miss consults the store before it tries the
 * network, and a restored document is always reported stale — it is the
 * previous process's answer, never presented as fresh. A successful load
 * writes the row; a row that cannot be decoded is discarded.
 */

import { stderrLogger } from "../logs/root.js";
import { SqlCapsStore } from "../persist/caps.js";
import { capsCacheKey, capsCacheKeyParts, type CapsCacheKeyParts } from "./caps-key.js";
import type { IndexerCapabilities } from "./types.js";
import { messageOf } from "../errors.js";

// The key rule lives in `caps-key.ts` so the durable store can use it without
// importing this module; re-exported here because it is part of the cache's
// vocabulary and every existing caller imports it from here.
export { capsCacheKey, capsCacheKeyParts, type CapsCacheKeyParts };

const log = stderrLogger("indexer-caps");

/** The parsed capability document, not only the projected capabilities. */
export interface IndexerCapsDocument {
  readonly capabilities: IndexerCapabilities;
  /** The category ids the tracker declared, before canonical projection. */
  readonly declared: ReadonlySet<number>;
}

export interface CapsCacheRead<T> {
  readonly value: T;
  /** Epoch ms of the last successful load. */
  readonly fetchedAt: number;
  /**
   * True when the document is not a fresh load in this process: a refresh
   * failed, or the snapshot was restored from the store.
   */
  readonly stale: boolean;
  readonly lastError: string | null;
}

interface CapsCacheEntry<T> {
  value: T;
  fetchedAt: number;
  lastError: string | null;
  /**
   * True while the entry came from the store and this process has not loaded a
   * document since. A restored entry is never reported fresh, even inside the
   * TTL: nobody in this process has seen the endpoint answer.
   */
  restored: boolean;
}

/** The stored shape: one snapshot and the state it was written with. */
export interface CapsCacheStoredEntry<T> {
  readonly value: T;
  readonly fetchedAt: number;
  readonly lastError: string | null;
}

/**
 * The durable half of the cache. `write` follows a successful load; `read` is
 * consulted only on a cold miss; `clear` exists for test isolation. A store
 * that throws is logged and treated as absent, so persistence can never take
 * search down with it.
 */
export interface CapsCacheStore<T> {
  read(key: string): CapsCacheStoredEntry<T> | null;
  write(key: string, entry: CapsCacheStoredEntry<T>): void;
  clear(): void;
}

export interface CapsCacheGetOptions<T> {
  readonly now: number;
  readonly ttlMs: number;
  readonly load: () => Promise<T>;
}

export interface CapsCacheRefreshOptions<T> {
  readonly now: number;
  readonly load: () => Promise<T>;
}

function readOf<T>(
  entry: CapsCacheEntry<T>,
  stale: boolean,
  lastError: string | null,
): CapsCacheRead<T> {
  return {
    value: entry.value,
    fetchedAt: entry.fetchedAt,
    stale,
    lastError,
  };
}

/**
 * Why a restored document is stale even when its `fetchedAt` is recent: it is
 * the previous process's answer, and saying so is the difference between "this
 * is current" and "this is what we last knew".
 */
function restoredError<T>(stored: CapsCacheStoredEntry<T>): string {
  const when = new Date(stored.fetchedAt).toISOString();
  const restored = `restored from the previous process; the last successful fetch was ${when}`;
  return stored.lastError === null ? restored : `${restored} (last error: ${stored.lastError})`;
}

export class CapsCache<T> {
  readonly #entries = new Map<string, CapsCacheEntry<T>>();
  readonly #inflight = new Map<string, Promise<CapsCacheRead<T>>>();
  readonly #store: CapsCacheStore<T> | undefined;

  /** The store is optional: a test can keep the cache purely in memory. */
  constructor(store?: CapsCacheStore<T>) {
    this.#store = store;
  }

  /**
   * A fresh document, or a successful refresh, or the previous document marked
   * stale when the refresh failed. One call per key is in flight at a time, so
   * two concurrent searches do not both pay for a caps request.
   *
   * On a cold miss the store is consulted before the network: after a restart
   * the last-known-good document answers the first search even if the caps
   * endpoint is dead, and it is marked stale so nobody mistakes it for fresh.
   */
  async get(key: string, options: CapsCacheGetOptions<T>): Promise<CapsCacheRead<T>> {
    let entry = this.#entries.get(key);

    if (entry === undefined) {
      const restored = this.#restore(key);
      if (restored !== null) {
        entry = restored.entry;
        return readOf(entry, true, restored.message);
      }
    }

    if (
      entry !== undefined &&
      options.now >= entry.fetchedAt &&
      options.now - entry.fetchedAt < options.ttlMs
    ) {
      if (entry.restored) return readOf(entry, true, entry.lastError);
      return readOf(entry, false, null);
    }

    try {
      return await this.refresh(key, options);
    } catch (error) {
      // Last-known-good is the whole point: a failed refresh is a warning on
      // the existing document, not an empty search.
      if (entry === undefined) throw error;
      return readOf(entry, true, messageOf(error));
    }
  }

  /** Bypasses the TTL, for a self-test that must prove the endpoint works now. */
  async refresh(
    key: string,
    options: CapsCacheRefreshOptions<T>,
  ): Promise<CapsCacheRead<T>> {
    const inflight = this.#inflight.get(key);
    if (inflight !== undefined) return inflight;

    const pending = (async (): Promise<CapsCacheRead<T>> => {
      try {
        // `Promise.resolve().then` turns a loader that throws synchronously
        // into a rejected promise after the inflight entry exists, so the
        // finally below always clears it.
        const value = await Promise.resolve().then(options.load);
        const entry: CapsCacheEntry<T> = {
          value,
          fetchedAt: options.now,
          lastError: null,
          restored: false,
        };
        this.#entries.set(key, entry);
        this.#persist(key, entry);
        return readOf(entry, false, null);
      } catch (error) {
        const previous = this.#entries.get(key);
        if (previous !== undefined) previous.lastError = messageOf(error);
        throw error;
      } finally {
        this.#inflight.delete(key);
      }
    })();

    this.#inflight.set(key, pending);
    return pending;
  }

  clear(key?: string): void {
    if (key === undefined) this.#entries.clear();
    else this.#entries.delete(key);
  }

  /** A stored document, copied into memory, or null when there is none. */
  #restore(key: string): { entry: CapsCacheEntry<T>; message: string } | null {
    if (this.#store === undefined) return null;

    let stored: CapsCacheStoredEntry<T> | null;
    try {
      stored = this.#store.read(key);
    } catch (error) {
      log.warn("stored capability snapshot could not be read", {
        key,
        error: messageOf(error),
      });
      return null;
    }
    if (stored === null) return null;

    const message = restoredError(stored);
    const entry: CapsCacheEntry<T> = {
      value: stored.value,
      fetchedAt: stored.fetchedAt,
      lastError: message,
      restored: true,
    };
    this.#entries.set(key, entry);
    return { entry, message };
  }

  /** A store failure is a warning, never a lost search. */
  #persist(key: string, entry: CapsCacheEntry<T>): void {
    if (this.#store === undefined) return;
    try {
      this.#store.write(key, entry);
    } catch (error) {
      log.warn("capability snapshot could not be persisted", {
        key,
        error: messageOf(error),
      });
    }
  }
}

const PROCESS_STORE = new SqlCapsStore();
const PROCESS_CACHE = new CapsCache<IndexerCapsDocument>(PROCESS_STORE);

/**
 * The process-wide cache every Torznab adapter shares, durably backed by the
 * `indexer_caps` table. Both objects are constructed at import: the store's
 * module depends on `caps-key.ts`, never on this one, so there is no cycle left
 * to break with lazy initialisation.
 */
export function indexerCapsCache(): CapsCache<IndexerCapsDocument> {
  return PROCESS_CACHE;
}

/** Test isolation: drop the memory entries and the durable snapshots. */
export function resetIndexerCapsCache(): void {
  PROCESS_CACHE.clear();
  PROCESS_STORE.clear();
}
