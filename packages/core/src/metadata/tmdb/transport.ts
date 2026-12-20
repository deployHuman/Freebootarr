/**
 * TMDB transport, credential handling, cache and refusal translation.
 *
 * The transport owns the one shared HTTP client, the serial throttle, the
 * bounded payload cache and the v3-key/v4-token distinction, so parsing and
 * request building stay free of transport policy and every refusal is mapped
 * into the provider vocabulary in one place.
 */

import { CONFIG } from "../../config/index.js";
import { createHttpClient, type HttpClient } from "../../http/index.js";
import type { Logger } from "../../logs/logger.js";
import { loggerFor } from "../../logs/root.js";
import {
  INVALID_LANGUAGE_MESSAGE,
  isValidLanguageTag,
} from "../../locales.js";
import { stripTrailingSlash } from "../../text/values.js";
import { PayloadCache } from "../cache.js";
import { translateProviderHttpError } from "../http-error.js";
import { SerialThrottle } from "../throttle.js";
import type { ProviderError } from "../types.js";
import {
  DEFAULT_TMDB_BASE_URL,
  DEFAULT_TMDB_CACHE_MAX_BYTES,
  DEFAULT_TMDB_CACHE_MAX_ENTRIES,
  DEFAULT_TMDB_LANGUAGE,
  TMDB_PROVIDER_ID,
  type TmdbOptions,
} from "./constants.js";

type TmdbAuth = { readonly kind: "key"; readonly value: string } | { readonly kind: "token"; readonly value: string };

export class TmdbTransport {
  readonly language: string;

  private readonly auth: TmdbAuth;
  private readonly baseUrl: string;
  private readonly throttle: SerialThrottle;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly http: HttpClient;
  private readonly cache: PayloadCache;

  constructor(options: TmdbOptions) {
    const apiKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
    const readAccessToken =
      typeof options?.readAccessToken === "string" ? options.readAccessToken.trim() : "";
    if (apiKey === "" && readAccessToken === "") {
      throw new TypeError(
        "A TMDB credential is required: set apiKey to a v3 key or readAccessToken to a v4 Read Access Token from the account's API settings.",
      );
    }
    if (apiKey !== "" && readAccessToken !== "") {
      throw new TypeError("Set either a TMDB v3 apiKey or a readAccessToken, never both");
    }
    const auth: TmdbAuth =
      apiKey !== ""
        ? { kind: "key", value: apiKey }
        : { kind: "token", value: readAccessToken };

    const baseUrl = stripTrailingSlash((options.baseUrl ?? DEFAULT_TMDB_BASE_URL));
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

    const language = (options.language ?? DEFAULT_TMDB_LANGUAGE).trim();
    if (!isValidLanguageTag(language)) throw new TypeError(`language ${INVALID_LANGUAGE_MESSAGE}`);

    const cacheTtlMs = options.cacheTtlMs ?? CONFIG.provider.cacheTtlMs.default;
    if (!Number.isFinite(cacheTtlMs) || cacheTtlMs < 0) {
      throw new RangeError("cacheTtlMs must be a non-negative finite number");
    }
    const cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_TMDB_CACHE_MAX_ENTRIES;
    if (!Number.isInteger(cacheMaxEntries) || cacheMaxEntries < 1) {
      throw new RangeError("cacheMaxEntries must be a positive integer");
    }
    const cacheMaxBytes = options.cacheMaxBytes ?? DEFAULT_TMDB_CACHE_MAX_BYTES;
    if (!Number.isFinite(cacheMaxBytes) || cacheMaxBytes < 1) {
      throw new RangeError("cacheMaxBytes must be a positive finite number");
    }
    const requestIntervalMs =
      options.requestIntervalMs ?? CONFIG.provider.requestIntervalMs.default;
    if (!Number.isFinite(requestIntervalMs) || requestIntervalMs < 0) {
      throw new RangeError("requestIntervalMs must be a non-negative finite number");
    }
    const timeoutMs = options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }

