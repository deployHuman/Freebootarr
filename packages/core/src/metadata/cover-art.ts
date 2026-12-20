/**
 * Cover Art Archive: the online poster for a music release.
 *
 * The archive answers a release id with a redirect to the front cover. We do
 * not fetch the image here; the catalog stores a provider reference and the
 * browser follows it, exactly as it does for a TMDB poster. A redirect is the
 * positive answer, so a request can stay a metadata check and never becomes a
 * second image cache.
 *
 * The lookup is positive or absent: a release with no front cover is a normal
 * answer, not an error. The shared HTTP client owns the timeout and redirect
 * rules; this adapter owns the release-id validation and one throttled queue.
 */

import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import { processThrottle } from "../http/throttle.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES, PayloadCache } from "./cache.js";
import { messageOf } from "../errors.js";

export const COVER_ART_ARCHIVE_PROVIDER_ID = "cover-art-archive";
export const COVER_ART_ARCHIVE_BASE_URL = "https://coverartarchive.org";

const RELEASE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A front-cover answer is one boolean, so the entry count is the whole memory
 * bound and matches the payload providers' ceiling. The byte budget exists
 * because `PayloadCache` requires one; five hundred booleans are a few tens of
 * kilobytes, so it never binds first.
 */
const COVER_ART_CACHE_MAX_ENTRIES = DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES;
const COVER_ART_CACHE_MAX_BYTES = 64 * 1024;

export interface CoverArtArchiveOptions {
  readonly baseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  /** Entry bound for the answer cache; defaults to the adapter's own ceiling. */
  readonly cacheMaxEntries?: number;
  readonly now?: () => number;
  readonly logger?: Logger;
}

export class CoverArtArchive {
  readonly id = COVER_ART_ARCHIVE_PROVIDER_ID;
  private readonly http: HttpClient;
  private readonly throttle;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly cache: PayloadCache;

  constructor(options: CoverArtArchiveOptions = {}) {
    this.http = createHttpClient({
      baseUrl: options.baseUrl ?? COVER_ART_ARCHIVE_BASE_URL,
      timeoutMs: options.timeoutMs ?? CONFIG.http.timeoutMs.default,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    this.throttle = processThrottle(COVER_ART_ARCHIVE_PROVIDER_ID, {
      intervalMs: options.intervalMs ?? CONFIG.provider.requestIntervalMs.default,
      ...(options.now === undefined ? {} : { clock: { now: options.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()) } }),
    });
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? loggerFor("metadata");
    // The same bounded cache the payload providers use. A bare map with a TTL
    // is not a bound: every distinct release id a catalog sweep meets would
    // stay for the life of the process, expired or not.
    this.cache = new PayloadCache({
      ttlMs: CONFIG.provider.cacheTtlMs.default,
      maxEntries: options.cacheMaxEntries ?? COVER_ART_CACHE_MAX_ENTRIES,
      maxBytes: COVER_ART_CACHE_MAX_BYTES,
      now: this.now,
    });
  }

  /**
   * Whether the release has a front cover. A 404 is a negative answer; a
   * network or protocol failure is not, because a provider that did not answer
   * must not be stored as "this release has no art".
   */
  async hasFront(releaseId: string): Promise<boolean> {
    const key = releaseId.trim().toLowerCase();
    if (!RELEASE_ID.test(key)) return false;
    const cached = this.cache.read(key);
    if (cached !== null) return cached.payload === true;

    let front = false;
    try {
      // The shared client always hands back the body, so this read buffers the
      // image up to `maxImageBytes` even though only the status and the type
      // are consulted. A tiny cap is not the substitute: `too-large` carries
      // neither the status nor the content type, so an HTML error page over the
      // probe would be recorded as art. The bytes die with `response`, and the
      // cache keeps the boolean, not the image.
      const response = await this.throttle.run(() =>
        this.http.request({
          url: `release/${encodeURIComponent(key)}/front-250`,
          redirects: "manual",
          maxBytes: CONFIG.http.maxImageBytes.default,
        }),
      );
      if (response.status >= 300 && response.status < 400) {
        front = response.headers.get("location") !== null;
      } else {
        const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
        front = response.status === 200 && contentType.startsWith("image/");
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        front = false;
      } else {
        this.logger.warn("cover art archive lookup failed", {
          releaseId: key,
          error: messageOf(error),
        });
        return false;
      }
    }

    this.cache.write(key, front, this.now());
    return front;
  }
}
