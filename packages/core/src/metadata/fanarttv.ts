/**
 * Fanart.tv artwork: banners, clearart, disc art, landscapes and extra logos.
 *
 * TMDB supplies posters, backdrops and logos; Fanart.tv is the optional second
 * artwork source that fills the remaining Jellyfin/TMM image types. It needs an
 * operator API key, and the key travels in the query string, so no message this
 * module builds ever includes the URL or the credential.
 *
 * The client owns one serial throttle and one bounded payload cache, like the
 * other metadata providers. A 404 is `missing` (many titles have no fanart),
 * while a bad key, an outage and a malformed document stay distinct.
 */

import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError } from "../http/index.js";
import { isRecord } from "../json.js";
import { loggerFor } from "../logs/root.js";
import type { Logger } from "../logs/logger.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES, PayloadCache } from "./cache.js";
import { SerialThrottle } from "./throttle.js";
import { ProviderError, invalidResponse, type ProviderProbeResult } from "./types.js";

export const FANARTTV_PROVIDER_ID = "fanarttv";
export const DEFAULT_FANARTTV_BASE_URL = "https://webservice.fanart.tv/v3.2";
export const DEFAULT_FANARTTV_CACHE_MAX_BYTES = 16 * 1024 * 1024;

export type FanartArtworkKind = "logo" | "banner" | "clearart" | "discart" | "landscape";

export interface FanartTvArtwork {
  readonly kind: FanartArtworkKind;
  readonly url: string;
  readonly language: string | null;
  readonly likes: number;
}

export interface FanartTvOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly cacheTtlMs?: number;
  readonly requestIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly logger?: Logger;
}

const MOVIE_FIELDS: readonly (readonly [string, FanartArtworkKind])[] = [
  ["moviebanner", "banner"],
  ["hdmovielogo", "logo"],
  ["movielogo", "logo"],
  ["hdmovieclearart", "clearart"],
  ["movieclearart", "clearart"],
  ["moviedisc", "discart"],
  ["moviethumb", "landscape"],
];

const TV_FIELDS: readonly (readonly [string, FanartArtworkKind])[] = [
  ["tvbanner", "banner"],
  ["hdclearlogo", "logo"],
  ["clearlogo", "logo"],
  ["hdclearart", "clearart"],
  ["clearart", "clearart"],
  ["tvthumb", "landscape"],
];

function parseEntries(
  record: Record<string, unknown>,
  fields: readonly (readonly [string, FanartArtworkKind])[],
  what: string,
): FanartTvArtwork[] {
  const out: FanartTvArtwork[] = [];
  const seen = new Set<string>();
  for (const [field, kind] of fields) {
    const value = record[field];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) throw invalidResponse(`${what}.${field} must be an array`);
    for (const [index, entry] of value.entries()) {
      if (!isRecord(entry)) throw invalidResponse(`${what}.${field}[${index}] must be an object`);
      const url = entry.url;
      if (typeof url !== "string") throw invalidResponse(`${what}.${field}[${index}].url must be a string`);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        continue;
      }
      if (
        parsed.protocol !== "https:" ||
        parsed.hostname !== "assets.fanart.tv" ||
        !parsed.pathname.startsWith("/fanart/") ||
        parsed.pathname.includes("..")
      ) {
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      const language =
        typeof entry.lang === "string" && entry.lang.trim() !== "" ? entry.lang.trim() : null;
      const rawLikes = entry.likes;
      const likes =
        typeof rawLikes === "number" && Number.isFinite(rawLikes)
          ? Math.trunc(rawLikes)
          : typeof rawLikes === "string" && /^-?\d+$/.test(rawLikes.trim())
            ? Number(rawLikes.trim())
            : 0;
      out.push({ kind, url: parsed.toString(), language, likes });
    }
  }
  return out;
}

export function parseFanartMovie(payload: unknown): FanartTvArtwork[] {
  if (!isRecord(payload)) throw invalidResponse("fanart movie payload must be an object");
  return parseEntries(payload, MOVIE_FIELDS, "fanart movie payload");
}

export function parseFanartTv(payload: unknown): FanartTvArtwork[] {
  if (!isRecord(payload)) throw invalidResponse("fanart tv payload must be an object");
  return parseEntries(payload, TV_FIELDS, "fanart tv payload");
}

