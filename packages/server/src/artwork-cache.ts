/**
 * The artwork cache's routes: what it holds, a bounded backfill, and a prune.
 *
 * The cache itself is core's `library/artwork-cache.ts`; this module is the HTTP
 * face and the one process-wide policy the route cannot express: how many
 * downloads may be in flight. A catalog page asks for a poster per card, so
 * without a ceiling a first visit to a large library would open one request per
 * title at once — the fan-out the repo's transport bound exists to stop.
 *
 * Fetching is deliberately synchronous and capped by `artwork.max_per_run`.
 * A person clicks once and gets a count; running it again continues, because
 * `missingOnly` skips what already exists. A background job with progress would
 * be a second lifecycle to own, and the first version does not need it.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  effectiveSettings,
  fetchArtwork,
  listArtworkCacheCandidates,
  pruneArtworkCache,
  referencedArtworkKeys,
  artworkCacheStats,
  artworkRefOf,
  artworkSourceOf,
  type ArtworkCacheStats,
  type ArtworkCachePruneReport,
  type CachedArtwork,
} from "@freebootarr/core";

import {
  HttpError,
  bodyRecordOrEmpty,
  dryRunOf,
  isRecord,
  readJson,
  requireMethod,
  send,
} from "./http.js";

export interface ArtworkFetchReport {
  readonly dryRun: boolean;
  readonly requested: number;
  readonly fetched: number;
  readonly failed: number;
  readonly bytes: number;
  readonly limit: number;
}

export interface ArtworkCacheDeps {
  stats(): Promise<ArtworkCacheStats>;
  fetchMissing(options: { readonly limit: number; readonly dryRun: boolean }): Promise<ArtworkFetchReport>;
  prune(options: { readonly dryRun: boolean }): Promise<ArtworkCachePruneReport>;
}

let active = 0;
const waiting: (() => void)[] = [];

/** One slot at a time, so a page of posters cannot open a socket per card. */
export async function withArtworkFetchSlot<T>(run: () => Promise<T>): Promise<T> {
  if (active >= CONFIG.artwork.fetchConcurrency.default) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await run();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

const inFlight = new Map<string, Promise<CachedArtwork | null>>();

/**
 * Fill the cache for one reference, sharing an in-flight fetch between callers.
 * Two tabs opening the same poster must not double the provider's traffic.
 */
export function artworkForRef(
  ref: Parameters<typeof fetchArtwork>[0],
): Promise<CachedArtwork | null> {
  const source = artworkSourceOf(ref);
  if (source === null) return Promise.resolve(null);
  const key = `${source.provider}|${source.path ?? ""}|${source.id ?? ""}|${source.size ?? ""}`;
  const existing = inFlight.get(key);
  if (existing !== undefined) return existing;
  const pending = withArtworkFetchSlot(() => fetchArtwork(ref))
    .catch(() => null)
    .finally(() => inFlight.delete(key));
  inFlight.set(key, pending);
  return pending;
}

function numberOr(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

export function defaultArtworkCacheDeps(): ArtworkCacheDeps {
  return {
    stats: async () => {
      const settings = effectiveSettings();
      return artworkCacheStats({ enabled: settings.artwork.enabled });
    },
    fetchMissing: async ({ limit, dryRun }) => {
      const candidates = await listArtworkCacheCandidates({ limit, missingOnly: true });
      const report = { dryRun, requested: candidates.length, fetched: 0, failed: 0, bytes: 0, limit };
      if (dryRun) return report;
      let fetched = 0;
      let failed = 0;
      let bytes = 0;
      // Sequential on purpose: the provider is a courtesy service, and a
      // backfill is a person's deliberate click, not a crawl that races a page.
      for (const candidate of candidates) {
        const cached = await fetchArtwork(artworkRefOf(candidate.source));
        if (cached === null) failed += 1;
        else {
          fetched += 1;
          bytes += cached.bytes;
        }
      }
      return { ...report, fetched, failed, bytes };
    },
    prune: async ({ dryRun }) => {
      return pruneArtworkCache({ dryRun, keep: referencedArtworkKeys() });
    },
  };
}

export async function handleArtworkCache(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  deps: ArtworkCacheDeps = defaultArtworkCacheDeps(),
): Promise<boolean> {
  if (path === "/api/artwork/cache") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { cache: await deps.stats() });
    return true;
  }

  if (path === "/api/artwork/cache/fetch") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    if (body !== null && !isRecord(body)) throw new HttpError(400, "the body must be an object or empty");
    const raw = bodyRecordOrEmpty(body);
    const settings = effectiveSettings();
    const limit = numberOr(
      raw.limit,
      settings.artwork.max_per_run,
      1,
      settings.artwork.max_per_run,
    );
    // A backfill writes cache files, so it previews unless the caller says
    // otherwise — the same default the import planner and prune use.
    const dryRun = dryRunOf(raw);
    send(response, 200, await deps.fetchMissing({ limit, dryRun }));
    return true;
  }

  if (path === "/api/artwork/cache/prune") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    if (body !== null && !isRecord(body)) throw new HttpError(400, "the body must be an object or empty");
    // A prune is destructive, so only an explicit `dryRun: false` applies it;
    // the same default the import planner uses.
    const dryRun = dryRunOf(bodyRecordOrEmpty(body));
    send(response, 200, await deps.prune({ dryRun }));
    return true;
  }

  return false;
}
