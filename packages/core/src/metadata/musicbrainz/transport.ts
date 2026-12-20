/**
 * MusicBrainz transport, cache and refusal translation.
 *
 * No Servarr proxy sits in front of this: a proxy is a single point that takes
 * every install down at once. This module owns translation, not policy: the
 * shared client bounds, locks and re-reads every exchange, and the cache serves
 * the provider's raw payload so a fixed parser applies to an already cached
 * answer.
 */

import { CONFIG } from "../../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../../http/index.js";
import { blockReasonFor, defaultBlockMs } from "../../persist/provider-blocks.js";
import { attributeRefusal, providerQueueFor } from "../../provider-pacing.js";
import { stripTrailingSlash } from "../../text/values.js";
import { PayloadCache, type CachedPayload } from "../cache.js";
import { SerialThrottle } from "../throttle.js";
import { ProviderError } from "../types.js";
import {
  DEFAULT_MUSICBRAINZ_BASE_URL,
  DEFAULT_MUSICBRAINZ_CACHE_MAX_BYTES,
  DEFAULT_MUSICBRAINZ_CACHE_MAX_ENTRIES,
  DEFAULT_MUSICBRAINZ_CACHE_TTL_MS,
  DEFAULT_MUSICBRAINZ_SEARCH_CACHE_TTL_MS,
  MUSICBRAINZ_PROVIDER_ID,
  type MusicBrainzOptions,
} from "./constants.js";

/** A transport refusal, not a malformed answer or a wrong credential. */
function isProviderOutage(error: unknown): boolean {
  return (
    ProviderError.is(error) &&
    (error.kind === "unavailable" || error.kind === "rate-limited")
  );
}

export class MusicBrainzTransport {
  readonly searchCacheTtlMs: number;

  private readonly providerId = MUSICBRAINZ_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly throttle: SerialThrottle;
  private readonly now: () => number;
  private readonly http: HttpClient;
  private readonly cache: PayloadCache;
  /** One in-flight request per cache key, so concurrent callers share the answer. */
  private readonly inflight = new Map<string, Promise<CachedPayload>>();

  constructor(options: MusicBrainzOptions) {
    const userAgent = typeof options?.userAgent === "string" ? options.userAgent.trim() : "";
    if (userAgent === "") {
      throw new TypeError(
        "A MusicBrainz User-Agent is required: MusicBrainz rejects requests without a user agent, so set one like \"Freebootarr/0.1 ( https://example.invalid/contact )\".",
      );
    }

    const baseUrl = stripTrailingSlash((options.baseUrl ?? DEFAULT_MUSICBRAINZ_BASE_URL));
    if (baseUrl === "") throw new TypeError("baseUrl must be a non-empty URL");
    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(baseUrl);
    } catch {
      throw new TypeError(`baseUrl must be an absolute URL (got "${baseUrl}")`);
    }
    if (parsedBaseUrl.protocol !== "http:" && parsedBaseUrl.protocol !== "https:") {
      throw new TypeError("baseUrl must use http or https");
    }

