import { num } from "./spec.js";

/**
 * The plugin host's lifecycle bounds.
 *
 * A plugin is a child process the host has to be able to bound: a handshake
 * that never completes, a restart loop, a shutdown that refuses to exit. These
 * were six numbers inside `plugins/host.ts`, where nothing could tune them and
 * the module *was* the configuration.
 */
export const plugins = Object.freeze({
  readyTimeoutMs: num(
    "plugins.ready_timeout_ms",
    10_000,
    1_000,
    120_000,
    "How long a plugin may take to finish its handshake before the host refuses it.",
    "milliseconds",
  ),
  requestTimeoutMs: num(
    "plugins.request_timeout_ms",
    5_000,
    500,
    120_000,
    "Ceiling on one request the host makes of a plugin.",
    "milliseconds",
  ),
  maxInFlight: num(
    "plugins.max_in_flight",
    8,
    1,
    64,
    "Requests the host keeps open to one plugin at a time.",
    "count",
  ),
  restartWindowMs: num(
    "plugins.restart_window_ms",
    60_000,
    1_000,
    3_600_000,
    "Window a plugin's crash loop is counted over.",
    "milliseconds",
  ),
  restartDelayMs: num(
    "plugins.restart_delay_ms",
    250,
    0,
    60_000,
    "Delay before a stopped plugin is restarted.",
    "milliseconds",
  ),
  stopGraceMs: num(
    "plugins.stop_grace_ms",
    2_000,
    500,
    60_000,
    "How long a stopping plugin has to exit before it is killed.",
    "milliseconds",
  ),
});
