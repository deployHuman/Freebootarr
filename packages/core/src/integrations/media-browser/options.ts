/**
 * Construction options for the MediaBrowser (Jellyfin and Emby) adapter.
 *
 * Kept apart from the client facade so a caller's option surface is readable on
 * its own: every tunable is injected, never read from a hidden global, and the
 * operational defaults still come from `config/` in the constructor.
 */

export interface MediaBrowserClientOptions {
  /** e.g. `http://jellyfin.lan:8096` or a reverse-proxied path. */
  baseUrl: string;
  apiKey: string;
  /** The product this row names; the adapter never guesses it from a reply. */
  family: "jellyfin" | "emby";
  /** Defaults to `MEDIA_BROWSER_TIMEOUT_MS`; a test may shorten it. */
  timeoutMs?: number;
  /** Defaults to the shared JSON cap; the composition passes the effective one. */
  maxBytes?: number;
  /** Defaults to `MEDIA_BROWSER_MAX_LIMIT`; the composition passes the setting. */
  maxSearchLimit?: number;
  /** Defaults to `globalThis.fetch`; every test supplies a fake. */
  fetch?: typeof fetch;
}
