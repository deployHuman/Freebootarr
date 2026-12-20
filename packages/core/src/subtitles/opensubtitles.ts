/**
 * OpenSubtitles.com REST API adapter.
 *
 * The adapter owns the provider's transport, login token, rate pacing, query
 * parameter rules and response parsing. It implements the same subtitle port as
 * every other provider; nothing above this module knows OpenSubtitles's field
 * names. Search uses the Api-Key header; a download uses both the Api-Key and
 * the bearer token from `/login` when account credentials are configured.
 * Temporary download URLs are fetched through a separate client with no
 * credential header and are never cached.
 */

import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import { isRecord } from "../json.js";
import { SerialThrottle } from "../http/throttle.js";
import {
  ProviderError,
  invalidResponse,
  type ProviderProbeResult,
} from "../metadata/types.js";
import { fromOpenSubtitlesLanguage, toOpenSubtitlesLanguage } from "./languages.js";
import type {
  SubtitleCandidate,
  SubtitleDownload,
  SubtitleFile,
  SubtitleProvider,
  SubtitleSearchRequest,
} from "./types.js";

export const OPENSUBTITLES_PROVIDER_ID = "opensubtitles";
export const DEFAULT_OPENSUBTITLES_BASE_URL = "https://api.opensubtitles.com/api/v1";

export interface OpenSubtitlesOptions {
  readonly apiKey: string;
  readonly username?: string;
  readonly password?: string;
  readonly baseUrl?: string;
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly requestIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly now?: () => number;
}

interface LoginResponse {
  readonly token: string;
  readonly base_url: string | null;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw invalidResponse(`OpenSubtitles ${field} must be a non-empty string`);
}

function numericField(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return 0;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function identifierText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function numericId(value: string | null): string | null {
  if (value === null) return null;
  const digits = value.replace(/^tt/i, "").replace(/^0+/, "");
  return digits.length > 0 ? digits : null;
}

function formatForName(name: string): SubtitleFile["format"] {
  const extension = name.toLowerCase().split(".").pop() ?? "";
  if (extension === "srt") return "srt";
  if (extension === "vtt") return "vtt";
  if (extension === "ass") return "ass";
  if (extension === "ssa") return "ssa";
  if (extension === "sub") return "sub";
  if (extension === "idx") return "idx";
  return "unknown";
}

function parseCandidate(item: unknown, providerId: string): SubtitleCandidate | null {
  if (!isRecord(item)) return null;
  const attributes = item.attributes;
  if (!isRecord(attributes)) return null;
  const rawFiles: unknown = attributes.files;
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) return null;
  const files: unknown[] = rawFiles;
  const firstFile = files[0];
  if (!isRecord(firstFile) || firstFile.file_id === undefined) return null;
  const providerLanguage = optionalString(attributes.language) ?? "";
  if (providerLanguage.length === 0) return null;
  const providerFileId = identifierText(firstFile.file_id);
  if (providerFileId.length === 0) return null;
  const subtitleId = identifierText(attributes.subtitle_id ?? item.id);
  const providerSubtitleId = subtitleId.length > 0 ? subtitleId : providerFileId;
  const release = optionalString(attributes.release);
  const fileName = optionalString(firstFile.file_name) ?? `${providerSubtitleId}.srt`;
  const hearingImpaired = attributes.hearing_impaired === true;
  const foreignPartsOnly = attributes.foreign_parts_only === true;
  const forced = foreignPartsOnly && !hearingImpaired;
  return {
    provider: providerId,
    providerSubtitleId,
    providerFileId,
    providerLanguage,
    language: fromOpenSubtitlesLanguage(providerLanguage),
    forced,
    hearingImpaired,
    machineTranslated: attributes.machine_translated === true,
    aiTranslated: attributes.ai_translated === true,
    releaseName: release,
    fileName,
    hashMatch: attributes.moviehash_match === true,
    downloadCount: numericField(attributes.download_count),
    ratings: numericField(attributes.ratings),
    fromTrusted: attributes.from_trusted === true,
    score: 0,
    reasons: [],
  };
}

export class OpenSubtitlesProvider implements SubtitleProvider {
  readonly id = OPENSUBTITLES_PROVIDER_ID;
  readonly label = "OpenSubtitles";

  private readonly apiKey: string;
  private readonly username: string;
  private readonly password: string;
  private readonly baseUrl: string;
  private readonly now: () => number;
  private readonly maxBytes: number;
  private readonly throttle: SerialThrottle;
  private readonly api: HttpClient;
  private readonly files: HttpClient;
  private token: string | null = null;
  private tokenExpiresAt = 0;
  private loginPromise: Promise<void> | null = null;