function requireId(value: string, what: string): string {
  const trimmed = value.trim();
  if (!/^[1-9]\d{0,17}$/.test(trimmed)) {
    throw new TypeError(`${what} must be a positive integer id`);
  }
  return trimmed;
}

export class FanartTvClient {
  readonly id = FANARTTV_PROVIDER_ID;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly http;
  private readonly throttle: SerialThrottle;
  private readonly cache: PayloadCache;
  private readonly now: () => number;
  private readonly logger: Logger;

  constructor(options: FanartTvOptions) {
    if (options === null || typeof options !== "object") {
      throw new TypeError("Fanart.tv options are required");
    }
    if (typeof options.apiKey !== "string" || options.apiKey.trim() === "") {
      throw new TypeError("Fanart.tv requires an operator API key");
    }
    this.apiKey = options.apiKey.trim();
    this.baseUrl = (options.baseUrl ?? DEFAULT_FANARTTV_BASE_URL).replace(/\/+$/, "");
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? loggerFor("metadata.fanarttv");
    this.throttle = new SerialThrottle({
      intervalMs: options.requestIntervalMs ?? CONFIG.provider.requestIntervalMs.default,
    });
    this.cache = new PayloadCache({
      ttlMs: options.cacheTtlMs ?? CONFIG.provider.cacheTtlMs.default,
      maxEntries: DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES,
      maxBytes: DEFAULT_FANARTTV_CACHE_MAX_BYTES,
      now: this.now,
    });
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      headers: { accept: "application/json" },
      timeoutMs: options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default,
      retries: 0,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      now: this.now,
    });
  }

  async movie(tmdbId: string): Promise<FanartTvArtwork[]> {
    return this.lookup("movies", requireId(tmdbId, "a TMDB movie id"), parseFanartMovie);
  }

  async series(tvdbId: string): Promise<FanartTvArtwork[]> {
    return this.lookup("tv", requireId(tvdbId, "a TVDB series id"), parseFanartTv);
  }

  /**
   * One authenticated call for the Test action. Fanart.tv checks the key before
   * looking up the resource, so a 404 still proves the credential worked; an
   * invalid key keeps its refusal status and a message that never repeats it.
   */
  async probe(): Promise<ProviderProbeResult> {
    try {
      await this.throttle.run(() => this.fetchPayload("movies", "550"));
      return { status: 200, reason: null };
    } catch (error) {
      if (ProviderError.is(error)) {
        if (error.kind === "missing") return { status: error.status ?? 404, reason: null };
        return { status: error.status, reason: error.message };
      }
      return { status: null, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  private async lookup(
    resource: "movies" | "tv",
    id: string,
    parse: (payload: unknown) => FanartTvArtwork[],
  ): Promise<FanartTvArtwork[]> {
    const key = `${resource}:${id}`;
    const cached = this.cache.read(key);
    if (cached !== null) {
      try {
        return parse(cached.payload);
      } catch {
        this.cache.forget(key);
      }
    }
    const payload = await this.throttle.run(() => this.fetchPayload(resource, id));
    if (payload === null) return [];
    const parsed = parse(payload);
    this.cache.write(key, payload, this.now());
    return parsed;
  }

  private async fetchPayload(resource: "movies" | "tv", id: string): Promise<unknown> {
    const query = new URLSearchParams({ api_key: this.apiKey });
    const path = `${resource}/${encodeURIComponent(id)}?${query.toString()}`;
    try {
      return await this.http.getJson(path);
    } catch (error) {
      if (!HttpError.is(error)) throw error;
      if (error.status === 404 || error.status === 410) {
        throw new ProviderError("missing", "Fanart.tv has no artwork for this title", {
          status: error.status,
        });
      }
      if (error.kind === "rate-limited" && error.retryAfterMs !== null) {
        this.throttle.defer(error.retryAfterMs);
      }
      const kind =
        error.kind === "rate-limited" || error.kind === "auth" || error.kind === "invalid-response"
          ? error.kind
          : "unavailable";
      const message =
        kind === "auth"
          ? "Fanart.tv rejected the configured API key"
          : kind === "rate-limited"
            ? "Fanart.tv rate limit reached"
            : kind === "invalid-response"
              ? "Fanart.tv returned an invalid response"
              : "Fanart.tv is unavailable";
      this.logger.debug("fanart.tv request failed", { resource, kind });
      throw new ProviderError(kind, message, {
        status: error.status,
        retryAfterMs: error.retryAfterMs,
      });
    }
  }
}
