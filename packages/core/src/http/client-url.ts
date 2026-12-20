/**
 * URL resolution and the origin lock for the outbound HTTP client.
 *
 * The lock runs before a socket is opened, for the first URL and for every
 * redirect hop. A loopback, link-local or metadata host is refused even when
 * allowlisted; only the configured `baseUrl` origin may be one, because that
 * is how a homelab runs a proxy.
 */

import { HttpError } from "./types.js";

/**
 * Loopback, link-local and metadata hosts are never fetched, even when listed
 * in `allowOrigins`. The configured `baseUrl` origin is exempt, because a
 * homelab indexer legitimately runs on 127.0.0.1.
 */
function isLinkLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "metadata" || host.endsWith(".internal")) return true;
  if (host === "::1" || host === "::" || host.startsWith("fe80:")) return true;
  if (host === "0.0.0.0") return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^127\./.test(host)) return true;
  // A v4-mapped v6 literal is the same address wearing a hat. WHATWG URL
  // normalises it to ::ffff:xxxx:yyyy, so decode it before deciding.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped !== null) {
    const [, highHex, lowHex] = mapped;
    // The pattern cannot match without both halves; a literal it cannot decode
    // is treated as blocked, because this check refuses rather than resolves.
    if (highHex === undefined || lowHex === undefined) return true;
    const high = Number.parseInt(highHex, 16);
    const low = Number.parseInt(lowHex, 16);
    return isLinkLocalHost(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  return false;
}

function parseAbsolute(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new TypeError(`${field} must be an absolute URL`, { cause });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError(`${field} must use http or https`);
  }
  return url;
}

export interface UrlPolicyOptions {
  /** Origin lock plus URL building for relative request paths. */
  readonly baseUrl?: string | undefined;
  /** Extra origins, e.g. a tracker CDN. A loopback one is still refused. */
  readonly allowOrigins?: readonly string[] | undefined;
  /**
   * Extra origins by hostname suffix, for a provider that serves its images
   * from a numbered CDN host (`ia801504.us.archive.org`).
   */
  readonly allowOriginSuffixes?: readonly string[] | undefined;
}

export interface UrlPolicy {
  resolve(raw: string): URL;
  /** The origin lock. Runs for the first URL and for every redirect hop. */
  assertAllowed(url: URL): void;
}

export function createUrlPolicy(options: UrlPolicyOptions): UrlPolicy {
  const baseUrl = options.baseUrl === undefined ? null : parseAbsolute(options.baseUrl, "baseUrl");
  // A relative path resolved against a base with a path prefix must keep that
  // prefix, so the base is treated as a directory (query and hash dropped).
  const baseForRelative =
    baseUrl === null
      ? null
      : (() => {
          const directory = new URL(baseUrl.href);
          directory.search = "";
          directory.hash = "";
          if (!directory.pathname.endsWith("/")) directory.pathname += "/";
          return directory;
        })();

  const allowOrigins = new Set<string>();
  for (const entry of options.allowOrigins ?? []) {
    allowOrigins.add(parseAbsolute(entry, "allowOrigins entry").origin);
  }

  // A suffix is a hostname rule, not an origin rule: the CDN number in front of
  // `us.archive.org` changes per request, and listing every host would be a
  // list that goes stale. The leading dot is required so a caller cannot write
  // `archive.org` and accidentally admit `evil-archive.org`.
  const allowSuffixes: string[] = [];
  for (const entry of options.allowOriginSuffixes ?? []) {
    const suffix = entry.trim().toLowerCase();
    if (!suffix.startsWith(".") || suffix.length < 3 || suffix.includes("/")) {
      throw new TypeError("allowOriginSuffixes entries must be a leading-dot hostname suffix");
    }
    allowSuffixes.push(suffix);
  }

  function resolve(raw: string): URL {
    if (baseUrl === null) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch (cause) {
        throw new HttpError("unsupported", "request url is not absolute and no baseUrl is set", {
          cause,
        });
      }
      return url;
    }
    try {
      return new URL(raw, baseForRelative ?? baseUrl);
    } catch (cause) {
      throw new HttpError("unsupported", "request url cannot be parsed", { cause });
    }
  }

  function assertAllowed(url: URL): void {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new HttpError("unsupported", `${url.protocol} is not an http scheme`);
    }
    // The operator configured this origin, so loopback and LAN are allowed here.
    if (baseUrl !== null && url.origin === baseUrl.origin) return;
    if (isLinkLocalHost(url.hostname)) {
      throw new HttpError(
        "blocked-host",
        `${url.hostname} is a loopback, link-local or metadata host and is never a request target`,
      );
    }
    if (allowOrigins.has(url.origin)) return;
    const hostname = url.hostname.toLowerCase();
    if (
      allowSuffixes.some(
        (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix),
      )
    ) {
      return;
    }
    throw new HttpError(
      "blocked-host",
      `${url.host} left the configured origin and is not allowlisted`,
    );
  }

  return { resolve, assertAllowed };
}
