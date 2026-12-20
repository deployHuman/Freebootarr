import { num, bool } from "./spec.js";

/**
 * Request authentication.
 *
 * Off by default: the container publishes on loopback, and a fresh install
 * that demanded a token before one could be minted would lock the operator
 * out of the only surface that can mint one.
 *
 * Both values carry a null key on purpose. The settings keys are
 * `auth.enabled` and `auth.last_used_coalesce_ms`, but the settings store has
 * not learned this group yet (`settings.ts` is another workstream's file and
 * a keyed spec here would make `configDefaults()` advertise an override the
 * store refuses — `tests/settings.test.ts` fails on exactly that drift).
 * Flip the keys to their settings names in the same change that adds the
 * group to `settings.ts`.
 */
export const auth = Object.freeze({
  enabled: bool(
    "auth.enabled",
    false,
    "Require an API token on every request. Off by default so a fresh install cannot lock the operator out.",
  ),
  lastUsedCoalesceMs: num(
    "auth.last_used_coalesce_ms",
    60_000,
    0,
    3_600_000,
    "How stale a token's last-used timestamp may be before it is written again; per-request writes are a write per read.",
    "milliseconds",
  ),
});

/**
 * The scrape endpoint.
 *
 * Off by default: a metrics surface nobody asked for is a surface nobody
 * chose to expose. When on, `/metrics` uses the same token the rest of the
 * API uses — `auth.enabled` decides whether the scraper must present one, and
 * a token minted for Prometheus is revocable like any other. There is no
 * second credential to store, leak or rotate.
 */
export const metrics = Object.freeze({
  enabled: bool(
    "metrics.enabled",
    false,
    "Serve GET /metrics in Prometheus text format. When authentication is on, the scraper must send a valid API token.",
  ),
});
