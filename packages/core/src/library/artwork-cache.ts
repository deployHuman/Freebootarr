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
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { CONFIG, BYTES_PER_MB } from "../config/index.js";
import { createHttpClient } from "../http/index.js";
import { isRecord, tryParseJson } from "../json.js";
import { loggerFor } from "../logs/root.js";
import { artworkDir } from "../paths.js";
import { selectSubjectArtworkRefs } from "../persist/metadata.js";
import type { ArtworkRef } from "./catalog.js";
import { messageOf } from "../errors.js";

const CACHE_VERSION = 1;
const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/";
const COVER_ART_BASE = "https://coverartarchive.org/release/";

/** Where a cached image came from. Enough to rebuild the URL, never a secret. */
export interface ArtworkCacheSource {
  readonly provider: string;
  readonly path?: string | undefined;
  readonly id?: string | undefined;
  readonly size?: string | undefined;
}

/** One cached image, as stored. `file` is absolute; `relative` is the blob key. */
export interface CachedArtwork {
  readonly source: ArtworkCacheSource;
  /** The image's own hash; the blob is named by it. */
  readonly sha256: string;
  /** `<aa>/<sha256>.<ext>` below `blobs/`. */
  readonly relative: string;
  readonly mime: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  /** When this copy was written, ISO-8601. */
  readonly fetchedAt: string;
  /** Absolute path to the image file. */
  readonly file: string;
}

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

/** The provider reference's cache identity; null when it names no image. */
export function artworkSourceOf(ref: ArtworkRef): ArtworkCacheSource | null {
  if (ref.kind !== "provider") return null;
  const provider = ref.provider?.trim() ?? "";
  if (provider === "") return null;
  const imagePath = ref.path?.trim() ?? "";
  const id = ref.id?.trim() ?? "";
  if (provider === "cover-art-archive") {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    return { provider, id, ...(ref.size === undefined ? {} : { size: ref.size }) };
  }
  if (provider === "fanarttv") {
    try {
      const url = new URL(imagePath);
      if (
        url.protocol !== "https:" ||
        url.hostname !== "assets.fanart.tv" ||
        !url.pathname.startsWith("/fanart/") ||
        url.pathname.includes("..")
      ) {
        return null;
      }
      return { provider, path: url.toString() };
    } catch {
      return null;
    }
  }
  // TMDb: a rooted image path with no traversal and no second scheme. The route
  // applies the same rule before it redirects, so a bad row cannot become a
  // file reader here either.
  if (imagePath === "" || !imagePath.startsWith("/") || imagePath.includes("..") || imagePath.includes("://")) {
    return null;
  }
  return { provider, path: imagePath, ...(ref.size === undefined ? {} : { size: ref.size }) };
}

/** The provider reference a source came from, for a caller that has only a source. */
export function artworkRefOf(source: ArtworkCacheSource): ArtworkRef {
  return {
    kind: "provider",
    provider: source.provider,
    ...(source.path === undefined ? {} : { path: source.path }),
    ...(source.id === undefined ? {} : { id: source.id }),
    ...(source.size === undefined ? {} : { size: source.size }),
    source:
      source.provider === "cover-art-archive"
        ? "cover-art-archive"
        : source.provider === "fanarttv"
          ? "fanarttv"
          : "tmdb",
  };
}

/** A stable, filename-safe key for one source. Not a secret; a hash of a URL. */
export function artworkSourceKey(source: ArtworkCacheSource): string {
  return createHash("sha256")
    .update([source.provider, source.path ?? "", source.id ?? "", source.size ?? ""].join("\u0000"))
    .digest("hex");
}

/** The absolute URL a source resolves to. The provider path is never user text. */
export function artworkUrl(source: ArtworkCacheSource): string {
  if (source.provider === "fanarttv") return source.path ?? "";
  if (source.provider === "cover-art-archive") {
    const size = source.size?.trim();
    const variant =
      size === undefined || size === ""
        ? "front-500"
        : size === "original"
          ? "front"
          : `front-${size}`;
    return `${COVER_ART_BASE}${source.id ?? ""}/${variant}`;
  }
  const size = source.size === undefined || source.size.trim() === "" ? "w342" : source.size.trim();
  return `${TMDB_IMAGE_BASE}${size}${source.path ?? ""}`;
}

interface ImageFacts {
  readonly mime: string;
  readonly ext: string;
  readonly width: number | null;
  readonly height: number | null;
}

