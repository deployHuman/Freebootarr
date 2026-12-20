/**
 * Jellyfin and Emby's adapter of the media-server port.
 *
 * The two products share the MediaBrowser API family, so they share one
 * translation and one client; the family is explicit because the products
 * disagree about `ProductName`, some parameter casing and the routes that need
 * a user id. A row is never guessed into the other family.
 *
 * Transport only: a request, a credential header and a translation into the
 * normalised `MediaItem`. It never retries, never follows a redirect and never
 * decides whether a hit means "in the library" — a 3xx could move the token to
 * another host, and matching is the sync layer's job.
 *
 * The API key goes in a credential header and nowhere else: no query string, no
 * error message, no result object. The family decides which header: Jellyfin's
 * current builds refuse `X-Emby-Token` on `/System/Info` and accept
 * `Authorization: MediaBrowser Token="…"`, while Emby documents
 * `X-Emby-Token` as an alternative to `api_key`. A failure therefore names the
 * operation, not the URL, because a search term or a key in a message is a leak
 * once the message reaches a log or an event payload.
 */

import { IntegrationError } from "./errors.js";
import { mediaLibrariesOf, type MediaLibrary } from "./library-folders.js";
import { musicBrainzTenantOf, type MusicBrainzTenant } from "./musicbrainz-tenant.js";
import { CONFIG } from "../config/index.js";
import { normalisePortablePath } from "../text/index.js";
import type {
  MediaAlbumMatch,
  MediaAlbumQuery,
  MediaAlbumTrack,
  MediaFavourite,
  MediaFavouriteKind,
  MediaItem,
  MediaItemType,
  MediaPlaylist,
  MediaPlaylistCreateInput,
  MediaPlaylistEntry,
  MediaPlaylistPort,
  MediaServerPort,
  MediaServerUser,
} from "./media-server.js";
import { IntegrationHttp } from "./request.js";
import { normaliseBaseUrl } from "./url.js";
import { isRecord } from "../json.js";

/**
 * The shared HTTP ceiling, not a Jellyfin-specific one. A media server on a slow
 * link is the shared client's problem to solve, and a local 20 s copy was the
 * last of the two hand-typed timeout defaults in the tree. Exported because the
 * option below documents it by name.
 */
export const MEDIA_BROWSER_TIMEOUT_MS = CONFIG.http.timeoutMs.default;
/**
 * Jellyfin's own Items API owns `limit`/`start`: this is that contract's page
 * ceiling, not this repository's list bound (`CONFIG.list`). The default limit a
 * caller asks with lives in the route, which reads the setting; an adapter
 * clamps to this ceiling.
 */
export const MEDIA_BROWSER_MAX_LIMIT = CONFIG.integrations.searchLimitMax.default;

/** Jellyfin accepts a comma list; 100 ids keeps the query string well under a proxy limit. */
const PLAYLIST_CHUNK = 100;

function requiredId(value: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new IntegrationError("invalid", `a ${field} is required`);
  }
  return value.trim();
}

function chunksOf<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

const ITEM_FIELDS = "Path,ProviderIds,DateCreated,Type";

const TYPE_MAP: Readonly<Record<string, MediaItemType>> = {
  movie: "movie",
  episode: "episode",
  audio: "audio",
  series: "series",
  season: "season",
  boxset: "boxset",
  video: "video",
};

export interface MediaBrowserClientOptions {
  /** e.g. `http://jellyfin.lan:8096` or a reverse-proxied path. */
  baseUrl: string;
  apiKey: string;
  /** The product this row names; the adapter never guesses it from a reply. */
  family: "jellyfin" | "emby";
  /** Defaults to `MEDIA_BROWSER_TIMEOUT_MS`; a test may shorten it. */
  timeoutMs?: number;
  /** Defaults to the shared JSON cap; the composition passes the effective one. */
  maxBytes?: number;
  /** Defaults to `MEDIA_BROWSER_MAX_LIMIT`; the composition passes the setting. */
  maxSearchLimit?: number;
  /** Defaults to `globalThis.fetch`; every test supplies a fake. */
  fetch?: typeof fetch;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function providerIds(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const ids: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length > 0) ids[key.toLowerCase()] = value;
  }
  return ids;
}

