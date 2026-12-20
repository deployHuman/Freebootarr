/**
 * Plex's adapter of the media-server port.
 *
 * Plex differs from the Jellyfin family in transport, not in purpose: a token
 * header, a JSON `MediaContainer` envelope, section-scoped libraries, a GET for
 * a section refresh and more than one generation of search route. Those are
 * facts this adapter normalises; the sync and matching layers stay above it.
 *
 * The token travels in `X-Plex-Token` and nowhere else. A URL that carries a
 * token is a token in an access log, so no request here builds one. The client
 * identifier is stable per stored instance, derived by the descriptor from the
 * instance UUID, because Plex associates a token with the client that asked for
 * it.
 *
 * XML is Plex's default. This adapter asks for JSON and refuses a non-JSON
 * answer with a sentence that says so, rather than turning it into "no items".
 */

import { CONFIG } from "../config/index.js";
import { IntegrationError } from "./errors.js";
import { type MediaLibrary } from "./library-folders.js";
import type { MediaItem, MediaItemType, MediaServerPort } from "./media-server.js";
import { IntegrationHttp } from "./request.js";
import { normaliseBaseUrl } from "./url.js";
import type { HttpResponse } from "../http/index.js";
import { isRecord } from "../json.js";

const TYPE_MAP: Readonly<Record<string, MediaItemType>> = {
  movie: "movie",
  episode: "episode",
  track: "audio",
  show: "series",
  season: "season",
  collection: "boxset",
  clip: "video",
};

/** Section types that hold media our port tracks; `photo` and others do not. */
const MEDIA_SECTION_TYPES = new Set(["movie", "show", "artist"]);

export interface PlexClientOptions {
  /** e.g. `http://plex.lan:32400`. */
  baseUrl: string;
  token: string;
  /** Stable for the stored instance; Plex associates the token with it. */
  clientIdentifier: string;
  product: string;
  version: string;
  platform: string;
  /** Defaults to the shared HTTP ceiling; a test may shorten it. */
  timeoutMs?: number;
  /** Defaults to the shared JSON cap. */
  maxBytes?: number;
  /** Defaults to the configured search ceiling. */
  maxSearchLimit?: number;
  /** Defaults to the configured section bound. */
  maxRefreshSections?: number;
  /** Defaults to `globalThis.fetch`; every test supplies a fake. */
  fetch?: typeof fetch;
}

interface PlexSection {
  readonly key: string;
  readonly type: string;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return [value];
}

