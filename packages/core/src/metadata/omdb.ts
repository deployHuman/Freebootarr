import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError } from "../http/index.js";
import { isRecord } from "../json.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES, PayloadCache } from "./cache.js";
import { SerialThrottle } from "./throttle.js";
import { ProviderError, invalidResponse, type ProviderProbeResult } from "./types.js";

export interface ScreenRating {
  readonly source: "TMDB" | "IMDb" | "Rotten Tomatoes" | "Metacritic";
  readonly value: number;
  readonly scale: 10 | 100;
}

export function isImdbTitleId(value: unknown): value is string {
  return typeof value === "string" && /^tt\d{5,16}$/.test(value);
}

function ratingValue(value: unknown, scale: number, suffix = ""): number | null {
  if (typeof value !== "string" || !value.endsWith(suffix)) return null;
  const raw = suffix === "" ? value : value.slice(0, -suffix.length);
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return null;
  const number = Number(raw);
  return number >= 0 && number <= scale ? number : null;
}

function parseRatings(payload: unknown, imdbId: string): ScreenRating[] {
  if (!isRecord(payload)) throw invalidResponse("OMDb returned an invalid response");
  if (payload.Response === "False") {
    // OMDb reports these as HTTP 200. Never repeat the upstream error text.
    const error = typeof payload.Error === "string" ? payload.Error.toLowerCase() : "";
    if (error === "movie not found!") return [];
    if (error.includes("limit reached")) throw new ProviderError("rate-limited", "OMDb request limit reached");
    if (error.includes("api key")) throw new ProviderError("auth", "OMDb rejected the configured key");
    throw invalidResponse("OMDb could not look up this title");
  }
  if (payload.Response !== "True" || payload.imdbID !== imdbId ||
      (payload.Ratings !== undefined && !Array.isArray(payload.Ratings))) {
    throw invalidResponse("OMDb did not return ratings for the requested title");
  }
  const results: ScreenRating[] = [];
  const listed = (Array.isArray(payload.Ratings) ? payload.Ratings : []).filter(isRecord);
  const add = (source: ScreenRating["source"], scale: 10 | 100, value: number | null) => {
    if (value !== null) results.push({ source, scale, value });
  };
  const read = (source: string) => listed.find((entry) => entry.Source === source)?.Value;
  add("IMDb", 10, ratingValue(payload.imdbRating, 10) ?? ratingValue(read("Internet Movie Database"), 10, "/10"));
  add("Rotten Tomatoes", 100, ratingValue(read("Rotten Tomatoes"), 100, "%"));
  add("Metacritic", 100, ratingValue(payload.Metascore, 100) ?? ratingValue(read("Metacritic"), 100, "/100"));
  return results;
}

/** Ratings only: existing TMDB identities and title metadata stay authoritative. */
export class OmdbRatings {
  private readonly cache = new PayloadCache({
    ttlMs: CONFIG.provider.cacheTtlMs.default,
    maxEntries: DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES,
    maxBytes: CONFIG.http.maxJsonBytes.default,
  });
  private readonly throttle = new SerialThrottle({ intervalMs: CONFIG.provider.requestIntervalMs.default });
  private readonly http;
  private readonly apiKey: string;

  constructor(apiKey: string, fetch?: typeof globalThis.fetch) {
    if (apiKey.trim() === "") throw new TypeError("OMDb requires an operator API key");
    this.apiKey = apiKey;
    this.http = createHttpClient({
      baseUrl: "https://www.omdbapi.com",
      timeoutMs: CONFIG.provider.requestTimeoutMs.default,
      retries: 0,
      fetch,
    });
  }

  async lookup(imdbId: string): Promise<ScreenRating[]> {
    if (!isImdbTitleId(imdbId)) throw new ProviderError("unsupported", "OMDb requires an IMDb title id");
    const cached = this.cache.read(imdbId);
    if (cached !== null) return parseRatings(cached.payload, imdbId);
    return this.throttle.run(async () => {
      const queued = this.cache.read(imdbId);
      if (queued !== null) return parseRatings(queued.payload, imdbId);
      const payload = await this.fetchPayload(imdbId);
      const ratings = parseRatings(payload, imdbId);
      this.cache.write(imdbId, payload, Date.now());
      return ratings;
    });
  }

  /** One authenticated call for the Test action, against a fixed public title. */
  async probe(): Promise<ProviderProbeResult> {
    const imdbId = "tt0133093";
    try {
      await this.throttle.run(async () => {
        const payload = await this.fetchPayload(imdbId);
        parseRatings(payload, imdbId);
      });
      return { status: 200, reason: null };
    } catch (error) {
      if (ProviderError.is(error)) return { status: error.status, reason: error.message };
      return { status: null, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  private async fetchPayload(imdbId: string): Promise<unknown> {
    const query = new URLSearchParams({ i: imdbId, apikey: this.apiKey });
    try {
      return await this.http.getJson(`/?${query.toString()}`);
    } catch (error) {
      if (!HttpError.is(error)) throw error;
      if (error.kind === "rate-limited" && error.retryAfterMs !== null) this.throttle.defer(error.retryAfterMs);
      const kind = error.kind === "rate-limited" || error.kind === "auth" || error.kind === "invalid-response"
        ? error.kind : "unavailable";
      const message = kind === "auth" ? "OMDb rejected the configured key"
        : kind === "rate-limited" ? "OMDb request limit reached"
        : kind === "invalid-response" ? "OMDb returned an invalid response" : "OMDb is unavailable";
      throw new ProviderError(kind, message, { status: error.status, retryAfterMs: error.retryAfterMs });
    }
  }
}
