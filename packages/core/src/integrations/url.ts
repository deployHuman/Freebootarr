/**
 * One home for the base-URL rules every integration shares.
 *
 * It used to live in `instance.ts`. It moved because the adapters need it and
 * importing the store from an adapter would make the registry and the store
 * import each other. The rules are the same: trim, require http(s), strip a
 * trailing slash, refuse credentials and refuse a URL that already points at a
 * web interface.
 *
 * Jellyfin serves `/web` as a client page and `/emby` as the legacy prefix;
 * Plex serves `/web` as its client page. Appending API paths below any of them
 * produces a 404 that looks like an auth problem.
 */

import { IntegrationError } from "./errors.js";
import { requireTrimmedText } from "../validators.js";

export function normaliseBaseUrl(value: string): string {
  const trimmed = requireTrimmedText(value, "baseUrl");

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (cause) {
    throw new IntegrationError("invalid", "baseUrl must be an absolute URL", { cause });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new IntegrationError("invalid", "baseUrl must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new IntegrationError("invalid", "baseUrl must not contain credentials");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new IntegrationError("invalid", "baseUrl must not contain a query or fragment");
  }

  const decodedPath = (() => {
    try {
      return decodeURIComponent(url.pathname);
    } catch {
      return url.pathname;
    }
  })();
  const segments = decodedPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.toLowerCase());
  if (segments.some((segment) => segment === "web" || segment === "emby")) {
    throw new IntegrationError(
      "invalid",
      "baseUrl must point at the server, not its /web or /emby interface",
    );
  }

  const origin = `${url.protocol}//${url.host}`;
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${origin}${pathname}`;
}