    const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_MUSICBRAINZ_CACHE_TTL_MS;
    if (!Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) {
      throw new RangeError("cacheTtlMs must be a non-negative finite number");
    }
    const cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_MUSICBRAINZ_CACHE_MAX_ENTRIES;
    if (!Number.isInteger(cacheMaxEntries) || cacheMaxEntries < 1) {
      throw new RangeError("cacheMaxEntries must be a positive integer");
    }
    const cacheMaxBytes = options.cacheMaxBytes ?? DEFAULT_MUSICBRAINZ_CACHE_MAX_BYTES;
    if (!Number.isFinite(cacheMaxBytes) || cacheMaxBytes < 1) {
      throw new RangeError("cacheMaxBytes must be a positive finite number");
    }
    const searchCacheTtlMs =
      options.searchCacheTtlMs ?? DEFAULT_MUSICBRAINZ_SEARCH_CACHE_TTL_MS;
    if (!Number.isFinite(searchCacheTtlMs) || searchCacheTtlMs < 0) {
      throw new RangeError("searchCacheTtlMs must be a non-negative finite number");
    }
    this.searchCacheTtlMs = searchCacheTtlMs;
    const timeoutMs = options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }

    this.baseUrl = baseUrl;
    this.now = options.now ?? Date.now;
    // One queue per host, not per client: the new-release source and the
    // artist-genre sweep reach the same host, and MusicBrainz measures the rate
    // for the whole source address. A private throttle here would be the third
    // polite client that together looks like one impolite one.
    this.throttle =
      options.throttle instanceof SerialThrottle
        ? options.throttle
        : providerQueueFor(this.baseUrl, options.throttle);
    this.cache = new PayloadCache({
      ttlMs: cacheTtlMs,
      maxEntries: cacheMaxEntries,
      maxBytes: cacheMaxBytes,
      enabled: options.cache !== false,
      now: this.now,
      ...(options.cacheStore === undefined
        ? {}
        : {
            store: options.cacheStore,
            provider: this.providerId,
            ...(options.cacheStaleMaxAgeMs === undefined
              ? {}
              : { staleMaxAgeMs: options.cacheStaleMaxAgeMs }),
          }),
    });
    // No blind retries: MusicBrainz's pacing is the serial queue plus a
    // queue-wide defer when it asks for one, and a transport retry would
    // bypass both — hammering the host it is trying not to hammer.
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      headers: { accept: "application/json" },
      timeoutMs,
      retries: 0,
      fetch: options.fetch,
      now: this.now,
      userAgent,
    });
  }

  forget(key: string): void {
    this.cache.forget(key);
  }

  async cachedPayload(
    key: string,
    load: () => Promise<unknown>,
    ttlMs?: number,
  ): Promise<CachedPayload> {
    const cached = this.cache.read(key);
    if (cached !== null) return cached;
    const pending = this.inflight.get(key);
    if (pending !== undefined) return pending;

    const request = this.loadIntoCache(key, load, ttlMs).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, request);
    return request;
  }

  private async loadIntoCache(
    key: string,
    load: () => Promise<unknown>,
    ttlMs: number | undefined,
  ): Promise<CachedPayload> {
    try {
      const payload = await load();
      return this.cache.write(key, payload, this.now(), ttlMs);
    } catch (error) {
      // A payload that already answered this entity is a better answer than a
      // refusal from a busy host; the entry keeps its original fetch time.
      if (isProviderOutage(error)) {
        const stale = this.cache.readStale(key);
        if (stale !== null) return stale;
      }
      throw error;
    }
  }

  async fetchJson(path: string, params: URLSearchParams): Promise<unknown> {
    return this.throttle.run(() => this.requestJson(path, params));
  }

  private async requestJson(path: string, params: URLSearchParams): Promise<unknown> {
    const query = new URLSearchParams(params);
    query.set("fmt", "json");
    const url = `${this.baseUrl}/${path}?${query.toString()}`;

    try {
      return await this.http.getJson(url);
    } catch (cause) {
      if (!HttpError.is(cause)) throw cause;
      throw this.translate(cause, path);
    }
  }

  /**
   * Record what kind of refusal this was, and say so in the error.
   *
   * The distinction `attributeRefusal` draws is the whole point of this method:
   * `throttled` is the provider telling us we were too fast, `degraded` is the
   * provider being unwell, and `blocked` is the address being refused. The three
   * arrive as the same `unavailable` or `rate-limited` over the wire, so without
   * this the operator cannot tell a pace they chose from an outage they did not.
   */
  private attribute(error: HttpError, path: string, cause: { cause: unknown }): ProviderError {
    const status = error.status;
    const retryAfterMs = error.retryAfterMs;
    const fault = blockReasonFor({
      kind: error.kind === "rate-limited" ? "rate-limited" : "unavailable",
      status,
      retryAfterMs,
    });
    // The queue pauses **first** and unconditionally. Pausing is what stops this
    // process asking again; persisting is what stops the *next* process asking
    // again. Reversing the two — as an earlier version did — meant a database
    // that could not take the row also silently dropped the in-memory pause, so
    // the client kept hammering the host it was trying not to hammer.
    const faultWaitMs =
      retryAfterMs !== null && retryAfterMs > 0
        ? retryAfterMs
        : fault === null
          ? 0
          : defaultBlockMs(fault);
    if (faultWaitMs > 0) this.throttle.defer(faultWaitMs);

    let pausedUntil: string | null = null;
    if (fault !== null) {
      try {
        const block = attributeRefusal(this.providerId, {
          kind: error.kind === "rate-limited" ? "rate-limited" : "unavailable",
          status,
          retryAfterMs,
        });
        if (block !== null) pausedUntil = new Date(block.until).toISOString();
      } catch {
        // Recording a block is best-effort: a database that cannot take the row
        // must not turn a provider refusal into a crash. The pause above already
        // happened, so this process is still polite.
      }
    }

    const kind = error.kind === "rate-limited" ? "rate-limited" : "unavailable";
    const message =
      status === null
        ? // No HTTP status at all: the request never got an answer, so "unwell"
          // (a 5xx) or "refused this address" (a 403) would both be a lie.
          `MusicBrainz could not be reached for ${path}`
        : fault === "blocked"
          ? `MusicBrainz refused this address for ${path} (${status})`
          : fault === "degraded"
            ? `MusicBrainz is unwell for ${path} (${status})`
            : status >= 500
              ? // A 5xx carrying Retry-After is the service saying "busy", not
                // an accusation that the caller asked too often. Blaming the
                // operator's pace sends them tuning a number that is fine.
                `MusicBrainz is busy for ${path} (${status}); it asked to wait`
              : `MusicBrainz rate-limited ${path}`;
    return new ProviderError(kind, message, {
      ...cause,
      status,
      retryAfterMs,
      fault,
      pausedUntil,
    });
  }

  /**
   * The transport vocabulary into the provider one. Two rules are the
   * provider's, not the transport's: a 404 is a `missing` fact, and 503 is how
   * MusicBrainz throttles, so a `Retry-After` defers the whole queue and not
   * just the call that saw it.
   */
  private translate(error: HttpError, path: string): ProviderError {
    const status = error.status;
    const cause = { cause: error };

    if (error.kind === "auth") {
      return new ProviderError("auth", `MusicBrainz refused the request for ${path}`, {
        ...cause,
        status,
      });
    }
    // A rate limit or an outage is the only pair that needs attribution: both
    // mean "come back later", and only one of them means we were too fast.
    if (error.kind === "rate-limited" || error.kind === "unreachable") {
      return this.attribute(error, path, cause);
    }
    if (status === 404 || status === 410) {
      return new ProviderError("missing", `MusicBrainz has no ${path}`, {
        ...cause,
        status,
      });
    }
    if (error.kind === "unsupported" || error.kind === "blocked-host") {
      // The URL never became a request this client may make: that is a broken
      // baseUrl, not a provider outage.
      return new ProviderError(
        "unavailable",
        `MusicBrainz request for ${path} was refused by the transport`,
        { ...cause, status },
      );
    }
    return new ProviderError(
      "invalid-response",
      `MusicBrainz returned a payload for ${path} that cannot be used`,
      { ...cause, status },
    );
  }
}
