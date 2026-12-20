/**
 * Artist portraits for the taste picker.
 *
 * MusicBrainz identifies an artist but does not host a picture, so two hits
 * with the same name stay text-only unless another source answers. This adapter
 * asks Deezer's public artist search — no credential, one request per query —
 * and keeps only an exact-name match, because a picture attached to the wrong
 * artist is worse than no picture in a list whose whole job is disambiguation.
 *
 * Two bounds keep the answer honest:
 * - a name that appears twice with different pictures is ambiguous and is
 *   dropped rather than guessed;
 * - only an https URL on Deezer's own image CDN is returned, so the browser is
 *   never pointed at an arbitrary host by a third-party response.
 *
 * The lookup is decoration. A failure answers an empty list, never an error the
 * search has to carry.
 */

import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import { processThrottle } from "../http/throttle.js";
import { isRecord } from "../json.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import { foldKey } from "../text/index.js";
import { PayloadCache } from "./cache.js";

export const ARTIST_ART_PROVIDER_ID = "deezer";
export const DEEZER_BASE_URL = "https://api.deezer.com";

/** One search answers at most this many artists; the picker shows fewer. */
const RESULT_LIMIT = 25;
const CACHE_MAX_ENTRIES = 200;
const CACHE_MAX_BYTES = 256 * 1024;

const IMAGE_HOSTS: ReadonlySet<string> = new Set([
  "cdn-images.dzcdn.net",
  "e-cdns-images.dzcdn.net",
]);

export interface ArtistImage {
  /** The provider's display name, exactly as its search returned it. */
  readonly name: string;
  /** An https URL on the image CDN; safe to put in an <img src>. */
  readonly url: string;
}

export interface ArtistArtOptions {
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  readonly now?: () => number;
  readonly logger?: Logger;
}

function imageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !IMAGE_HOSTS.has(url.hostname)) return null;
  return url.toString();
}

/** The first usable size Deezer names, largest small enough for a 48px row. */
function pictureOf(entry: Record<string, unknown>): string | null {
  for (const field of ["picture_medium", "picture_big", "picture", "picture_xl", "picture_small"]) {
    const url = imageUrl(entry[field]);
    if (url !== null) return url;
  }
  return null;
}

/**
 * The usable name → picture pairs in one search answer.
 *
 * Exported for the adapter's test: the ambiguity and host rules are the part
 * worth pinning, and they are pure.
 */
export function parseArtistImages(payload: unknown): ArtistImage[] {
  if (!isRecord(payload)) return [];
  const data = payload.data;
  if (!Array.isArray(data)) return [];

  const byName = new Map<string, ArtistImage | null>();
  for (const entry of data.slice(0, RESULT_LIMIT)) {
    if (!isRecord(entry)) continue;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const url = pictureOf(entry);
    if (name === "" || url === null) continue;

    const key = foldKey(name);
    const existing = byName.get(key);
    if (existing === undefined) {
      byName.set(key, { name, url });
    } else if (existing !== null && existing.url !== url) {
      // Two providers of the same name with different faces: a picker cannot
      // choose between them, so it shows neither.
      byName.set(key, null);
    }
  }

  return [...byName.values()].filter((entry): entry is ArtistImage => entry !== null);
}

export class ArtistArtLookup {
  readonly id = ARTIST_ART_PROVIDER_ID;
  private readonly http: HttpClient;
  private readonly throttle;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly cache: PayloadCache;

  constructor(options: ArtistArtOptions = {}) {
    this.http = createHttpClient({
      baseUrl: options.baseUrl ?? DEEZER_BASE_URL,
      timeoutMs: options.timeoutMs ?? CONFIG.http.timeoutMs.default,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    this.throttle = processThrottle(ARTIST_ART_PROVIDER_ID, {
      intervalMs: options.intervalMs ?? CONFIG.provider.requestIntervalMs.default,
      ...(options.now === undefined
        ? {}
        : {
            clock: {
              now: options.now,
              sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
            },
          }),
    });
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? loggerFor("metadata");
    this.cache = new PayloadCache({
      ttlMs: options.cacheTtlMs ?? CONFIG.provider.cacheTtlMs.default,
      maxEntries: options.cacheMaxEntries ?? CACHE_MAX_ENTRIES,
      maxBytes: CACHE_MAX_BYTES,
      now: this.now,
    });
  }

  /**
   * Pictures for the artists a search term names, keyed by exact folded name.
   * A provider outage is an empty answer: the caller has text results already.
   */
  async images(query: string): Promise<readonly ArtistImage[]> {
    const trimmed = query.trim();
    if (trimmed === "") return [];

    const key = foldKey(trimmed);
    const cached = this.cache.read(key);
    if (cached !== null) return cached.payload as readonly ArtistImage[];

    try {
      const payload = await this.throttle.run(() =>
        this.http.getJson(
          `search/artist?q=${encodeURIComponent(trimmed)}&limit=${RESULT_LIMIT}`,
        ),
      );
      const images = parseArtistImages(payload);
      this.cache.write(key, images, this.now());
      return images;
    } catch (error) {
      // A 404 is not expected from this API; every failure is decoration
      // missing, not a fact to cache.
      this.logger.debug("artist art lookup failed", {
        error: error instanceof HttpError ? error.message : error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
