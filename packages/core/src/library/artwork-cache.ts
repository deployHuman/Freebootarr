/**
 * The artwork cache: one local copy of every provider image the catalog needs.
 *
 * A poster is a reference, not a copy. `local` and `embedded` artwork is read
 * from the library as it is; a `provider` reference names a TMDb path or a Cover
 * Art Archive release id and used to be answered with a redirect, which meant
 * every page load depended on a third party and the library could not show art
 * offline. This module keeps the bytes once, beside the database rather than
 * inside a media folder, so a read-only library still shows posters and a later
 * copy into the library is a local file move.
 *
 * Two directories, both under `artworkDir()`:
 *
 *   meta/<source-key>.json    where the image came from, when, and its hash
 *   blobs/<aa>/<sha256>.<ext> the bytes, named by their own hash
 *
 * Content addressing is not decoration. Two releases that share a poster share
 * one blob, re-fetching the same image writes nothing new, and a `stat` plus a
 * hash comparison detects a truncated file without trusting a length column.
 * The sidecar is what makes a copied directory self-describing: `meta/` alone
 * answers "how old is this, and which title asked for it".
 *
 * Bounds live in `config/`: one image, one run, the whole directory and its
 * retention. The fetch uses the shared HTTP client with `maxBytes`, so a lying
 * `content-length` or an endless stream is refused rather than buffered — the
 * cap is enforced on the stream, not after it.
 *
 * The cache is never authoritative. A missing, corrupt or unwritable cache
 * returns null and the caller keeps the provider redirect; a media library must
 * not lose its posters because a cache volume is absent.
 */

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { CONFIG, BYTES_PER_MB } from "../config/index.js";
import { createHttpClient } from "../http/index.js";
import { loggerFor } from "../logs/root.js";
import { artworkDir } from "../paths.js";
import type { ArtworkRef } from "./catalog.js";
import { messageOf } from "../errors.js";
import {
  CACHE_VERSION,
  blobPath,
  cachedFrom,
  diskSpace,
  ensureLayout,
  isWritable,
  metaDir,
  parseMeta,
  readMetaRecords,
  writeAtomic,
  type MetaRecord,
} from "./artwork-cache-fs.js";
import { looksLikeStoredImage, sniffImage } from "./artwork-cache-sniff.js";
import {
  artworkSourceKey,
  artworkSourceOf,
  artworkUrl,
  type ArtworkCacheSource,
  type CachedArtwork,
} from "./artwork-cache-source.js";

export { artworkRefOf, artworkUrl } from "./artwork-cache-source.js";
export { artworkSourceKey, artworkSourceOf };
export type { ArtworkCacheSource, CachedArtwork } from "./artwork-cache-source.js";
export { sniffImage } from "./artwork-cache-sniff.js";
export {
  listArtworkCacheCandidates,
  referencedArtworkKeys,
  type ArtworkCacheCandidate,
} from "./artwork-cache-candidates.js";

export interface ArtworkCacheStats {
  readonly dir: string;
  readonly enabled: boolean;
  readonly writable: boolean;
  readonly images: number;
  readonly bytes: number;
  readonly oldestFetchedAt: string | null;
  readonly newestFetchedAt: string | null;
  readonly totalBytes: number | null;
  readonly freeBytes: number | null;
  readonly maxTotalBytes: number;
  readonly retentionDays: number;
}

export interface ArtworkCacheOptions {
  /** Defaults to `artworkDir()`; a test passes a temporary directory. */
  readonly dir?: string | undefined;
  /** Defaults to the shared HTTP client; a test passes a fake fetch. */
  readonly fetch?: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly userAgent?: string | undefined;
}

export interface ArtworkCachePruneOptions extends ArtworkCacheOptions {
  /** Defaults to true: a prune reports before it deletes. */
  readonly dryRun?: boolean | undefined;
  /** Source keys the catalog still references; never pruned. */
  readonly keep?: ReadonlySet<string> | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly retentionDays?: number | undefined;
}

export interface ArtworkCachePruneReport {
  readonly dryRun: boolean;
  readonly images: number;
  readonly bytes: number;
  readonly removed: number;
  readonly bytesFreed: number;
  readonly keptReferenced: number;
}