  constructor(options: OpenSubtitlesOptions) {
    if (typeof options.apiKey !== "string" || options.apiKey.trim().length === 0) {
      throw new TypeError("OpenSubtitles requires an operator API key");
    }
    this.apiKey = options.apiKey.trim();
    this.username = options.username?.trim() ?? "";
    this.password = options.password ?? "";
    this.baseUrl = (options.baseUrl ?? DEFAULT_OPENSUBTITLES_BASE_URL).replace(/\/+$/, "");
    this.now = options.now ?? Date.now;
    this.maxBytes = options.maxBytes ?? CONFIG.subtitles.maxBytes.default;
    this.throttle = new SerialThrottle({
      intervalMs: options.requestIntervalMs ?? CONFIG.subtitles.requestIntervalMs.default,
    });
    const timeoutMs = options.timeoutMs ?? CONFIG.provider.requestTimeoutMs.default;
    this.api = createHttpClient({
      baseUrl: this.baseUrl,
      headers: {
        "api-key": this.apiKey,
        accept: "application/json",
        "user-agent": CONFIG.http.userAgentProduct.default,
      },
      timeoutMs,
      retries: 0,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      now: this.now,
    });
    this.files = createHttpClient({
      allowOriginSuffixes: [".opensubtitles.com"],
      headers: { "user-agent": CONFIG.http.userAgentProduct.default },
      timeoutMs,
      retries: 1,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      now: this.now,
    });
  }

  private async ensureLogin(): Promise<void> {
    if (this.username.length === 0 || this.password.length === 0) return;
    if (this.token !== null && this.now() < this.tokenExpiresAt) return;
    if (this.loginPromise !== null) {
      await this.loginPromise;
      return;
    }
    this.loginPromise = (async () => {
      const response = await this.throttle.run(() =>
        this.call(async () =>
          (await this.api.request({
            url: this.hostFor("/login"),
            method: "POST",
            body: JSON.stringify({ username: this.username, password: this.password }),
            headers: { "content-type": "application/json" },
            maxBytes: CONFIG.http.maxJsonBytes.default,
            retryable: false,
          })).json(),
        ),
      );
      const parsed = this.parseLogin(response);
      this.token = parsed.token;
      // Tokens are long-lived; refresh well before a typical 24h expiry and on 401.
      this.tokenExpiresAt = this.now() + 20 * 60 * 60 * 1000;
    })();
    try {
      await this.loginPromise;
    } finally {
      this.loginPromise = null;
    }
  }

  private parseLogin(payload: unknown): LoginResponse {
    if (!isRecord(payload)) throw invalidResponse("OpenSubtitles login payload must be an object");
    const token = requiredString(payload.token, "login token");
    const baseUrl = optionalString(payload.base_url);
    if (baseUrl !== null) {
      try {
        const parsed = new URL(baseUrl.includes("://") ? baseUrl : `https://${baseUrl}`);
        if (parsed.protocol === "https:" && parsed.hostname.endsWith(".opensubtitles.com")) {
          // The API may direct authenticated traffic at vip-api. Its base_url is a
          // hostname, so the API path is the one this adapter already knows.
          const prefix =
            parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : "/api/v1";
          this.tokenHost = `${parsed.origin}${prefix}`;
        }
      } catch {
        // Ignore an unusable base_url; the configured host still works.
      }
    }
    return { token, base_url: baseUrl };
  }

  private tokenHost: string | null = null;