function normaliseItem(value: unknown, index: number): MediaItem {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the response contained a non-object item at ${index}`);
  }
  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the response item at ${index} has no id`);
  }
  const name = optionalText(value.Name);
  if (name === undefined) {
    throw new IntegrationError("invalid", `the response item at ${index} has no name`);
  }

  const rawType = typeof value.Type === "string" ? value.Type.toLowerCase() : "";
  const year =
    typeof value.ProductionYear === "number" && Number.isInteger(value.ProductionYear)
      ? value.ProductionYear
      : undefined;
  const itemPath = optionalText(value.Path);
  const dateCreated = optionalText(value.DateCreated);

  return {
    id,
    name,
    type: TYPE_MAP[rawType] ?? "other",
    ...(year === undefined ? {} : { productionYear: year }),
    ...(itemPath === undefined ? {} : { path: itemPath }),
    providerIds: providerIds(value.ProviderIds),
    ...(dateCreated === undefined ? {} : { dateCreated }),
  };
}

function normaliseItems(payload: unknown): MediaItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.Items)) {
    throw new IntegrationError("invalid", "the response did not contain an Items array");
  }
  return payload.Items.map((entry, index) => normaliseItem(entry, index));
}

function firstString(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim().length > 0) return entry.trim();
  }
  return undefined;
}

function firstPairName(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const name = optionalText(entry.Name);
    if (name !== undefined) return name;
  }
  return undefined;
}

function favouriteKind(value: unknown): MediaFavouriteKind | null {
  if (typeof value !== "string") return null;
  switch (value.toLowerCase()) {
    case "audio":
      return "track";
    case "musicalbum":
      return "album";
    case "musicartist":
      return "artist";
    case "movie":
      return "movie";
    case "series":
      return "series";
    default:
      return null;
  }
}

function normaliseFavourite(value: unknown, index: number): MediaFavourite | null {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the favourites response contained a non-object item at ${index}`);
  }
  const kind = favouriteKind(value.Type);
  if (kind === null) return null;

  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the favourite at ${index} has no id`);
  }
  const name = optionalText(value.Name);
  if (name === undefined) {
    throw new IntegrationError("invalid", `the favourite at ${index} has no name`);
  }

  const albumName = optionalText(value.Album);
  const artistName =
    firstString(value.Artists) ?? firstPairName(value.ArtistItems);
  const albumArtistName = firstPairName(value.AlbumArtists);

  return {
    id,
    kind,
    name,
    ...(albumName === undefined ? {} : { albumName }),
    ...(artistName === undefined ? {} : { artistName }),
    ...(albumArtistName === undefined ? {} : { albumArtistName }),
    providerIds: providerIds(value.ProviderIds),
  };
}


function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function nullableInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function normalisePlaylist(value: unknown, index: number): MediaPlaylist {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the playlist listing contained a non-object entry at ${index}`);
  }
  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the playlist at ${index} has no id`);
  }
  return {
    id,
    name: optionalText(value.Name) ?? id,
    mediaType: nullableText(value.MediaType),
    itemCount: nullableInteger(value.ChildCount),
    path: nullableText(value.Path),
  };
}

function normalisePlaylistEntry(value: unknown, index: number): MediaPlaylistEntry {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the playlist entry at ${index} is not an object`);
  }
  const itemId = optionalText(value.Id);
  if (itemId === undefined) {
    throw new IntegrationError("invalid", `the playlist entry at ${index} has no item id`);
  }
  return {
    entryId: optionalText(value.PlaylistItemId) ?? itemId,
    itemId,
    name: nullableText(value.Name),
    path: nullableText(value.Path),
    discNumber: nullableInteger(value.ParentIndexNumber),
    trackNumber: nullableInteger(value.IndexNumber),
  };
}

function normaliseAlbumCandidate(value: unknown, index: number): {
  id: string;
  name: string;
  path: string | null;
  providerIds: Record<string, string>;
} {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the album search contained a non-object entry at ${index}`);
  }
  const id = optionalText(value.Id);
  if (id === undefined) {
    throw new IntegrationError("invalid", `the album search entry at ${index} has no id`);
  }
  return {
    id,
    name: optionalText(value.Name) ?? id,
    path: nullableText(value.Path),
    providerIds: providerIds(value.ProviderIds),
  };
}