    this.auth = auth;
    this.baseUrl = baseUrl;
    this.language = language;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? loggerFor("metadata.tmdb");
    this.throttle = new SerialThrottle({ intervalMs: requestIntervalMs });
    this.cache = new PayloadCache({
      ttlMs: cacheTtlMs,
      maxEntries: cacheMaxEntries,
      maxBytes: cacheMaxBytes,
      now: this.now,
    });
    // No transport retries: the serial throttle plus a queue-wide defer on a
    // Retry-After is this provider's retry policy, and a second, blind curve
    // underneath it would bypass the pacing it exists to keep.
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      headers: { accept: "application/json" },
      timeoutMs,
      retries: 0,
      fetch: options.fetch,
      now: this.now,
    });
  }

  forget(key: string): void {
    this.cache.forget(key);
  }

  async cachedPayload(
    key: string,
    path: string,
    params: URLSearchParams,
  ): Promise<{ readonly payload: unknown; readonly fetchedAtMs: number }> {
    const cached = this.cache.read(key);
    if (cached !== null) {
      this.logger.debug("answered from the payload cache", { provider: TMDB_PROVIDER_ID, path });
      return cached;
    }
    const payload = await this.fetchJson(path, params);
    return this.cache.write(key, payload, this.now());
  }

  async fetchJson(path: string, params: URLSearchParams): Promise<unknown> {
    return this.throttle.run(() => this.requestJson(path, params));
  }

  private async requestJson(path: string, params: URLSearchParams): Promise<unknown> {
    const query = new URLSearchParams(params);
    // A v3 key travels as a query parameter; a v4 read token travels as a
    // bearer header, so it never reaches a URL that could be logged. The
    // client's error messages carry the path only, and so does every message
    // this file builds.
    const request =
      this.auth.kind === "key"
        ? (() => {
            query.set("api_key", this.auth.value);
            return { url: `${this.baseUrl}/${path}?${query.toString()}`, headers: undefined };
          })()
        : {
            url: `${this.baseUrl}/${path}?${query.toString()}`,
            headers: { authorization: `Bearer ${this.auth.value}` },
          };

    try {
      return await this.http.getJson(
        request.url,
        request.headers === undefined ? undefined : { headers: request.headers },
      );
    } catch (cause) {
      throw this.translate(cause, path);
    }
  }

  /**
   * The transport vocabulary into the provider one. Three rules are TMDB's,
   * not the transport's: a 404 is a `missing` fact, 401/403 is a key or access
   * problem (`auth` in this port's spelling), and a 429 defers the whole queue
   * rather than one call, because the limit is about the key.
   */
  private translate(error: unknown, path: string): ProviderError {
    return translateProviderHttpError(error, {
      messages: {
        auth: `TMDB refused the request for ${path}`,
        "rate-limited": `TMDB rate-limited ${path}`,
        missing: `TMDB has no ${path}`,
        "invalid-response": `TMDB returned a payload for ${path} that cannot be used`,
        unavailable: (cause) =>
          cause.kind === "unreachable"
            ? cause.status === null
              ? `TMDB request failed for ${path}`
              : `TMDB is unavailable (${cause.status})`
            : // The URL never became a request this client may make: that is a
              // broken baseUrl, not a provider outage.
              `TMDB request for ${path} was refused by the transport`,
      },
      fallback: "invalid-response",
      defer: (retryAfterMs) => this.throttle.defer(retryAfterMs),
      options: (kind, cause) => ({
        cause,
        ...(kind === "rate-limited" || cause.kind === "unreachable"
          ? { retryAfterMs: cause.retryAfterMs }
          : {}),
      }),
      onClassified: (kind, cause) => {
        if (
          kind === "unavailable" &&
          cause.kind === "unreachable" &&
          cause.retryAfterMs !== null &&
          (cause.status === 502 || cause.status === 503 || cause.status === 504)
        ) {
          this.throttle.defer(cause.retryAfterMs);
        }
      },
    });
  }
}