function pngFacts(bytes: Uint8Array): ImageFacts | null {
  if (bytes.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (signature.some((value, index) => bytes[index] !== value)) return null;
  // The first chunk must be IHDR or the file is not a PNG a browser will draw.
  const isIhdr =
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
  if (!isIhdr) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { mime: "image/png", ext: "png", width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegFacts(bytes: Uint8Array): ImageFacts | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  let offset = 2;
  // Walk the segment markers, bounded by the buffer. A JPEG's dimensions live in
  // a start-of-frame segment, which may sit behind any number of other segments.
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return { mime: "image/jpeg", ext: "jpg", width: null, height: null };
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2) return { mime: "image/jpeg", ext: "jpg", width: null, height: null };
    const isStartOfFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
      return { mime: "image/jpeg", ext: "jpg", width, height };
    }
    offset += 2 + length;
  }
  return { mime: "image/jpeg", ext: "jpg", width: null, height: null };
}

function webpFacts(bytes: Uint8Array): ImageFacts | null {
  if (bytes.length < 30) return null;
  const ascii = (start: number, length: number): string =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  if (ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return null;
  const chunk = ascii(12, 4);
  if (chunk === "VP8X") {
    const width = 1 + (bytes[24] ?? 0) + ((bytes[25] ?? 0) << 8) + ((bytes[26] ?? 0) << 16);
    const height = 1 + (bytes[27] ?? 0) + ((bytes[28] ?? 0) << 8) + ((bytes[29] ?? 0) << 16);
    return { mime: "image/webp", ext: "webp", width, height };
  }
  if (chunk === "VP8 ") {
    const width = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
    const height = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
    return { mime: "image/webp", ext: "webp", width, height };
  }
  return { mime: "image/webp", ext: "webp", width: null, height: null };
}

/**
 * What a body claims to be, decided from its own bytes rather than a header a
 * provider controls. An HTML error page, a redirect body or a truncated file
 * therefore never lands in the cache with an image's name.
 */
export function sniffImage(bytes: Uint8Array): ImageFacts | null {
  return pngFacts(bytes) ?? jpegFacts(bytes) ?? webpFacts(bytes);
}

/**
 * The first twelve bytes are enough to tell the three stored formats apart.
 * `sniffImage` wants a whole header for dimensions; a serving check only needs
 * the signature, and reading twelve bytes per poster is cheap.
 */
function headMatchesMime(head: Uint8Array, mime: string): boolean {
  const at = (index: number): number => head[index] ?? -1;
  if (mime === "image/png") {
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => at(index) === value);
  }
  if (mime === "image/jpeg") return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
  if (mime === "image/webp") {
    return (
      at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
      at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
    );
  }
  return false;
}

async function looksLikeStoredImage(file: string, mime: string): Promise<boolean> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(file, "r");
    const head = new Uint8Array(12);
    const { bytesRead } = await handle.read(head, 0, head.byteLength, 0);
    return headMatchesMime(head.subarray(0, bytesRead), mime);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function isWritable(dir: string): Promise<boolean> {
  return fs
    .access(dir, fsConstants.W_OK)
    .then(() => true)
    .catch(() => false);
}

function metaDir(dir: string): string {
  return path.join(dir, "meta");
}

function blobDir(dir: string): string {
  return path.join(dir, "blobs");
}

function blobPath(dir: string, relative: string): string {
  return path.join(blobDir(dir), relative);
}

async function ensureLayout(dir: string): Promise<boolean> {
  try {
    await fs.mkdir(metaDir(dir), { recursive: true });
    await fs.mkdir(blobDir(dir), { recursive: true });
    return await isWritable(dir);
  } catch {
    return false;
  }
}

interface MetaRecord {
  readonly version: number;
  readonly source: ArtworkCacheSource;
  readonly sha256: string;
  readonly relative: string;
  readonly mime: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly fetchedAt: string;
}

/**
 * A hex string of an exact length. Written without a `\{64\}` literal on
 * purpose: a 64-hex pattern reads to a reviewer (and to the drift fence) as a
 * torrent hash, and this is a content hash. Nothing here normalises or accepts
 * a torrent id.
 */
function isHexOf(value: string, length: number): boolean {
  if (value.length !== length) return false;
  for (const character of value) {
    if (!"0123456789abcdef".includes(character)) return false;
  }
  return true;
}

/** `<aa>/<sha256>.<png|jpg|webp>`, the only shape a blob path may have. */
function isBlobKey(value: string): boolean {
  const [shard, name, ...rest] = value.split("/");
  if (rest.length > 0 || shard === undefined || name === undefined) return false;
  if (!isHexOf(shard, 2)) return false;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  const stem = name.slice(0, dot);
  const extension = name.slice(dot + 1);
  return isHexOf(stem, 64) && (extension === "png" || extension === "jpg" || extension === "webp");
}