function normaliseAlbumTrack(value: unknown, index: number): MediaAlbumTrack {
  if (!isRecord(value)) {
    throw new IntegrationError("invalid", `the album track listing contained a non-object entry at ${index}`);
  }
  const itemId = optionalText(value.Id);
  if (itemId === undefined) {
    throw new IntegrationError("invalid", `the album track at ${index} has no id`);
  }
  return {
    itemId,
    name: nullableText(value.Name),
    path: nullableText(value.Path),
    discNumber: nullableInteger(value.ParentIndexNumber),
    trackNumber: nullableInteger(value.IndexNumber),
  };
}

function normaliseFavourites(payload: unknown): MediaFavourite[] {
  if (!isRecord(payload) || !Array.isArray(payload.Items)) {
    throw new IntegrationError("invalid", "the favourites response did not contain an Items array");
  }
  const favourites: MediaFavourite[] = [];
  payload.Items.forEach((entry, index) => {
    const favourite = normaliseFavourite(entry, index);
    if (favourite !== null) favourites.push(favourite);
  });
  return favourites;
}


export class MediaBrowserClient implements MediaServerPort {
  readonly baseUrl: string;
  readonly playlists: MediaPlaylistPort;

  private readonly family: "jellyfin" | "emby";
  private readonly maxSearchLimit: number;
  private readonly http: IntegrationHttp;

