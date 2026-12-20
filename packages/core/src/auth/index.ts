/**
 * API tokens and request authentication.
 *
 * The record lives in `api_tokens` (baseline schema); this
 * barrel is what the package barrel adds as one line once the shared
 * `src/index.ts` is wired.
 * `DEFAULT_AUTH_ENABLED` re-exports the config switch so the composition does
 * not restate `false`.
 */

import { CONFIG } from "../config/index.js";

export * from "./types.js";
export * from "./token.js";
export * from "./store.js";

/** The `auth.enabled` default, for the process entry point to pass down. */
export const DEFAULT_AUTH_ENABLED: boolean = CONFIG.auth.enabled.default;
