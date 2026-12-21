/**
 * Popularity and tag signals for discovery.
 *
 * These are not `CandidateSource`s: a sitewide chart and an artist's tags say
 * nothing about whether a release exists. They enrich a candidate the domain
 * already has, so each lookup is a plain function and the music domain decides
 * where the signal lands. Radio play evidence lives in its own domain.
 *
 * Every network read goes through the shared client, and every option that
 * affects timing or shape is injectable so a test never touches the network or
 * a real clock. A missing signal is normal, not an error: popularity returns
 * empty on failure, while only a malformed 200 from ListenBrainz is loud
 * enough to be an `HttpError`.
 */

import { CONFIG } from "../../config/index.js";
import { DISCOVERY_DEFAULTS } from "../../config/discovery.js";
import { createHttpClient, HttpError } from "../../http/index.js";
import { providerQueueFor } from "../../provider-pacing.js";
import type { SerialThrottle } from "../../http/throttle.js";
import { foldKey, stripTrailingSlash } from "../../text/index.js";
import { isRecord } from "../../json.js";

/**
 * The defaults the caller should pass from `config/`. They live here until the
 * settings layer owns them, and are exported so config wiring references this
 * object instead of re-typing the numbers.
 */
export const SIGNALS_DEFAULTS = Object.freeze({
  listenbrainzRange: DISCOVERY_DEFAULTS.popularity.listenbrainzRange,
  listenbrainzCount: DISCOVERY_DEFAULTS.popularity.listenbrainzCount,
  listenbrainzBaseUrl: "https://api.listenbrainz.org/1",
  listenbrainzTimeoutMs: CONFIG.http.timeoutMs.default,
  musicbrainzBaseUrl: "https://musicbrainz.org/ws/2",
  genreTtlDays: DISCOVERY_DEFAULTS.tagCacheDays,
  genreBreaker: DISCOVERY_DEFAULTS.tagLookupBreaker,
  genrePaceMs: CONFIG.provider.requestIntervalMs.default,
});