  constructor(options: MediaBrowserClientOptions) {
    this.baseUrl = normaliseBaseUrl(options.baseUrl);
    if (typeof options.apiKey !== "string" || options.apiKey.trim().length === 0) {
      throw new IntegrationError("invalid", "apiKey must be a non-empty string");
    }
    if (options.family !== "jellyfin" && options.family !== "emby") {
      throw new IntegrationError("invalid", "family must be jellyfin or emby");
    }
    this.family = options.family;
    const timeoutMs = options.timeoutMs ?? MEDIA_BROWSER_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }
    this.maxSearchLimit = options.maxSearchLimit ?? MEDIA_BROWSER_MAX_LIMIT;
    if (!Number.isInteger(this.maxSearchLimit) || this.maxSearchLimit < 1) {
      throw new RangeError("maxSearchLimit must be a positive integer");
    }
    this.http = new IntegrationHttp({
      baseUrl: this.baseUrl,
      timeoutMs,
      maxBytes: options.maxBytes ?? CONFIG.http.maxJsonBytes.default,
      credential: "API key",
      headers: {
        Accept: "application/json",
        ...(options.family === "jellyfin"
          ? { Authorization: `MediaBrowser Token=${JSON.stringify(options.apiKey.trim())}` }
          : { "X-Emby-Token": options.apiKey.trim() }),
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    this.playlists = {
      list: (userId) => this.listPlaylists(userId),
      entries: (playlistId, userId) => this.playlistEntries(playlistId, userId),
      create: (userId, input) => this.createPlaylist(userId, input),
      addItems: (playlistId, userId, itemIds) => this.addPlaylistItems(playlistId, userId, itemIds),
      removeItems: (playlistId, entryIds) => this.removePlaylistItems(playlistId, entryIds),
      deletePlaylist: (playlistId, userId) => this.deletePlaylist(playlistId, userId),
      findAlbum: (userId, query) => this.findAlbum(userId, query),
    };
  }

  private boundedLimit(limit: number): number {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new IntegrationError("invalid", "limit must be a positive integer");
    }
    return Math.min(limit, this.maxSearchLimit);
  }

  async test(): Promise<void> {
    const response = await this.http.request("/System/Info", "the system information request");
    const payload = this.http.readJson(response, "the system information response");
    if (!isRecord(payload)) {
      throw new IntegrationError(
        "invalid",
        "the server answered but not with media-server system information",
      );
    }
    const product = typeof payload.ProductName === "string" ? payload.ProductName : "";
    if (this.family === "jellyfin" && /emby/i.test(product)) {
      throw new IntegrationError(
        "invalid",
        "this is an Emby server; add it as Emby, not Jellyfin",
      );
    }
    if (this.family === "emby" && /jellyfin/i.test(product)) {
      throw new IntegrationError(
        "invalid",
        "this is a Jellyfin server; add it as Jellyfin, not Emby",
      );
    }
  }

  async refreshLibrary(): Promise<void> {
    await this.http.request("/Library/Refresh", "the library refresh request", { method: "POST" });
  }

  /**
   * Whether this server also queries MusicBrainz.
   *
   * Two reads: the installed plugins, and each library's own metadata fetchers
   * from `/Library/VirtualFolders`. Both are optional endpoints on some builds
   * and both need admin rights, so a failure of either is **unknown**, never
   * "no" — and it never fails the connection test, because a media server that
   * cannot enumerate its plugins is still a media server.
   */
  async musicBrainzTenant(): Promise<MusicBrainzTenant> {
    const readOptional = async (route: string): Promise<unknown> => {
      try {
        const response = await this.http.request(route, "the configuration probe", { allowNotFound: true });
        if (response === null) return null;
        // `readJson` throws `IntegrationError` on a body that is not JSON, which
        // the catch below turns into "unknown" — the same answer as a 404.
        return this.http.readJson(response, "the configuration probe");
      } catch {
        return null;
      }
    };

    const [plugins, libraries] = await Promise.all([
      readOptional("/Plugins"),
      readOptional("/Library/VirtualFolders"),
    ]);
    return musicBrainzTenantOf({ plugins, libraries });
  }

  /**
   * The server's library folders, with their paths.
   *
   * Two endpoints, one answer, in the order worth trying. `/Library/VirtualFolders`
   * carries `Locations` and is what a modern Jellyfin and an Emby both answer;
   * `/Library/MediaFolders` exists on builds whose virtual-folder route is
   * restricted and carries names only, which is still worth showing a person even
   * though it cannot fill a root. A 404 on the first is a fallback, not a failure;
   * a refused key is a failure, because retrying the other route would report
   * "no libraries" for a server we are not allowed to read.
   */
  async libraries(): Promise<readonly MediaLibrary[]> {
    const read = async (route: string): Promise<readonly MediaLibrary[] | null> => {
      const response = await this.http.request(route, "the library listing", { allowNotFound: true });
      if (response === null) return null;
      return mediaLibrariesOf(this.http.readJson(response, "the library listing"));
    };
    const folders = await read("/Library/VirtualFolders");
    if (folders !== null && folders.length > 0) return folders;
    const names = await read("/Library/MediaFolders");
    // An empty virtual-folder list on a server that also has none by name is the
    // honest "no libraries yet", so the fallback's absence is not an error either.
    return folders ?? names ?? [];
  }

  async search(term: string, limit: number): Promise<readonly MediaItem[]> {
    if (typeof term !== "string" || term.trim().length === 0) {
      throw new IntegrationError("invalid", "a search term is required");
    }
    const params = new URLSearchParams({
      Recursive: "true",
      SearchTerm: term.trim(),
      Limit: String(this.boundedLimit(limit)),
      Fields: ITEM_FIELDS,
    });
    const response = await this.http.request(`/Items?${params.toString()}`, "the search request");
    return normaliseItems(this.http.readJson(response, "the search response"));
  }

  async item(id: string): Promise<MediaItem | null> {
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new IntegrationError("invalid", "an item id is required");
    }
    const params = new URLSearchParams({
      Ids: id.trim(),
      Recursive: "true",
      Limit: "1",
      Fields: ITEM_FIELDS,
    });
    const response = await this.http.request(`/Items?${params.toString()}`, "the item lookup", {
      allowNotFound: true,
    });
    if (response === null) return null;
    const items = normaliseItems(this.http.readJson(response, "the item response"));
    return items[0] ?? null;
  }

