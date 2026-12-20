/**
 * Provider pacing lives beside the shared HTTP client now: the interval is one
 * policy for every provider, and it must default to the same config value.
 * This file stays so existing `metadata/throttle.js` imports keep working.
 */

export * from "../http/throttle.js";
