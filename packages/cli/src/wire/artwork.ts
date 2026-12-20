/** The artwork cache. Mirrors `packages/server/src/artwork-cache.ts`. */

export interface ArtworkCacheStatsView {
  dir: string;
  enabled: boolean;
  writable: boolean;
  images: number;
  bytes: number;
  oldestFetchedAt: string | null;
  newestFetchedAt: string | null;
  totalBytes: number | null;
  freeBytes: number | null;
  maxTotalBytes: number;
  retentionDays: number;
}

export interface ArtworkCacheResponse {
  cache: ArtworkCacheStatsView;
}

export interface ArtworkFetchResponse {
  dryRun: boolean;
  requested: number;
  fetched: number;
  failed: number;
  bytes: number;
  limit: number;
}

export interface ArtworkPruneResponse {
  dryRun: boolean;
  images: number;
  bytes: number;
  removed: number;
  bytesFreed: number;
  keptReferenced: number;
}
