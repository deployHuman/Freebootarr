/**
 * The cache identity of a provider image, and the URLs its sources resolve to.
 */

import { createHash } from "node:crypto";

import type { ArtworkRef } from "./catalog.js";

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