function containerOf(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  const nested = payload.MediaContainer;
  if (isRecord(nested)) return nested;
  // A proxy may unwrap MediaContainer. Accept only a body that still looks
  // like one; a `{ hello: "world" }` is a wrong server, not an empty library.
  if ("Metadata" in payload || "Directory" in payload || "Hub" in payload || "size" in payload) {
    return payload;
  }
  return null;
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function isoFromEpoch(value: unknown): string | undefined {
  const seconds =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function pathOf(value: Record<string, unknown>): string | undefined {
  for (const media of asArray(value.Media)) {
    if (!isRecord(media)) continue;
    for (const part of asArray(media.Part)) {
      if (isRecord(part)) {
        const file = textOf(part.file);
        if (file !== undefined) return file;
      }
    }
  }
  return undefined;
}

/** `Guid[].id` and a non-Plex `guid` carry `scheme://id` provider identities. */
function providerIdsOf(value: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (raw: unknown): void => {
    const text = textOf(raw);
    if (text === undefined) return;
    const separator = text.indexOf("://");
    if (separator <= 0) return;
    const scheme = text.slice(0, separator).toLowerCase();
    const id = text.slice(separator + 3);
    if (scheme !== "plex" && id.length > 0) out[scheme] = id;
  };
  for (const entry of asArray(value.Guid)) {
    if (isRecord(entry)) add(entry.id);
  }
  add(value.guid);
  return out;
}

function normaliseItem(value: unknown): MediaItem | null {
  if (!isRecord(value)) return null;
  const id = textOf(value.ratingKey);
  const name = textOf(value.title);
  if (id === undefined || name === undefined) return null;
  const rawType = typeof value.type === "string" ? value.type.toLowerCase() : "";
  const year =
    typeof value.year === "number" && Number.isInteger(value.year) ? value.year : undefined;
  const path = pathOf(value);
  const dateCreated = isoFromEpoch(value.addedAt);
  return {
    id,
    name,
    type: TYPE_MAP[rawType] ?? "other",
    ...(year === undefined ? {} : { productionYear: year }),
    ...(path === undefined ? {} : { path }),
    providerIds: providerIdsOf(value),
    ...(dateCreated === undefined ? {} : { dateCreated }),
  };
}

function sectionOf(value: unknown): MediaLibrary | null {
  if (!isRecord(value)) return null;
  const key = textOf(value.key);
  const name = textOf(value.title);
  if (key === undefined || name === undefined) return null;
  const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
  const locations: string[] = [];
  for (const location of asArray(value.Location)) {
    if (!isRecord(location)) continue;
    const path = textOf(location.path);
    if (path !== undefined && !locations.includes(path)) locations.push(path);
  }
  const mapped =
    type === "movie"
      ? { collectionType: "movies", mediaType: "movie" as const }
      : type === "show"
        ? { collectionType: "tvshows", mediaType: "tv" as const }
        : type === "artist"
          ? { collectionType: "music", mediaType: "music" as const }
          : { collectionType: type, mediaType: null };
  return {
    id: key,
    name,
    collectionType: mapped.collectionType,
    locations,
    mediaType: mapped.mediaType,
  };
}

export class PlexClient implements MediaServerPort {
  readonly baseUrl: string;

  private readonly maxSearchLimit: number;
  private readonly maxRefreshSections: number;
  private readonly http: IntegrationHttp;

  constructor(options: PlexClientOptions) {
    this.baseUrl = normaliseBaseUrl(options.baseUrl);
    if (typeof options.token !== "string" || options.token.trim().length === 0) {
      throw new IntegrationError("invalid", "token must be a non-empty string");
    }
    for (const [field, value] of [
      ["clientIdentifier", options.clientIdentifier],
      ["product", options.product],
      ["version", options.version],
      ["platform", options.platform],
    ] as const) {
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new IntegrationError("invalid", `${field} must be a non-empty string`);
      }
    }
    const timeoutMs = options.timeoutMs ?? CONFIG.http.timeoutMs.default;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }
    this.maxSearchLimit = options.maxSearchLimit ?? CONFIG.integrations.searchLimitMax.default;
    if (!Number.isInteger(this.maxSearchLimit) || this.maxSearchLimit < 1) {
      throw new RangeError("maxSearchLimit must be a positive integer");
    }
    this.maxRefreshSections =
      options.maxRefreshSections ?? CONFIG.integrations.refreshMaxSections.default;
    if (!Number.isInteger(this.maxRefreshSections) || this.maxRefreshSections < 1) {
      throw new RangeError("maxRefreshSections must be a positive integer");
    }
    this.http = new IntegrationHttp({
      baseUrl: this.baseUrl,
      timeoutMs,
      maxBytes: options.maxBytes ?? CONFIG.http.maxJsonBytes.default,
      credential: "Plex token",
      headers: {
        Accept: "application/json",
        "X-Plex-Token": options.token.trim(),
        "X-Plex-Client-Identifier": options.clientIdentifier.trim(),
        "X-Plex-Product": options.product.trim(),
        "X-Plex-Version": options.version.trim(),
        "X-Plex-Platform": options.platform.trim(),
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  private boundedLimit(limit: number): number {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new IntegrationError("invalid", "limit must be a positive integer");
    }
    return Math.min(limit, this.maxSearchLimit);
  }

  private readContainer(response: HttpResponse, what: string): Record<string, unknown> {
    const payload = this.http.readJson(response, what);
    const container = containerOf(payload);
    if (container === null) {
      throw new IntegrationError("invalid", `${what} was not a Plex MediaContainer`);
    }
    return container;
  }

  /** Items in `Metadata`, and the same shape inside each hub. */
  private metadataItems(container: Record<string, unknown>): MediaItem[] {
    const out: MediaItem[] = [];
    for (const value of asArray(container.Metadata)) {
      const item = normaliseItem(value);
      if (item !== null) out.push(item);
    }
    return out;
  }

  private hubItems(container: Record<string, unknown>): MediaItem[] {
    const out: MediaItem[] = [];
    for (const hub of asArray(container.Hub)) {
      if (!isRecord(hub)) continue;
      for (const value of [...asArray(hub.Metadata), ...asArray(hub.Directory)]) {
        const item = normaliseItem(value);
        if (item !== null) out.push(item);
      }
    }
    return out;
  }

  private async sections(): Promise<readonly PlexSection[]> {
    const response = await this.http.request("/library/sections", "the library listing");
    const container = this.readContainer(response, "the library listing");
    const out: PlexSection[] = [];
    for (const value of asArray(container.Directory)) {
      if (!isRecord(value)) continue;
      const key = textOf(value.key);
      const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
      if (key !== undefined) out.push({ key, type });
    }
    return out;
  }

  async test(): Promise<void> {
    // An authenticated library listing proves the token, unlike `/identity`
    // which answers without one. A server with no libraries is still a server.
    const response = await this.http.request("/library/sections", "the library listing");
    this.readContainer(response, "the library listing");
  }

  async libraries(): Promise<readonly MediaLibrary[]> {
    const response = await this.http.request("/library/sections", "the library listing");
    const container = this.readContainer(response, "the library listing");
    const out: MediaLibrary[] = [];
    for (const value of asArray(container.Directory)) {
      const section = sectionOf(value);
      if (section !== null) out.push(section);
    }
    return out;
  }

  private async searchBySection(term: string, limit: number): Promise<readonly MediaItem[]> {
    const sections = (await this.sections()).filter((section) =>
      MEDIA_SECTION_TYPES.has(section.type),
    );
    const out: MediaItem[] = [];
    for (const section of sections) {
      const params = new URLSearchParams({ title: term });
      const response = await this.http.request(
        `/library/sections/${encodeURIComponent(section.key)}/all?${params.toString()}`,
        "the library search request",
        {
          headers: {
            "X-Plex-Container-Start": "0",
            "X-Plex-Container-Size": String(limit),
          },
        },
      );
      out.push(...this.metadataItems(this.readContainer(response, "the library search response")));
      if (out.length >= limit) break;
    }
    return out.slice(0, limit);
  }

  async search(term: string, limit: number): Promise<readonly MediaItem[]> {
    if (typeof term !== "string" || term.trim().length === 0) {
      throw new IntegrationError("invalid", "a search term is required");
    }
    const bounded = this.boundedLimit(limit);
    const params = new URLSearchParams({ query: term.trim(), limit: String(bounded) });
    // `/hubs/search` is the route the reference clients use; older servers
    // answer 404, so the section listing is the fallback rather than an empty
    // result that would look like "no match".
    const response = await this.http.request(
      `/hubs/search?${params.toString()}`,
      "the search request",
      { allowNotFound: true },
    );
    if (response === null) return this.searchBySection(term.trim(), bounded);
    const container = this.readContainer(response, "the search response");
    return [...this.hubItems(container), ...this.metadataItems(container)].slice(0, bounded);
  }

  async item(id: string): Promise<MediaItem | null> {
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new IntegrationError("invalid", "an item id is required");
    }
    const response = await this.http.request(
      `/library/metadata/${encodeURIComponent(id.trim())}`,
      "the item lookup",
      { allowNotFound: true },
    );
    if (response === null) return null;
    const container = this.readContainer(response, "the item response");
    return this.metadataItems(container)[0] ?? null;
  }

  private async recentBySection(limit: number): Promise<readonly MediaItem[]> {
    const sections = (await this.sections()).filter((section) =>
      MEDIA_SECTION_TYPES.has(section.type),
    );
    const out: MediaItem[] = [];
    for (const section of sections) {
      const params = new URLSearchParams({ sort: "addedAt:desc" });
      const response = await this.http.request(
        `/library/sections/${encodeURIComponent(section.key)}/all?${params.toString()}`,
        "the recently added request",
        {
          headers: {
            "X-Plex-Container-Start": "0",
            "X-Plex-Container-Size": String(limit),
          },
        },
      );
      out.push(...this.metadataItems(this.readContainer(response, "the recently added response")));
      if (out.length >= limit) break;
    }
    return out.slice(0, limit);
  }

  async recentlyAdded(limit: number): Promise<readonly MediaItem[]> {
    const bounded = this.boundedLimit(limit);
    const response = await this.http.request(
      "/library/recentlyAdded",
      "the recently added request",
      {
        allowNotFound: true,
        headers: {
          "X-Plex-Container-Start": "0",
          "X-Plex-Container-Size": String(bounded),
        },
      },
    );
    if (response === null) return this.recentBySection(bounded);
    const container = this.readContainer(response, "the recently added response");
    return this.metadataItems(container).slice(0, bounded);
  }

  async refreshLibrary(): Promise<void> {
    // A whole-server metadata refresh exists, but is newer than the
    // section-scoped GET every PMS build has. Try the whole route, then fall
    // back to a bounded section sweep; a section refresh is a GET in Plex.
    const whole = await this.http.request(
      "/library/sections/refresh",
      "the library refresh request",
      { allowNotFound: true },
    );
    if (whole !== null) return;
    const sections = (await this.sections())
      .filter((section) => MEDIA_SECTION_TYPES.has(section.type))
      .slice(0, this.maxRefreshSections);
    for (const section of sections) {
      await this.http.request(
        `/library/sections/${encodeURIComponent(section.key)}/refresh`,
        "the section refresh request",
      );
    }
  }
}
