/**
 * Construction options for the Torznab/Newznab adapter.
 *
 * Kept apart from the adapter facade so a caller's option surface is readable
 * on its own: every tunable is injected, never read from a hidden global, and
 * the operational defaults still come from `config/` in the constructor.
 */

import type { ThrottleClock } from "../../http/index.js";
import type { CapsCache, IndexerCapsDocument } from "../caps-cache.js";
import type { IndexerPrivacy, IndexerProtocol } from "../types.js";

/** Injectable so a test can answer without a socket; defaults to global fetch. */
export type IndexerFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TorznabIndexerOptions {
  readonly id: string;
  readonly name: string;
  /** The `api` endpoint, or a full URL that already carries an apikey. */
  readonly url: string;
  readonly apiKey?: string | undefined;
  readonly privacy: IndexerPrivacy;
  /** Defaults to torrent; a Newznab endpoint serving NZBs sets usenet. */
  readonly protocol?: IndexerProtocol | undefined;
  readonly fetch?: IndexerFetchLike | undefined;
  /** Injected clock for the capabilities cache. */
  readonly now?: (() => number) | undefined;
  readonly capabilitiesTtlMs?: number | undefined;
  /**
   * Serial spacing for this indexer. Defaults to
   * `CONFIG.provider.requestIntervalMs`, the one interval this build declares;
   * the pacer itself is process-wide and keyed by indexer id, so rebuilding the
   * adapter does not reset it.
   */
  readonly requestIntervalMs?: number | undefined;
  /**
   * Clock the pacer waits on. Tests inject one; production uses the system
   * clock. When both `now` and `sleep` are supplied they are used together, so
   * a single fake pair drives the capabilities TTL, the pace and retry backoff.
   */
  readonly paceClock?: ThrottleClock | undefined;
  /**
   * Capability cache. Defaults to the process-wide one, which is what lets a
   * rebuilt adapter reuse the last snapshot.
   */
  readonly capsCache?: CapsCache<IndexerCapsDocument> | undefined;
  /**
   * Extra hosts a download link may point at, beyond the indexer's own origin.
   *
   * A feed is untrusted input, so a link that leaves the indexer's origin is
   * refused unless the operator names the host here. That keeps a compromised
   * or malicious indexer from aiming the server at a private address, while
   * still allowing a tracker that serves downloads from its own CDN.
   */
  readonly downloadHosts?: readonly string[] | undefined;
  /**
   * Hard ceiling on one HTTP exchange. Defaults to
   * `CONFIG.indexer.requestTimeoutSeconds`, the key an operator tunes.
   */
  readonly timeoutMs?: number | undefined;
  /** Retries for an idempotent read; defaults to `CONFIG.indexer.retryCount`. */
  readonly retries?: number | undefined;
  /** Injected so a test never waits on a real backoff. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Injected so a test can pin the jitter. */
  readonly random?: (() => number) | undefined;
}