export interface SignalsOptions {
  readonly listenbrainzRange?: string;
  readonly listenbrainzCount?: number;
  readonly listenbrainzBaseUrl?: string;
  /** Overrides the per-provider default; ListenBrainz is 30 s. */
  readonly timeoutMs?: number;
  readonly userAgent?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

/**
 * Fold case, accents and punctuation into one match key.
 *
 * The implementation is `foldKey` in `text/names.ts`, the one normaliser every
 * caller in this tree compares names with, so radio, charts, enrichment and
 * search cannot drift apart. It is the same key as the former private copy for
 * Latin names, with two pinned improvements: compatibility forms fold too
 * (`①` → `1`, full-width `Ａ` → `a`) and a Hangul key stays composed (`한`,
 * not decomposed Jamo).
 */
export function normaliseArtistName(name: string): string {
  return foldKey(name);
}

/**
 * Sitewide ListenBrainz chart, keyed by MusicBrainz artist id.
 *
 * The chart is optional seasoning: an unreachable service or a refused request
 * means "no popularity data today", not a failed run. A 200 that is not the
 * documented shape is different — that is a provider bug we should see.
 */
export async function fetchPopularity(
  options: SignalsOptions = {},
): Promise<ReadonlyMap<string, number>> {
  const base = stripTrailingSlash(
    options.listenbrainzBaseUrl ?? SIGNALS_DEFAULTS.listenbrainzBaseUrl,
  );
  const range = options.listenbrainzRange ?? SIGNALS_DEFAULTS.listenbrainzRange;
  const count = positiveInteger(
    options.listenbrainzCount ?? SIGNALS_DEFAULTS.listenbrainzCount,
  );
  const http = createHttpClient({
    baseUrl: base,
    timeoutMs: options.timeoutMs ?? SIGNALS_DEFAULTS.listenbrainzTimeoutMs,
    fetch: options.fetch,
    userAgent: options.userAgent,
  });

  let payload: unknown;
  try {
    payload = await http.getJson(
      `stats/sitewide/artists?range=${encodeURIComponent(range)}&count=${count}`,
    );
  } catch {
    return new Map();
  }

  const body = isRecord(payload) ? payload.payload : undefined;
  const rows = isRecord(body) && Array.isArray(body.artists) ? body.artists : null;
  if (rows === null) {
    throw new HttpError(
      "invalid-response",
      "ListenBrainz sitewide stats answered without a payload.artists array",
    );
  }

  const chart = new Map<string, number>();
  for (const row of rows) {
    if (!isRecord(row)) {
      throw new HttpError("invalid-response", "ListenBrainz sitewide stats has a non-object row");
    }
    const mbid = typeof row.artist_mbid === "string" ? row.artist_mbid.trim() : "";
    if (mbid.length === 0) continue;
    chart.set(mbid, toCount(row.listen_count));
  }
  return chart;
}

export interface GenreCache {
  tags: Record<string, { tags: string[]; ts: string }>;
}

export interface ArtistGenreOptions {
  readonly baseUrl?: string;
  readonly ttlDays?: number;
  readonly breaker?: number;
  readonly userAgent: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly paceMs?: number;
  /** See `releases.ts`: a test's queue over a fake clock, or the host's. */
  readonly throttle?: SerialThrottle;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * One artist to resolve genre tags for.
 *
 * `artistId` is the shared identity and the key results come back under; the
 * display `artist` is there so a source that resolves by name (rather than by
 * MusicBrainz id) can still answer for the same artist.
 */
export interface ArtistGenreQuery {
  readonly artistId: string;
  readonly artist: string;
}

/**
 * A pluggable source of artist genre tags for discovery.
 *
 * MusicBrainz is the default, but it is rate-limited and often busy, so the
 * composition takes whichever source the caller selects. An unavailable
 * lookup is a missing entry, never a thrown run.
 */
export interface ArtistGenreSource {
  readonly id: string;
  fetch(
    artists: readonly ArtistGenreQuery[],
    cache: GenreCache,
    options: ArtistGenreOptions,
  ): Promise<{ genres: ReadonlyMap<string, readonly string[]>; cache: GenreCache }>;
}

/**
 * MusicBrainz tags per artist, served from a cache first.
 *
 * Tags are expensive and MusicBrainz answers 503 often enough that a bad night
 * would otherwise empty the list, so a stale cached answer beats no answer. A
 * run of consecutive failures means the provider is degraded rather than slow:
 * the breaker stops the sweep and returns what it has instead of hammering the
 * host for every remaining candidate.
 */
export async function fetchArtistGenres(
  mbids: readonly string[],
  cache: GenreCache,
  options: ArtistGenreOptions,
): Promise<{ genres: ReadonlyMap<string, readonly string[]>; cache: GenreCache }> {
  const base = stripTrailingSlash(
    options.baseUrl ?? SIGNALS_DEFAULTS.musicbrainzBaseUrl,
  );
  const ttlDays = nonNegativeNumber(options.ttlDays ?? SIGNALS_DEFAULTS.genreTtlDays);
  const breaker = Math.max(
    1,
    positiveInteger(options.breaker ?? SIGNALS_DEFAULTS.genreBreaker),
  );
  const paceMs = nonNegativeNumber(options.paceMs ?? SIGNALS_DEFAULTS.genrePaceMs);
  const at = (options.now ?? (() => new Date()))();
  const cutoff = at.getTime() - ttlDays * 86_400_000;
  const sleep = options.sleep ?? defaultSleep;
  const http = createHttpClient({
    baseUrl: base,
    // A transport retry would bypass the pace and the breaker below, so the
    // two policies stay in this module.
    retries: 0,
    fetch: options.fetch,
    userAgent: options.userAgent,
  });

  // The one queue for this host, shared with every other MusicBrainz caller.
  const hostQueue =
    options.throttle ?? providerQueueFor(base, { intervalMs: paceMs });

  const genres = new Map<string, readonly string[]>();
  const tags: GenreCache["tags"] = { ...cache.tags };
  let consecutiveFailures = 0;

  for (const mbid of mbids) {
    const cached = tags[mbid];
    if (cached !== undefined && isFresh(cached.ts, cutoff)) {
      genres.set(mbid, [...cached.tags]);
      continue;
    }

    try {
      // Through the **host** queue, shared with the metadata provider and the
      // release-window source: MusicBrainz measures the rate for the whole
      // source address, so a private sleep here would be a third client the
      // provider cannot see. The queue's interval replaces this sweep's own
      // pace; the extra sleep only applies when a caller set none.
      const artistPath = `artist/${encodeURIComponent(mbid)}?inc=tags&fmt=json`;
      const payload = await hostQueue.run(async () => {
        if (hostQueue.interval === 0 && paceMs > 0) await sleep(paceMs);
        return http.getJson(artistPath);
      });
      const fetched = readTags(payload);
      genres.set(mbid, fetched);
      tags[mbid] = { tags: fetched, ts: at.toISOString() };
      consecutiveFailures = 0;
    } catch {
      // Prefer a stale answer over dropping the candidate entirely.
      if (cached !== undefined && cached.tags.length > 0) {
        genres.set(mbid, [...cached.tags]);
        consecutiveFailures = 0;
        continue;
      }
      consecutiveFailures += 1;
      if (consecutiveFailures >= breaker) break;
    }
  }

  return { genres, cache: { tags } };
}

/** The default artist genre source: MusicBrainz artist tags. */
export const musicBrainzArtistGenreSource: ArtistGenreSource = {
  id: "musicbrainz",
  fetch(artists, cache, options) {
    const mbids = artists.map((entry) => entry.artistId).filter((id) => id.length > 0);
    return fetchArtistGenres(mbids, cache, options);
  },
};

function readTags(payload: unknown): string[] {
  const raw = isRecord(payload) && Array.isArray(payload.tags) ? payload.tags : null;
  if (raw === null) {
    throw new HttpError("invalid-response", "MusicBrainz artist answered without a tags array");
  }
  const tags: string[] = [];
  for (const tag of raw) {
    if (isRecord(tag) && typeof tag.name === "string" && tag.name.length > 0) {
      tags.push(tag.name.toLowerCase());
    }
  }
  return tags;
}

function isFresh(stamp: string, cutoff: number): boolean {
  const parsed = Date.parse(stamp);
  return Number.isFinite(parsed) && parsed >= cutoff;
}


function toCount(value: unknown): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

function positiveInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 1;
}

function nonNegativeNumber(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