  private hostFor(path: string): string {
    return `${this.tokenHost ?? this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private authHeaders(): Record<string, string> {
    return this.token === null ? {} : { authorization: `Bearer ${this.token}` };
  }

  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!HttpError.is(error)) throw error;
      if (error.status === 401 || error.status === 403) {
        this.token = null;
        this.tokenExpiresAt = 0;
        throw new ProviderError("auth", "OpenSubtitles rejected the configured credential", {
          status: error.status,
          retryAfterMs: error.retryAfterMs,
        });
      }
      if (error.kind === "rate-limited" || error.status === 429) {
        if (error.retryAfterMs !== null) this.throttle.defer(error.retryAfterMs);
        throw new ProviderError("rate-limited", "OpenSubtitles rate limit reached", {
          status: error.status,
          retryAfterMs: error.retryAfterMs,
        });
      }
      if (error.status === 404 || error.status === 410) {
        throw new ProviderError("missing", "OpenSubtitles has no such subtitle", {
          status: error.status,
        });
      }
      if (error.kind === "invalid-response") {
        throw new ProviderError("invalid-response", "OpenSubtitles returned an invalid response", {
          status: error.status,
        });
      }
      throw new ProviderError("unavailable", "OpenSubtitles is unavailable", {
        status: error.status,
        retryAfterMs: error.retryAfterMs,
      });
    }
  }

  private searchQuery(request: SubtitleSearchRequest): Record<string, string> {
    const params: Record<string, string> = {};
    const languages = [...new Set(request.languages.map(toOpenSubtitlesLanguage).filter((code) => code.length > 0))].sort();
    if (languages.length > 0) params.languages = languages.join(",").toLowerCase();
    params.type = request.mediaType === "tv" ? "episode" : "movie";
    if (request.movieHash !== null && request.movieHash.length > 0) {
      params.moviehash = request.movieHash.toLowerCase();
    }
    const imdb = numericId(request.imdbId);
    const tmdb = numericId(request.tmdbId);
    if (request.mediaType === "tv") {
      if (imdb !== null) params.parent_imdb_id = imdb;
      else if (tmdb !== null) params.parent_tmdb_id = tmdb;
      if (request.season !== null) params.season_number = String(request.season);
      if (request.episode !== null) params.episode_number = String(request.episode);
    } else if (imdb !== null) {
      params.imdb_id = imdb;
    } else if (tmdb !== null) {
      params.tmdb_id = tmdb;
    }
    if (
      imdb === null &&
      tmdb === null &&
      (request.movieHash === null || request.movieHash.length === 0)
    ) {
      params.query = request.title.toLowerCase();
    }
    if (!request.includeAiTranslated) params.ai_translated = "exclude";
    if (!request.includeMachineTranslated) params.machine_translated = "exclude";
    if (request.hearingImpaired === "avoid") params.hearing_impaired = "exclude";
    else if (request.hearingImpaired === "prefer") params.hearing_impaired = "include";
    if (request.forced === "avoid") params.foreign_parts_only = "exclude";
    else if (request.forced === "prefer") params.foreign_parts_only = "only";
    return params;
  }

  async search(request: SubtitleSearchRequest): Promise<readonly SubtitleCandidate[]> {
    const params = this.searchQuery(request);
    const queryParams = new URLSearchParams();
    for (const key of Object.keys(params).sort()) {
      queryParams.append(key, params[key] ?? "");
    }
    const query = queryParams.toString();
    const payload = await this.throttle.run(() =>
      this.call(() =>
        this.api.getJson(`${this.hostFor("/subtitles")}?${query}`, {
          headers: { accept: "application/json", ...this.authHeaders() },
          maxBytes: CONFIG.http.maxJsonBytes.default,
          retryable: true,
        }),
      ),
    );
    if (!isRecord(payload)) throw invalidResponse("OpenSubtitles search payload must be an object");
    const data = payload.data;
    if (!Array.isArray(data)) throw invalidResponse("OpenSubtitles search payload is missing data");
    const candidates: SubtitleCandidate[] = [];
    for (const item of data) {
      const candidate = parseCandidate(item, this.id);
      if (candidate !== null) candidates.push(candidate);
      if (candidates.length >= request.limit) break;
    }
    return candidates;
  }

  async download(candidate: SubtitleCandidate): Promise<SubtitleDownload> {
    await this.ensureLogin();
    const downloadPayload = async (): Promise<unknown> =>
      this.throttle.run(() =>
        this.call(async () =>
          (
            await this.api.request({
              url: this.hostFor("/download"),
              method: "POST",
              body: JSON.stringify({ file_id: Number(candidate.providerFileId), sub_format: "srt" }),
              headers: {
                accept: "application/json",
                "content-type": "application/json",
                ...this.authHeaders(),
              },
              maxBytes: CONFIG.http.maxJsonBytes.default,
              retryable: false,
            })
          ).json(),
        ),
      );
    let payload: unknown;
    try {
      payload = await downloadPayload();
    } catch (error) {
      if (ProviderError.is(error) && error.kind === "auth" && this.username.length > 0) {
        await this.ensureLogin();
        payload = await downloadPayload();
      } else {
        throw error;
      }
    }
    if (!isRecord(payload)) throw invalidResponse("OpenSubtitles download payload must be an object");
    const link = requiredString(payload.link, "download link");
    const fileName = optionalString(payload.file_name) ?? candidate.fileName;
    const remaining =
      typeof payload.remaining === "number" && Number.isFinite(payload.remaining)
        ? payload.remaining
        : null;
    const resetAt = optionalString(payload.reset_time_utc);
    const response = await this.throttle.run(() =>
      this.call(() =>
        this.files.request({
          url: link,
          method: "GET",
          maxBytes: this.maxBytes,
          retryable: true,
        }),
      ),
    );
    return {
      files: [
        {
          name: fileName,
          bytes: response.bytes,
          format: formatForName(fileName),
        },
      ],
      remaining,
      resetAt,
    };
  }

  async probe(): Promise<ProviderProbeResult> {
    try {
      if (this.username.length > 0 && this.password.length > 0) {
        this.token = null;
        this.tokenExpiresAt = 0;
        await this.ensureLogin();
        return { status: 200, reason: null };
      }
      await this.throttle.run(() =>
        this.call(() =>
          this.api.getJson(this.hostFor("/infos/formats"), {
            headers: { accept: "application/json" },
            maxBytes: CONFIG.http.maxJsonBytes.default,
            retryable: false,
          }),
        ),
      );
      return { status: 200, reason: null };
    } catch (error) {
      if (ProviderError.is(error)) {
        return { status: error.status, reason: error.message };
      }
      return { status: null, reason: error instanceof Error ? error.message : String(error) };
    }
  }
}

export function probeOpenSubtitlesKey(
  apiKey: string,
  options: Omit<OpenSubtitlesOptions, "apiKey"> = {},
): Promise<ProviderProbeResult> {
  try {
    return new OpenSubtitlesProvider({ apiKey, ...options, requestIntervalMs: 0 }).probe();
  } catch (error) {
    return Promise.resolve({
      status: null,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