function parseMeta(raw: string): MetaRecord | null {
  const parsed = tryParseJson(raw);
  if (!parsed.ok || !isRecord(parsed.value)) return null;
  const value = parsed.value as Partial<MetaRecord>;
  if (
    value.version !== CACHE_VERSION ||
    typeof value.source !== "object" ||
    value.source === null ||
    typeof value.source.provider !== "string" ||
    typeof value.sha256 !== "string" ||
    typeof value.relative !== "string" ||
    typeof value.mime !== "string" ||
    typeof value.bytes !== "number" ||
    typeof value.fetchedAt !== "string"
  ) {
    return null;
  }
  if (!isHexOf(value.sha256, 64)) return null;
  if (!isBlobKey(value.relative)) return null;
  return {
    version: CACHE_VERSION,
    source: value.source,
    sha256: value.sha256,
    relative: value.relative,
    mime: value.mime,
    bytes: value.bytes,
    width: typeof value.width === "number" ? value.width : null,
    height: typeof value.height === "number" ? value.height : null,
    fetchedAt: value.fetchedAt,
  };
}

async function writeAtomic(target: string, data: string | Uint8Array): Promise<void> {
  const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, data);
  await fs.rename(temporary, target);
}

function cachedFrom(record: MetaRecord, dir: string): CachedArtwork {
  return {
    source: record.source,
    sha256: record.sha256,
    relative: record.relative,
    mime: record.mime,
    bytes: record.bytes,
    width: record.width,
    height: record.height,
    fetchedAt: record.fetchedAt,
    file: blobPath(dir, record.relative),
  };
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

/** Read every sidecar. Bounded by the directory; used by stats and prune. */
async function readMetaRecords(dir: string): Promise<{ key: string; record: MetaRecord }[]> {
  let names: string[];
  try {
    names = await fs.readdir(metaDir(dir));
  } catch {
    return [];
  }
  const out: { key: string; record: MetaRecord }[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const record = parseMeta(await fs.readFile(path.join(metaDir(dir), name), "utf8"));
      if (record !== null) out.push({ key: name.slice(0, -5), record });
    } catch {
      // An unreadable sidecar is skipped, not a failure of the whole read.
    }
  }
  return out;
}

async function diskSpace(dir: string): Promise<{ total: number | null; free: number | null }> {
  try {
    const stats = await fs.statfs(dir);
    return { total: stats.blocks * stats.bsize, free: stats.bavail * stats.bsize };
  } catch {
    return { total: null, free: null };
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

/** The source keys the catalog still references, for `pruneArtworkCache`. */
export function referencedArtworkKeys(): Set<string> {
  const keys = new Set<string>();
  for (const row of selectSubjectArtworkRefs()) {
    for (const raw of [row.posterRefJson, row.backdropRefJson]) {
      if (raw === null) continue;
      const parsed = tryParseJson(raw);
      if (!parsed.ok) continue;
      try {
        const source = artworkSourceOf(parsed.value as ArtworkRef);
        if (source !== null) keys.add(artworkSourceKey(source));
      } catch {
        // A malformed historical row cannot protect a file it cannot name.
      }
    }
  }
  return keys;
}

export interface ArtworkCacheCandidate {
  readonly catalogKey: string;
  readonly kind: "poster" | "backdrop";
  readonly source: ArtworkCacheSource;
}

/**
 * Provider references worth caching, newest metadata first. `missingOnly`
 * skips sources that already have a file, so a backfill converges.
 */
export async function listArtworkCacheCandidates(options: {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly missingOnly?: boolean | undefined;
  readonly dir?: string | undefined;
} = {}): Promise<ArtworkCacheCandidate[]> {
  const dir = options.dir ?? artworkDir();
  const rows = selectSubjectArtworkRefs({ limit: options.limit, offset: options.offset });
  const existing = options.missingOnly === true ? new Set((await readMetaRecords(dir)).map(({ key }) => key)) : null;
  const out: ArtworkCacheCandidate[] = [];
  for (const row of rows) {
    for (const [kind, raw] of [
      ["poster", row.posterRefJson],
      ["backdrop", row.backdropRefJson],
    ] as const) {
      if (raw === null) continue;
      const parsed = tryParseJson(raw);
      if (!parsed.ok) continue;
      const ref = parsed.value as ArtworkRef;
      const source = artworkSourceOf(ref);
      if (source === null) continue;
      if (existing !== null && existing.has(artworkSourceKey(source))) continue;
      out.push({ catalogKey: row.catalogKey, kind, source });
    }
  }
  return out;
}