  async recentlyAdded(limit: number): Promise<readonly MediaItem[]> {
    const params = new URLSearchParams({
      SortBy: "DateCreated",
      SortOrder: "Descending",
      IncludeItemTypes: "Movie,Episode,Audio",
      Recursive: "true",
      Limit: String(this.boundedLimit(limit)),
      Fields: ITEM_FIELDS,
    });
    const response = await this.http.request(
      `/Items?${params.toString()}`,
      "the recently added request",
    );
    return normaliseItems(this.http.readJson(response, "the recently added response"));
  }

  async users(): Promise<readonly MediaServerUser[]> {
    const response = await this.http.request("/Users", "the user listing");
    const payload = this.http.readJson(response, "the user listing");
    if (!Array.isArray(payload)) {
      throw new IntegrationError("invalid", "the user listing did not contain an array");
    }

    const users: MediaServerUser[] = [];
    payload.forEach((entry, index) => {
      if (!isRecord(entry)) {
        throw new IntegrationError("invalid", `the user listing contained a non-object entry at ${index}`);
      }
      const id = optionalText(entry.Id);
      if (id === undefined) {
        throw new IntegrationError("invalid", `the user at ${index} has no id`);
      }
      const policy = isRecord(entry.Policy) ? entry.Policy : null;
      const isAdministrator =
        policy !== null && typeof policy.IsAdministrator === "boolean"
          ? policy.IsAdministrator
          : undefined;
      users.push({
        id,
        name: optionalText(entry.Name) ?? id,
        ...(isAdministrator === undefined ? {} : { isAdministrator }),
      });
    });
    return users;
  }

  /**
   * One user's hearts across the media kinds this adapter understands.
   *
   * The caller's `limit` is the total this read may return. `TotalRecordCount`
   * is used when the server supplies it; a server that omits it is still
   * walked until a short page, so the bound does not depend on an optional
   * field being present. Episodes and seasons are not requested yet: a heart
   * on an episode names an episode, not the series a candidate would need.
   */
  async favourites(userId: string, limit: number): Promise<readonly MediaFavourite[]> {
    if (typeof userId !== "string" || userId.trim().length === 0) {
      throw new IntegrationError("invalid", "a user id is required");
    }
    if (!Number.isInteger(limit) || limit < 1) {
      throw new IntegrationError("invalid", "limit must be a positive integer");
    }

    const favourites: MediaFavourite[] = [];
    let startIndex = 0;
    for (;;) {
      const pageSize = Math.min(this.maxSearchLimit, limit - favourites.length);
      if (pageSize < 1) break;

      const params = new URLSearchParams({
        UserId: userId.trim(),
        IsFavorite: "true",
        Recursive: "true",
        IncludeItemTypes: "Audio,MusicAlbum,MusicArtist,Movie,Series",
        Fields: ITEM_FIELDS,
        SortBy: "SortName",
        SortOrder: "Ascending",
        StartIndex: String(startIndex),
        Limit: String(pageSize),
        EnableTotalRecordCount: "true",
      });
      const response = await this.http.request(
        `/Items?${params.toString()}`,
        "the favourites request",
      );
      const payload = this.http.readJson(response, "the favourites response");
      if (!isRecord(payload) || !Array.isArray(payload.Items)) {
        throw new IntegrationError("invalid", "the favourites response did not contain an Items array");
      }

      const page = normaliseFavourites(payload);
      favourites.push(...page);
      startIndex += payload.Items.length;

      const total =
        typeof payload.TotalRecordCount === "number" ? payload.TotalRecordCount : null;
      if (payload.Items.length === 0) break;
      if (favourites.length >= limit) break;
      if (total !== null && startIndex >= total) break;
      if (payload.Items.length < pageSize) break;
    }

    return favourites.slice(0, limit);
  }
  private async listPlaylists(userId: string): Promise<readonly MediaPlaylist[]> {
    const owner = this.requiredUserId(userId);
    const pageSize = this.maxSearchLimit;
    const playlists: MediaPlaylist[] = [];
    let startIndex = 0;
    for (;;) {
      const params = new URLSearchParams({
        IncludeItemTypes: "Playlist",
        Recursive: "true",
        UserId: owner,
        Fields: "Path,MediaType,ChildCount",
        StartIndex: String(startIndex),
        Limit: String(pageSize),
        EnableTotalRecordCount: "true",
      });
      const response = await this.http.request(`/Items?${params.toString()}`, "the playlist listing");
      const payload = this.http.readJson(response, "the playlist listing");
      if (!isRecord(payload) || !Array.isArray(payload.Items)) {
        throw new IntegrationError("invalid", "the playlist listing did not contain an Items array");
      }
      playlists.push(...payload.Items.map(normalisePlaylist));
      startIndex += payload.Items.length;
      const total = typeof payload.TotalRecordCount === "number" ? payload.TotalRecordCount : null;
      if (payload.Items.length === 0 || payload.Items.length < pageSize) break;
      if (total !== null && startIndex >= total) break;
    }
    return playlists;
  }

