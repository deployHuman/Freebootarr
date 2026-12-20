/** Resolution of the host's options, defaults and launch function. */

import { spawn } from "node:child_process";
import path from "node:path";

import { CONFIG } from "../../config/index.js";
import { RECORD_BY_DEFAULT } from "./status-board.js";
import type {
  HostTimers,
  PluginChildProcess,
  PluginHostAudit,
  PluginHostLogEntry,
  PluginHostOptions,
  PluginHostStateSource,
  PluginLaunch,
} from "./types.js";

/**
 * Every number the host uses, read from its one home in `config/`.
 *
 * They are `plugins.*` settings, so an operator can tune a handshake timeout
 * without a rebuild; the composed process passes the effective values in and
 * these defaults are what an isolated host (a test, a tool) gets.
 */
const HOST_DEFAULTS = {
  readyTimeoutMs: CONFIG.plugins.readyTimeoutMs.default,
  requestTimeoutMs: CONFIG.plugins.requestTimeoutMs.default,
  maxInFlight: CONFIG.plugins.maxInFlight.default,
  restartWindowMs: CONFIG.plugins.restartWindowMs.default,
  restartDelayMs: CONFIG.plugins.restartDelayMs.default,
  stopGraceMs: CONFIG.plugins.stopGraceMs.default,
} as const;

const SYSTEM_TIMERS: HostTimers = {
  setTimeout(handler, ms) {
    const handle = setTimeout(handler, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
  now() {
    return Date.now();
  },
};

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive number`);
  }
  return value;
}

function nonNegative(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must not be negative`);
  }
  return value;
}

function launch(launch: PluginLaunch): PluginChildProcess {
  return spawn(launch.command, [...launch.args], {
    cwd: launch.cwd,
    env: { ...launch.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
}

export interface ResolvedPluginHostOptions {
  readonly state: PluginHostStateSource;
  readonly pluginsDir: string;
  readonly spawnChild: (launch: PluginLaunch) => PluginChildProcess;
  readonly command: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timers: HostTimers;
  readonly logSink: (entry: PluginHostLogEntry) => void;
  readonly auditSink: (entry: PluginHostAudit) => void;
  readonly actor: string;
  readonly readyTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly maxInFlight: number;
  readonly restartWindowMs: number;
  readonly restartDelayMs: number;
  readonly stopGraceMs: number;
}

export function resolvePluginHostOptions(options: PluginHostOptions): ResolvedPluginHostOptions {
  if (options === null || typeof options !== "object") {
    throw new TypeError("PluginHost requires a state source");
  }
  const state = options.state;
  const pluginsDir = path.resolve(state.directory);
  const spawnChild = options.spawn ?? launch;
  const command = options.command ?? process.execPath;
  const env = Object.freeze({ ...options.env });
  const timers = options.timers ?? SYSTEM_TIMERS;
  const logSink = options.log ?? (() => {});
  const auditSink = options.audit ?? RECORD_BY_DEFAULT;
  const actor = options.actor ?? "plugin-host";
  const readyTimeoutMs = positive(options.readyTimeoutMs, HOST_DEFAULTS.readyTimeoutMs, "readyTimeoutMs");
  const requestTimeoutMs = positive(
    options.requestTimeoutMs,
    HOST_DEFAULTS.requestTimeoutMs,
    "requestTimeoutMs",
  );
  const maxInFlight = positive(options.maxInFlight, HOST_DEFAULTS.maxInFlight, "maxInFlight");
  if (!Number.isInteger(maxInFlight)) throw new TypeError("maxInFlight must be an integer");
  const restartWindowMs = positive(
    options.restartWindowMs,
    HOST_DEFAULTS.restartWindowMs,
    "restartWindowMs",
  );
  const restartDelayMs = nonNegative(
    options.restartDelayMs,
    HOST_DEFAULTS.restartDelayMs,
    "restartDelayMs",
  );
  const stopGraceMs = positive(options.stopGraceMs, HOST_DEFAULTS.stopGraceMs, "stopGraceMs");

  return {
    state,
    pluginsDir,
    spawnChild,
    command,
    env,
    timers,
    logSink,
    auditSink,
    actor,
    readyTimeoutMs,
    requestTimeoutMs,
    maxInFlight,
    restartWindowMs,
    restartDelayMs,
    stopGraceMs,
  };
}