/** The cached copy of one provider reference, or null when there is none. */
export async function readCachedArtwork(
  ref: ArtworkRef,
  options: ArtworkCacheOptions = {},
): Promise<CachedArtwork | null> {
  const source = artworkSourceOf(ref);
  if (source === null) return null;
  const dir = options.dir ?? artworkDir();
  const key = artworkSourceKey(source);
  let raw: string;
  try {
    raw = await fs.readFile(path.join(metaDir(dir), `${key}.json`), "utf8");
  } catch {
    return null;
  }
  const record = parseMeta(raw);
  if (record === null) return null;
  const file = blobPath(dir, record.relative);
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size !== record.bytes) return null;
  } catch {
    return null;
  }
  // A size check catches a truncated file; a twelve-byte magic check catches a
  // body that was replaced wholesale (an HTML error page under a .png name).
  // A full hash on every poster request would read the whole image for no
  // better answer than the write path's own hash already gave.
  if (!(await looksLikeStoredImage(file, record.mime))) return null;
  return cachedFrom(record, dir);
}

/**
 * Write bytes already in hand. Refuses anything that is not a bounded, valid
 * image; the caller gets null rather than a corrupt cache entry.
 */
export async function storeArtworkBytes(
  source: ArtworkCacheSource,
  bytes: Uint8Array,
  options: ArtworkCacheOptions = {},
): Promise<CachedArtwork | null> {
  const maxBytes = CONFIG.artwork.maxImageMb.default * BYTES_PER_MB;
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
  const facts = sniffImage(bytes);
  if (facts === null) return null;
  const dir = options.dir ?? artworkDir();
  if (!(await ensureLayout(dir))) return null;

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const relative = `${sha256.slice(0, 2)}/${sha256}.${facts.ext}`;
  const target = blobPath(dir, relative);
  const now = (options.now ?? (() => new Date()))().toISOString();

  try {
    // The blob may already exist from another title; its content is its name, so
    // an existing file is the same image and needs no rewrite.
    const existing = await fs.stat(target).catch(() => null);
    if (existing === null || existing.size !== bytes.byteLength) {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await writeAtomic(target, bytes);
    }
    const record: MetaRecord = {
      version: CACHE_VERSION,
      source,
      sha256,
      relative,
      mime: facts.mime,
      bytes: bytes.byteLength,
      width: facts.width,
      height: facts.height,
      fetchedAt: now,
    };
    await writeAtomic(
      path.join(metaDir(dir), `${artworkSourceKey(source)}.json`),
      `${JSON.stringify(record)}\n`,
    );
    return cachedFrom(record, dir);
  } catch (error) {
    loggerFor("artwork.cache").warn("could not write the artwork cache", {
      reason: messageOf(error),
    });
    return null;
  }
}

/**
 * Download one provider image and store it.
 *
 * `maxBytes` on the shared client is the memory bound: the body is refused on
 * the stream, so a provider that lies about its length or never ends costs one
 * capped allocation at worst. The response's own `content-type` is ignored in
 * favour of the bytes, because that header is the provider's claim.
 */