  private async playlistEntries(
    playlistId: string,
    userId: string,
  ): Promise<readonly MediaPlaylistEntry[] | null> {
    const id = requiredId(playlistId, "playlistId");
    const owner = this.requiredUserId(userId);
    const pageSize = this.maxSearchLimit;
    const entries: MediaPlaylistEntry[] = [];
    let startIndex = 0;
    for (;;) {
      const params = new URLSearchParams({
        UserId: owner,
        Fields: "Path",
        StartIndex: String(startIndex),
        Limit: String(pageSize),
        EnableTotalRecordCount: "true",
      });
      const response = await this.http.request(
        `/Playlists/${encodeURIComponent(id)}/Items?${params.toString()}`,
        "the playlist entries request",
        { allowNotFound: true },
      );
      if (response === null) return null;
      const payload = this.http.readJson(response, "the playlist entries response");
      if (!isRecord(payload) || !Array.isArray(payload.Items)) {
        throw new IntegrationError("invalid", "the playlist entries response did not contain an Items array");
      }
      entries.push(...payload.Items.map(normalisePlaylistEntry));
      startIndex += payload.Items.length;
      const total = typeof payload.TotalRecordCount === "number" ? payload.TotalRecordCount : null;
      if (payload.Items.length === 0 || payload.Items.length < pageSize) break;
      if (total !== null && startIndex >= total) break;
    }
    return entries;
  }

