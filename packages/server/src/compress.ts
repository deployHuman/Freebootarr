/**
 * Response compression for the two bodies this process writes: API JSON and the
 * static UI.
 *
 * This is the one place that knows how a body is encoded on the wire, so the
 * route modules and the static handler only ask for it. Brotli is preferred and
 * gzip is the fallback, chosen from the request's own `Accept-Encoding` with
 * `q=0` honoured: a client that refuses an encoding must never be sent it.
 *
 * Small bodies stay identity. Below the configured threshold the framing
 * overhead is larger than the saving, and a 90-byte error should not become a
 * compressed response.
 */

import { createBrotliCompress, createGzip, gzipSync, brotliCompressSync } from "node:zlib";
import type { Transform } from "node:stream";

export type ContentEncoding = "br" | "gzip";

interface Candidate {
  readonly encoding: ContentEncoding;
  readonly q: number;
}

/** Parse one `Accept-Encoding` header into the encodings worth offering. */
function parse(header: string | undefined): Candidate[] {
  if (header === undefined) return [];
  const out: Candidate[] = [];
  for (const part of header.split(",")) {
    const [rawName, ...params] = part.split(";");
    const name = rawName?.trim().toLowerCase() ?? "";
    let q = 1;
    for (const param of params) {
      const [key, value] = param.split("=");
      if (key?.trim().toLowerCase() === "q" && value !== undefined) {
        const parsed = Number(value.trim());
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (name === "br" || name === "gzip") out.push({ encoding: name, q });
  }
  return out;
}

/**
 * The best encoding this client accepts, or null for identity.
 *
 * `*` is not treated as gzip: a wildcard says "anything", and a body a client
 * cannot decode is worse than a larger one. Only the two names we emit count.
 */
export function acceptedEncoding(
  header: string | string[] | undefined,
): ContentEncoding | null {
  const value = Array.isArray(header) ? header.join(",") : header;
  const candidates = parse(value).filter((entry) => entry.q > 0);
  if (candidates.length === 0) return null;
  const rank = (encoding: ContentEncoding): number => (encoding === "br" ? 0 : 1);
  candidates.sort((left, right) => right.q - left.q || rank(left.encoding) - rank(right.encoding));
  return candidates[0]?.encoding ?? null;
}

/** One whole buffer, for a JSON body the caller already holds. */
export function compressBuffer(buffer: Buffer, encoding: ContentEncoding): Buffer {
  return encoding === "br" ? brotliCompressSync(buffer) : gzipSync(buffer);
}

/** A stream for a file too large to hold; the caller pipes it into the response. */
export function compressStream(encoding: ContentEncoding): Transform {
  return encoding === "br" ? createBrotliCompress() : createGzip();
}

/** The response header that tells a cache the body varies by encoding. */
export const VARY_ENCODING = "accept-encoding";
