/**
 * Which address an import may read.
 *
 * The same rule the scan uses for a target: an IPv4 literal must be private.
 * A name is accepted because the person typed it — a Docker name only the old
 * app resolves is a legitimate thing to try, and the failure is reported when
 * it does not answer. Credentials in the URL are refused: the key travels in a
 * header, and a URL that carries one ends up in a log.
 */

import { ipv4Of } from "../discovery/network.js";
import { isPrivateAddress } from "../discovery/target.js";
import { ARR_API_ROOTS, ArrImportError } from "./types.js";

/**
 * The parsed base of one app. The returned URL keeps any path prefix
 * (`http://host:8989/sonarr`) and has no query, hash or trailing slash.
 */
export function arrTarget(raw: string): URL {
  const value = raw.trim();
  if (value.length === 0) {
    throw new ArrImportError("invalid-target", "an address is required");
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ArrImportError(
      "invalid-target",
      `${value} is not an absolute http or https address`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ArrImportError("invalid-target", "an address must use http or https");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new ArrImportError(
      "invalid-target",
      "put the credential in the key field, not in the address",
    );
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new ArrImportError("invalid-target", "an address must not carry a query or fragment");
  }
  const address = ipv4Of(url.hostname);
  if (address !== null && !isPrivateAddress(address)) {
    throw new ArrImportError(
      "invalid-target",
      `${address} is not a private address; an import reads a service on your own network`,
    );
  }

  url.pathname = url.pathname.replace(/\/+$/, "");
  if (url.pathname.length === 0) url.pathname = "/";
  return url;
}

/** The path a request path is appended to, without a trailing slash. */
function basePathOf(target: URL): string {
  return target.pathname === "/" ? "" : target.pathname;
}

/**
 * The API roots worth trying, in order. When the app's `initialize.json`
 * named one, that is the only candidate; otherwise the versions are tried
 * under the typed prefix first, then at the origin, because a prefixed install
 * and a root install answer different paths.
 */
export function arrApiRootCandidates(target: URL, provided?: string): string[] {
  if (provided !== undefined && provided.trim().length > 0) {
    return [normaliseApiRoot(provided)];
  }

  const prefix = basePathOf(target);
  const roots: string[] = [];
  for (const version of ARR_API_ROOTS) {
    if (prefix.length > 0) roots.push(`${prefix}${version}`);
    roots.push(version);
  }
  return [...new Set(roots)];
}

/** `api/v3`, `/api/v3/` and `/api/v3` mean the same root. */
export function normaliseApiRoot(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** The absolute URL of one resource under an API root. */
export function arrResourceUrl(target: URL, apiRoot: string, resourcePath: string): string {
  return `${target.origin}${normaliseApiRoot(apiRoot)}/${resourcePath}`;
}
