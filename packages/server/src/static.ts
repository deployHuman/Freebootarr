/**
 * Static hosting for the built UI.
 *
 * One process serves both the API and the UI, so there is no CORS, no second
 * container and no proxy to misconfigure. The UI is a static export, so this
 * only has to resolve a path to a file and refuse anything outside the root.
 */

import fs, { createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerResponse } from "node:http";

import { CONFIG } from "@freebootarr/core";
import { acceptedEncoding, compressStream, VARY_ENCODING } from "./compress.js";
import {
  CACHE_CONTROL_IMMUTABLE,
  CACHE_CONTROL_NO_STORE,
  HEADER_ACCEPT_ENCODING,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_LENGTH,
  HEADER_CONTENT_TYPE,
  JSON_CONTENT_TYPE,
  OCTET_STREAM_MIME,
} from "./http.js";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": JSON_CONTENT_TYPE,
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": JSON_CONTENT_TYPE,
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

/**
 * Types worth compressing on the wire.
 *
 * Text and code shrink several-fold; PNG, JPEG, WebP, WOFF2 and the icon set are
 * already compressed, so spending CPU to add a gzip frame would grow them.
 */
const COMPRESSIBLE: ReadonlySet<string> = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".map",
  ".svg",
  ".txt",
  ".webmanifest",
]);

/** First existing candidate, or null. `null` in the env disables static hosting. */
export function resolveUiDir(): string | null {
  const configured = process.env.FREEBOOTARR_UI_DIR;
  if (configured === "none" || configured === "") return null;
  if (configured !== undefined) {
    return fs.existsSync(configured) ? configured : null;
  }

  const here = fileURLToPath(new URL("./", import.meta.url));
  const candidates = [
    path.resolve(here, "../../ui/out"),
    path.resolve(here, "../../ui"),
    path.resolve(here, "../../../packages/ui/out"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return null;
}

function candidatesFor(root: string, pathname: string): string[] {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // `/%E0%A4%A` is not a path, it is a broken escape. Returning no candidates
    // lets the route table answer 404; letting the `URIError` escape made a
    // malformed URL into a 500 with a stack trace in the log.
    return [];
  }
  const relative = decoded.startsWith("/") ? decoded.slice(1) : decoded;
  const base = path.resolve(root, relative);

  // Refuse anything that escapes the root, including via an encoded segment.
  if (base !== root && !base.startsWith(root + path.sep)) return [];

  if (decoded.endsWith("/")) {
    return [path.join(base, "index.html")];
  }

  const extension = path.extname(decoded);
  if (extension.length > 0) return [base];

  // Static export with trailingSlash writes `route/index.html`.
  return [path.join(base, "index.html"), `${base}.html`, base];
}

/**
 * Serves `pathname` from `root`. Returns false when nothing matched, so the
 * caller can fall through to the API's JSON 404.
 */
export function serveStatic(
  root: string,
  pathname: string,
  method: string,
  response: ServerResponse,
): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  const page = pathname.replace(/\/$/, "");
  // Removed dashboard pages must not fall through to the shell fallback below;
  // there are no legacy redirects in this tree.
  if (
    page === "/wanted" ||
    page === "/decisions" ||
    page === "/import" ||
    page === "/activity/import" ||
    page === "/lookup" ||
    page === "/taste/inbox" ||
    page === "/auth" ||
    page === "/tokens" ||
    page === "/clients" ||
    page === "/sites" ||
    page === "/integrations" ||
    page === "/jobs" ||
    page === "/tags" ||
    page === "/library/scan" ||
    page === "/library/metadata" ||
    page === "/library/review"
  ) return false;

  let file: string | null = null;
  for (const candidate of candidatesFor(root, pathname)) {
    try {
      if (fs.statSync(candidate).isFile()) {
        file = candidate;
        break;
      }
    } catch {
      // Try the next candidate.
    }
  }

  // An unknown path answers 404 with the exported not-found page instead of
  // the shell, so a typo or a retired route cannot look like a working page.
  let status = 200;
  if (file === null) {
    const notFound = path.join(root, "404.html");
    if (!fs.existsSync(notFound)) return false;
    file = notFound;
    status = 404;
  }

  // Streamed, not read whole. This handler serves the dashboard, and one page
  // load asks for a dozen `_next` chunks at once: `readFileSync` held every one
  // of those files in memory simultaneously and bounded neither size nor
  // concurrency, which made an ordinary page load the process's peak footprint.
  // A stream costs a fixed buffer per response instead.
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    // The file vanished between the lookup above and now; that is a 404, not a
    // crash in the middle of a response.
    return false;
  }

  const extension = path.extname(file).toLowerCase();
  const immutable = /\/_next\/static\//.test(file);
  // A chunk is fetched on every cold visit; the same bytes compressed are a
  // fraction of the transfer, which is what a remote page open actually costs.
  const encoding =
    size >= CONFIG.http.compressMinBytes.default && COMPRESSIBLE.has(extension)
      ? acceptedEncoding(response.req?.headers[HEADER_ACCEPT_ENCODING])
      : null;

  // Next's static export emits its router payloads as `__next.*.txt`. They are
  // not plain text, and serving them as text/plain makes the client router fall
  // back to a full page load instead of a client-side transition.
  const rsc = /\/__next[^/]*\.txt$/.test(file);

  response.writeHead(status, {
    [HEADER_CONTENT_TYPE]: rsc
      ? "text/x-component; charset=utf-8"
      : (CONTENT_TYPES[extension] ?? OCTET_STREAM_MIME),
    // A compressed body is chunked: its length is not known until the stream
    // ends, and promising the file's own size would truncate the response.
    ...(encoding === null ? { [HEADER_CONTENT_LENGTH]: size } : {}),
    ...(encoding === null ? {} : { "content-encoding": encoding, vary: VARY_ENCODING }),
    [HEADER_CACHE_CONTROL]: immutable ? CACHE_CONTROL_IMMUTABLE : CACHE_CONTROL_NO_STORE,
    "x-content-type-options": "nosniff",
  });

  if (method === "HEAD") {
    response.end();
    return true;
  }

  const stream = createReadStream(file);
  const body = encoding === null ? stream : stream.pipe(compressStream(encoding));
  // The response is halfway written once the first chunk lands, so an error
  // here cannot become a 500. Destroying is the only honest outcome: a short
  // body with a promised `content-length` would leave the client waiting.
  stream.on("error", () => {
    response.destroy();
  });
  // A client that navigates away must not leave the read (or the compressor)
  // running.
  response.on("close", () => {
    stream.destroy();
    if (body !== stream) body.destroy();
  });
  body.pipe(response);
  return true;
}
