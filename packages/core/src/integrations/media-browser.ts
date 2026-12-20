/**
 * Jellyfin and Emby's adapter of the media-server port.
 *
 * The two products share the MediaBrowser API family, so they share one
 * translation and one client; the family is explicit because the products
 * disagree about `ProductName`, some parameter casing and the routes that need
 * a user id. A row is never guessed into the other family.
 *
 * Transport only: a request, a credential header and a translation into the
 * normalised `MediaItem`. It never retries, never follows a redirect and never
 * decides whether a hit means "in the library" — a 3xx could move the token to
 * another host, and matching is the sync layer's job.
 *
 * The API key goes in a credential header and nowhere else: no query string, no
 * error message, no result object. The family decides which header: Jellyfin's
 * current builds refuse `X-Emby-Token` on `/System/Info` and accept
 * `Authorization: MediaBrowser Token="…"`, while Emby documents
 * `X-Emby-Token` as an alternative to `api_key`. A failure therefore names the
 * operation, not the URL, because a search term or a key in a message is a leak
 * once the message reaches a log or an event payload.
 */

import { MEDIA_BROWSER_ITEMS_PAGE_CEILING } from "./media-browser/defaults.js";

export { MediaBrowserClient } from "./media-browser/client.js";
export type { MediaBrowserClientOptions } from "./media-browser/options.js";
export { MEDIA_BROWSER_TIMEOUT_MS } from "./media-browser/defaults.js";

/**
 * Jellyfin's own Items API owns `limit`/`start`: this is that contract's page
 * ceiling, not this repository's list bound (`CONFIG.list`). The default limit a
 * caller asks with lives in the route, which reads the setting; an adapter
 * clamps to this ceiling.
 */
// Kept declared on the entry file because `scripts/check-drift.sh` keys the
// Items-API contract exception to this path; the value has one home in
// `defaults.ts`, which the client reads for its own default.
export const MEDIA_BROWSER_MAX_LIMIT = MEDIA_BROWSER_ITEMS_PAGE_CEILING;
