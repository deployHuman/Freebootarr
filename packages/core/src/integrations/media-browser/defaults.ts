/**
 * The MediaBrowser adapter's two flat defaults.
 *
 * Both come from `config/`: the timeout is the shared HTTP ceiling and the page
 * ceiling is the Jellyfin Items API's own contract bound, not this repository's
 * list bound.
 */

import { CONFIG } from "../../config/index.js";

/**
 * The shared HTTP ceiling, not a Jellyfin-specific one. A media server on a slow
 * link is the shared client's problem to solve, and a local 20 s copy was the
 * last of the two hand-typed timeout defaults in the tree. Exported because the
 * option below documents it by name.
 */
export const MEDIA_BROWSER_TIMEOUT_MS = CONFIG.http.timeoutMs.default;

/**
 * The value behind the entry barrel's `MEDIA_BROWSER_MAX_LIMIT`.
 *
 * The public ceiling is declared in `media-browser.ts` because
 * `scripts/check-drift.sh` keys the Jellyfin Items-API contract exception to
 * that file's path; the client reads the value from here.
 */
export const MEDIA_BROWSER_ITEMS_PAGE_CEILING = CONFIG.integrations.searchLimitMax.default;