export async function fetchArtwork(
  ref: ArtworkRef,
  options: ArtworkCacheOptions = {},
): Promise<CachedArtwork | null> {
  const source = artworkSourceOf(ref);
  if (source === null) return null;
  const maxBytes = CONFIG.artwork.maxImageMb.default * BYTES_PER_MB;
  const client = createHttpClient({
    timeoutMs: CONFIG.artwork.fetchTimeoutMs.default,
    userAgent: options.userAgent ?? CONFIG.http.userAgentProduct.default,
    retries: 1,
    // Two hosts, both named by the image URL we build ourselves. Cover Art
    // Archive answers its `front-500` path with a redirect into a numbered
    // archive.org CDN host, which is why the suffix form exists; TMDb serves
    // from one origin.
    allowOrigins: [
      "https://image.tmdb.org",
      "https://coverartarchive.org",
      "https://assets.fanart.tv",
    ],
    allowOriginSuffixes: [".archive.org"],
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  try {
    const response = await client.request({ url: artworkUrl(source), maxBytes });
    if (response.status < 200 || response.status >= 300) {
      loggerFor("artwork.cache").info("artwork was not served", {
        provider: source.provider,
        status: response.status,
      });
      return null;
    }
    return await storeArtworkBytes(source, response.bytes, options);
  } catch (error) {
    // A missing image is an ordinary answer: the caller falls back to the
    // redirect, and a provider that is down must not break a catalog page.
    loggerFor("artwork.cache").info("artwork fetch failed", {
      provider: source.provider,
      reason: messageOf(error),
    });
    return null;
  }
}

/** Fetch one provider image and return its bytes from the cache. */
export async function fetchArtworkBytes(
  ref: ArtworkRef,
  options: ArtworkCacheOptions = {},
): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | null> {
  const cached = await fetchArtwork(ref, options);
  if (cached === null) return null;
  try {
    const bytes = await fs.readFile(cached.file);
    return { bytes: new Uint8Array(bytes), mime: cached.mime };
  } catch {
    return null;
  }
}

/** What a settings page needs: size, count, freshness and the volume's own space. */
export async function artworkCacheStats(
  options: ArtworkCacheOptions & { readonly enabled?: boolean } = {},
): Promise<ArtworkCacheStats> {
  const dir = options.dir ?? artworkDir();
  const records = await readMetaRecords(dir);
  let bytes = 0;
  let oldest: string | null = null;
  let newest: string | null = null;
  for (const { record } of records) {
    bytes += record.bytes;
    if (oldest === null || record.fetchedAt < oldest) oldest = record.fetchedAt;
    if (newest === null || record.fetchedAt > newest) newest = record.fetchedAt;
  }
  const space = await diskSpace(dir);
  return {
    dir,
    enabled: options.enabled ?? CONFIG.artwork.enabled.default,
    writable: await isWritable(dir),
    images: records.length,
    bytes,
    oldestFetchedAt: oldest,
    newestFetchedAt: newest,
    totalBytes: space.total,
    freeBytes: space.free,
    maxTotalBytes: CONFIG.artwork.maxTotalMb.default * BYTES_PER_MB,
    retentionDays: CONFIG.artwork.retentionDays.default,
  };
}

/**
 * Remove expired and over-ceiling images.
 *
 * Referenced sources are never pruned: the point of the cache is that the
 * catalog still has its art. `keep` is the set of source keys the metadata rows
 * name; an image whose title was removed becomes a candidate like any other.
 * Dry run is the default, and it counts the same work without deleting.
 */
export async function pruneArtworkCache(
  options: ArtworkCachePruneOptions = {},
): Promise<ArtworkCachePruneReport> {
  const dir = options.dir ?? artworkDir();
  const dryRun = options.dryRun !== false;
  const now = options.now ?? (() => new Date());
  const retentionDays = options.retentionDays ?? CONFIG.artwork.retentionDays.default;
  const maxTotalBytes = options.maxTotalBytes ?? CONFIG.artwork.maxTotalMb.default * BYTES_PER_MB;
  const keep = options.keep ?? new Set<string>();

  const records = await readMetaRecords(dir);
  const cutoff =
    retentionDays > 0 ? new Date(now().getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString() : null;

  const doomed = new Set<string>();
  let keptReferenced = 0;
  // Oldest first, so the size ceiling removes the coldest copies.
  const byAge = [...records].sort((left, right) => left.record.fetchedAt.localeCompare(right.record.fetchedAt));
  let remaining = records.reduce((sum, entry) => sum + entry.record.bytes, 0);
  for (const entry of byAge) {
    if (keep.has(entry.key)) {
      keptReferenced += 1;
      continue;
    }
    const expired = cutoff !== null && entry.record.fetchedAt < cutoff;
    const overCeiling = remaining > maxTotalBytes;
    if (!expired && !overCeiling) continue;
    doomed.add(entry.key);
    remaining -= entry.record.bytes;
  }

  const keepBlob = new Set(
    records.filter((entry) => !doomed.has(entry.key)).map((entry) => entry.record.relative),
  );
  const doomedBlobs = new Set(
    records.filter((entry) => doomed.has(entry.key)).map((entry) => entry.record.relative),
  );
  for (const relative of keepBlob) doomedBlobs.delete(relative);

  let removed = 0;
  for (const entry of records) {
    if (!doomed.has(entry.key)) continue;
    removed += 1;
  }
  let blobBytesFreed = 0;
  for (const relative of doomedBlobs) {
    try {
      blobBytesFreed += (await fs.stat(blobPath(dir, relative))).size;
    } catch {
      // Already gone; nothing to count.
    }
  }

  if (!dryRun) {
    for (const key of doomed) {
      await fs.rm(path.join(metaDir(dir), `${key}.json`), { force: true });
    }
    for (const relative of doomedBlobs) {
      await fs.rm(blobPath(dir, relative), { force: true });
    }
    // An empty shard directory is harmless but untidy; removing it keeps a
    // person's `du` output meaningful.
    for (const relative of doomedBlobs) {
      const shard = path.dirname(blobPath(dir, relative));
      await fs.rmdir(shard).catch(() => undefined);
    }
  }

  // The freed figure is the bytes of the blobs actually going away, not the
  // sidecar sizes: a blob shared with a kept source is not freed, and reporting
  // it as freed would overstate what a prune bought.
  return {
    dryRun,
    images: records.length,
    bytes: remaining,
    removed,
    bytesFreed: blobBytesFreed,
    keptReferenced,
  };
}
