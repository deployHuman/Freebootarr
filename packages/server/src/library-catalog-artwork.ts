/**
 * The artwork route and music artwork conversion.
 *
 * Artwork is served from one of three places: the local artwork cache for a
 * provider reference, a provider redirect, or a file inside a configured
 * library root. The route never serves an arbitrary path.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, promises as fs } from "node:fs";
import nodePath from "node:path";
import {
  MEDIA_TYPES,
  METADATA_ARTWORK_KINDS,
  effectiveSettings,
  isWithinRoot,
  libraryRootFor,
  readCachedArtwork,
  readEmbeddedArtwork,
  artworkSourceOf,
  artworkUrl,
  type ArtworkRef,
  type MetadataArtworkKind,
} from "@freebootarr/core";
import {
  CACHE_CONTROL_IMMUTABLE,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_LENGTH,
  HEADER_CONTENT_TYPE,
  HttpError,
  requireMethod,
} from "./http.js";
import { artworkForRef } from "./artwork-cache.js";
import { catalogKeyParam } from "./library-catalog-request.js";
import type { LibraryCatalogDeps } from "./library-catalog-deps.js";

const ARTWORK_PATH = new RegExp(
  `^/api/artwork/([^/]+)/(${METADATA_ARTWORK_KINDS.join("|")})(?:/(\\d+))?$`,
);

/** Convert a fetched cover image to the configured sidecar format. */
export async function convertMusicArtwork(input: {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly format: "jpeg" | "png";
}): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | null> {
  try {
    const { default: sharp } = await import("sharp");
    let pipeline = sharp(Buffer.from(input.bytes));
    pipeline =
      input.format === "jpeg"
        ? pipeline.jpeg({ quality: 90, mozjpeg: true })
        : pipeline.png({ compressionLevel: 9 });
    const output = await pipeline.toBuffer();
    return {
      bytes: new Uint8Array(output),
      mime: input.format === "jpeg" ? "image/jpeg" : "image/png",
    };
  } catch {
    return null;
  }
}