  private async createPlaylist(
    userId: string,
    input: MediaPlaylistCreateInput,
  ): Promise<{ readonly id: string }> {
    const owner = this.requiredUserId(userId);
    const name = input.name.trim();
    if (name.length === 0) throw new IntegrationError("invalid", "a playlist name is required");
    const response = await this.http.request("/Playlists", "the playlist creation request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Name: name,
        Ids: [],
        UserId: owner,
        MediaType: input.mediaType === "audio" ? "Audio" : "Video",
        IsPublic: input.isPublic,
      }),
    });
    const payload = this.http.readJson(response, "the playlist creation response");
    const id = isRecord(payload) ? optionalText(payload.Id) : undefined;
    if (id === undefined) {
      throw new IntegrationError("invalid", "the playlist creation response carried no playlist id");
    }
    return { id };
  }

  private async addPlaylistItems(
    playlistId: string,
    userId: string,
    itemIds: readonly string[],
  ): Promise<void> {
    const id = requiredId(playlistId, "playlistId");
    const owner = this.requiredUserId(userId);
    if (itemIds.length === 0) return;
    for (const chunk of chunksOf(itemIds, PLAYLIST_CHUNK)) {
      const params = new URLSearchParams({ ids: chunk.join(","), userId: owner });
      await this.http.request(
        `/Playlists/${encodeURIComponent(id)}/Items?${params.toString()}`,
        "the add-to-playlist request",
        { method: "POST" },
      );
    }
  }

  private async removePlaylistItems(
    playlistId: string,
    entryIds: readonly string[],
  ): Promise<void> {
    const id = requiredId(playlistId, "playlistId");
    if (entryIds.length === 0) return;
    for (const chunk of chunksOf(entryIds, PLAYLIST_CHUNK)) {
      const params = new URLSearchParams({ entryIds: chunk.join(",") });
      await this.http.request(
        `/Playlists/${encodeURIComponent(id)}/Items?${params.toString()}`,
        "the remove-from-playlist request",
        { method: "DELETE" },
      );
    }
  }

  private async deletePlaylist(playlistId: string, userId: string): Promise<void> {
    const id = requiredId(playlistId, "playlistId");
    this.requiredUserId(userId);
    await this.http.request(
      `/Items/${encodeURIComponent(id)}`,
      "the playlist deletion request",
      { method: "DELETE", allowNotFound: true },
    );
  }

  private async findAlbum(userId: string, query: MediaAlbumQuery): Promise<MediaAlbumMatch | null> {
    const owner = this.requiredUserId(userId);
    const term = query.title.trim();
    if (term.length === 0) return null;
    const params = new URLSearchParams({
      IncludeItemTypes: "MusicAlbum",
      Recursive: "true",
      SearchTerm: term,
      UserId: owner,
      Fields: "Path,ProviderIds",
      Limit: String(this.maxSearchLimit),
      EnableTotalRecordCount: "false",
    });
    const response = await this.http.request(`/Items?${params.toString()}`, "the album search request");
    const payload = this.http.readJson(response, "the album search response");
    if (!isRecord(payload) || !Array.isArray(payload.Items)) {
      throw new IntegrationError("invalid", "the album search response did not contain an Items array");
    }
    const candidates = payload.Items.map(normaliseAlbumCandidate);
    if (candidates.length === 0) return null;

    const releaseIds = new Set(
      query.releaseIds
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value.length > 0),
    );
    let match = candidates.find((candidate) => {
      const albumId = candidate.providerIds.musicbrainzalbum?.toLowerCase();
      return albumId !== undefined && releaseIds.has(albumId);
    });
    if (match === undefined && query.albumDirectory !== null) {
      const directory = normalisePortablePath(query.albumDirectory).replace(/^\/+/, "");
      if (directory.length > 0) {
        const suffix = `/${directory}`;
        match =
          candidates.find((candidate) => candidate.path !== null && normalisePortablePath(candidate.path).endsWith(suffix)) ??
          candidates.find(
            (candidate) =>
              candidate.path !== null &&
              normalisePortablePath(candidate.path).toLowerCase().endsWith(suffix.toLowerCase()),
          );
      }
    }
    if (match === undefined) return null;

    const tracks = await this.albumTracks(match.id, owner);
    return {
      albumId: match.id,
      name: match.name,
      path: match.path,
      providerIds: match.providerIds,
      tracks,
    };
  }

  private async albumTracks(albumId: string, userId: string): Promise<readonly MediaAlbumTrack[]> {
    const pageSize = this.maxSearchLimit;
    const tracks: MediaAlbumTrack[] = [];
    let startIndex = 0;
    for (;;) {
      const params = new URLSearchParams({
        ParentId: albumId,
        Recursive: "true",
        IncludeItemTypes: "Audio",
        UserId: userId,
        Fields: "Path",
        StartIndex: String(startIndex),
        Limit: String(pageSize),
        EnableTotalRecordCount: "true",
      });
      const response = await this.http.request(`/Items?${params.toString()}`, "the album tracks request");
      const payload = this.http.readJson(response, "the album tracks response");
      if (!isRecord(payload) || !Array.isArray(payload.Items)) {
        throw new IntegrationError("invalid", "the album tracks response did not contain an Items array");
      }
      tracks.push(...payload.Items.map(normaliseAlbumTrack));
      startIndex += payload.Items.length;
      const total = typeof payload.TotalRecordCount === "number" ? payload.TotalRecordCount : null;
      if (payload.Items.length === 0 || payload.Items.length < pageSize) break;
      if (total !== null && startIndex >= total) break;
    }
    return tracks;
  }

  private requiredUserId(userId: string): string {
    return requiredId(userId, "userId");
  }
}