export async function handleLibraryCatalogArtwork(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  deps: LibraryCatalogDeps,
): Promise<boolean> {
  const artwork = ARTWORK_PATH.exec(path);
  if (artwork !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const catalogKey = catalogKeyParam(artwork[1]);
    const kind = artwork[2] as MetadataArtworkKind;
    const index = artwork[3] === undefined ? 0 : Number(artwork[3]);
    if (!Number.isSafeInteger(index) || index < 0) throw new HttpError(400, "artwork index must be a non-negative integer");
    const metadata = deps.metadataByKey(catalogKey);
    const primary =
      index === 0 && (kind === "poster" || kind === "backdrop")
        ? kind === "poster" ? metadata?.poster : metadata?.backdrop
        : null;
    const ref: ArtworkRef | null =
      primary ??
      metadata?.artwork.filter((entry) => entry.kind === kind).map((entry) => entry.ref)[index] ??
      null;
    if (ref === null || ref.kind === "none") {
      throw new HttpError(404, "no artwork is stored for this title");
    }
    if (ref.kind === "provider") {
      // The cache is the first answer, and the provider is the fallback rather
      // than the reverse: a catalog page must work offline once its art has been
      // seen, and a cache miss is ordinary. A failed fetch leaves the redirect
      // below exactly as it was, so a provider outage never blanks the page.
      const cacheEnabled = effectiveSettings().artwork.enabled;
      const cached = cacheEnabled
        ? (await readCachedArtwork(ref)) ?? (await artworkForRef(ref))
        : null;
      if (cached !== null) {
        const stat = await fs.stat(cached.file).catch(() => null);
        if (stat !== null && stat.isFile() && stat.size === cached.bytes) {
          response.writeHead(200, {
            [HEADER_CONTENT_TYPE]: cached.mime,
            [HEADER_CONTENT_LENGTH]: cached.bytes,
            // The blob is named by its own hash, so this body never changes.
            [HEADER_CACHE_CONTROL]: CACHE_CONTROL_IMMUTABLE,
          });
          const stream = createReadStream(cached.file);
          stream.on("error", () => response.destroy());
          stream.pipe(response);
          return true;
        }
      }
      if (ref.provider === "cover-art-archive") {
        const releaseId = ref.id?.trim() ?? "";
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(releaseId)
        ) {
          throw new HttpError(404, "the Cover Art Archive reference has no release id");
        }
        response.writeHead(302, {
          location: `https://coverartarchive.org/release/${releaseId}/front-500`,
          [HEADER_CACHE_CONTROL]: "public, max-age=86400",
        });
        response.end();
        return true;
      }
      if (ref.provider === "fanarttv") {
        const source = artworkSourceOf(ref);
        if (source === null) throw new HttpError(404, "the Fanart.tv artwork reference is not usable");
        response.writeHead(302, {
          location: artworkUrl(source),
          [HEADER_CACHE_CONTROL]: "public, max-age=86400",
        });
        response.end();
        return true;
      }
      const size = ref.size ?? (kind === "poster" ? "w342" : "w780");
      const imagePath = ref.path;
      if (
        imagePath === undefined ||
        !imagePath.startsWith("/") ||
        imagePath.includes("..") ||
        imagePath.includes("://")
      ) {
        throw new HttpError(404, "the provider image reference is not usable");
      }
      response.writeHead(302, {
        location: `https://image.tmdb.org/t/p/${size}${imagePath}`,
        [HEADER_CACHE_CONTROL]: "public, max-age=86400",
      });
      response.end();
      return true;
    }

    // A local path is served only when it is a regular file inside a configured
    // library root. The API is local, but a mistaken catalog row must not turn
    // the artwork route into an arbitrary-file reader.
    if (ref.path === undefined) {
      throw new HttpError(404, "the local artwork reference has no path");
    }
    const real = await fs.realpath(ref.path).catch(() => null);
    if (real === null) throw new HttpError(404, "the artwork file is no longer readable");
    const stat = await fs.stat(real).catch(() => null);
    if (stat === null || !stat.isFile()) {
      throw new HttpError(404, "the artwork file is no longer readable");
    }
    const configuredRoots = await Promise.all(
      MEDIA_TYPES.map(async (mediaType) => {
        const root = libraryRootFor(mediaType, effectiveSettings());
        return root.trim() === "" ? null : fs.realpath(root).catch(() => null);
      }),
    );
    if (!configuredRoots.some((root) => root !== null && isWithinRoot(root, real))) {
      throw new HttpError(403, "the artwork is outside every configured library root");
    }
    if (ref.kind === "embedded") {
      const embedded = await readEmbeddedArtwork(real);
      if (embedded === null) throw new HttpError(404, "the media file carries no artwork");
      response.writeHead(200, {
        [HEADER_CONTENT_TYPE]: embedded.mime,
        [HEADER_CONTENT_LENGTH]: embedded.data.length,
        [HEADER_CACHE_CONTROL]: "public, max-age=3600",
      });
      response.end(embedded.data);
      return true;
    }
    const extension = nodePath.extname(real).toLowerCase();
    const contentType =
      extension === ".png"
        ? "image/png"
        : extension === ".webp"
          ? "image/webp"
          : extension === ".jpg" || extension === ".jpeg"
            ? "image/jpeg"
            : null;
    if (contentType === null) throw new HttpError(404, "the artwork file is not an image");
    response.writeHead(200, {
      [HEADER_CONTENT_TYPE]: contentType,
      [HEADER_CONTENT_LENGTH]: stat.size,
      [HEADER_CACHE_CONTROL]: "public, max-age=3600",
    });
    const stream = createReadStream(real);
    stream.on("error", () => response.destroy());
    stream.pipe(response);
    return true;
  }

  return false;
}
