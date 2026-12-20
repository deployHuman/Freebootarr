/**
 * The sanctioned runtime surface for a plugin.
 *
 * A plugin author codes against this object and nothing else: a guarded fetch,
 * a guarded filesystem pair, named secrets, event emission and a log. The
 * database, `process.env`, the server's own tokens and the global `fetch` are
 * deliberately absent; if it is not on this object it is not part of the
 * contract.
 *
 * Everything here is enforce-only-at-runtime: the context checks grants, but a
 * plugin loaded in the same process could still reach globals. The context is
 * the contract the out-of-process host will implement; until that host exists,
 * the static analysis is a gate and this object is a review aid, not a sandbox.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "../config/index.js";
import { effectivePort, hostGranted } from "./analysis.js";
import type { PluginManifest } from "./manifest.js";
import { isWithinPluginRoot } from "./path.js";
import { isRecord } from "../json.js";

export const PLUGIN_LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type PluginLogLevel = (typeof PLUGIN_LOG_LEVELS)[number];

export class PluginCapabilityError extends Error {
  readonly capability: "network" | "fs" | "secrets" | "events";

  constructor(capability: PluginCapabilityError["capability"], message: string) {
    super(message);
    this.name = "PluginCapabilityError";
    this.capability = capability;
  }
}

export type SecretResolver =
  | ((name: string) => string | undefined)
  | { get(name: string): string | undefined };

export interface PluginContextEnv {
  /**
   * The host's HTTP client. Defaults to the platform fetch; a host should pass
   * its own shared client so timeouts and retries are decided in one place.
   */
  readonly fetch?: typeof globalThis.fetch;
  /** Resolves a secret named in the manifest. Never reads process.env. */
  readonly resolveSecret?: SecretResolver;
  /** Alias for `resolveSecret`; either name may carry the resolver. */
  readonly secrets?: SecretResolver;
  /** Where `~/` resolves. Defaults to the host process home directory. */
  readonly homeDir?: string;
  /**
   * Cap on one `fs.read`. Defaults to the transport's payload bound: a plugin
   * file read is a payload, and the config entry already names the largest
   * single blob this process will hold. Closest existing bound, so no second
   * number is invented.
   */
  readonly maxFileBytes?: number;
  readonly log?: (level: PluginLogLevel, message: string) => void;
  readonly emitEvent?: (type: string, payload: Record<string, unknown>) => void;
  /** Alias for `emitEvent`; the host's event sink may expose `emit`. */
  readonly events?: { emit(type: string, payload: Record<string, unknown>): void };
}

export interface PluginContext {
  readonly manifest: PluginManifest;
  readonly net: {
    fetch(url: string | URL, init?: RequestInit): Promise<Response>;
  };
  readonly fs: {
    read(file: string): string;
    write(file: string, data: string): void;
  };
  readonly secrets: {
    get(name: string): string;
  };
  readonly events: {
    emit(type: string, payload?: Record<string, unknown>): void;
  };
  log(level: PluginLogLevel, message: string): void;
}

function expandHome(target: string, homeDir: string): string {
  if (target === "~") return homeDir;
  if (target.startsWith("~/")) return path.join(homeDir, target.slice(2));
  return target;
}

/**
 * Resolve symlinks in the existing prefix of a path and keep the nonexistent
 * suffix. This lets a write to a not-yet-created file be compared against the
 * real grant root, and lets a read through a symlink be compared against where
 * it actually lands.
 */
function canonicalise(target: string): string {
  let current = path.resolve(target);
  const suffix: string[] = [];

  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...suffix.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...suffix.reverse());
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

function guardedPath(
  grants: readonly string[],
  target: string,
  homeDir: string,
  capability: "fs",
  verb: string,
): string {
  if (typeof target !== "string" || target.length === 0) {
    throw new PluginCapabilityError(capability, `${verb} requires a path`);
  }
  if (target.includes("\0")) {
    throw new PluginCapabilityError(capability, `${verb} path must not contain a null byte`);
  }

  const expanded = expandHome(target, homeDir);
  if (!path.isAbsolute(expanded)) {
    throw new PluginCapabilityError(capability, `${verb} path must be absolute: ${target}`);
  }

  const resolved = path.resolve(expanded);
  const canonicalTarget = canonicalise(resolved);
  const roots = grants.map((grant) => canonicalise(path.resolve(expandHome(grant, homeDir))));

  if (!roots.some((root) => isWithinPluginRoot(root, canonicalTarget))) {
    throw new PluginCapabilityError(
      capability,
      `${verb} refused: ${target} is outside the granted paths (${grants.join(", ") || "none"})`,
    );
  }

  return canonicalTarget;
}

/**
 * Build the context for one plugin. `env` carries the host's injected pieces;
 * nothing is read from the ambient environment here except `os.homedir()` for
 * `~/` when the host did not supply one.
 */
export function createPluginContext(
  manifest: PluginManifest,
  env: PluginContextEnv = {},
): PluginContext {
  const homeDir = env.homeDir ?? os.homedir();

  // Snapshot the grants once. The guards below must never read the manifest at
  // call time: a plugin holds a reference to it, and reading a live object at
  // enforcement time is how a plugin grants itself a host or a path.
  const granted = {
    network: Object.freeze([...manifest.capabilities.network]),
    readPaths: Object.freeze([...manifest.capabilities.readPaths]),
    writePaths: Object.freeze([...manifest.capabilities.writePaths]),
    secrets: new Set(manifest.capabilities.secrets),
    events: new Set(manifest.capabilities.events),
  };

  const netFetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    let parsed: URL;
    try {
      parsed = url instanceof URL ? url : new URL(url);
    } catch {
      throw new PluginCapabilityError("network", "network access requires an absolute URL");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new PluginCapabilityError(
        "network",
        `network access supports http and https, not ${parsed.protocol}`,
      );
    }

    if (!hostGranted(granted.network, parsed.hostname, effectivePort(parsed))) {
      throw new PluginCapabilityError(
        "network",
        `network access to ${parsed.host} is not granted`,
      );
    }

    const impl = env.fetch ?? globalThis.fetch;
    // Redirects are never followed implicitly: a granted host must not bounce
    // the request to an ungranted one. The plugin may follow explicitly.
    return impl(parsed.href, { ...init, redirect: "manual" });
  };

  const readFile = (file: string): string => {
    const target = guardedPath(granted.readPaths, file, homeDir, "fs", "read");
    const cap = env.maxFileBytes ?? CONFIG.http.maxPayloadBytes.default;
    // Check before the read, not after: the point is that the process never
    // holds the file. A file exactly at the cap is inside it.
    const size = fs.statSync(target).size;
    if (size > cap) {
      throw new PluginCapabilityError(
        "fs",
        `read refused: ${file} is ${size} bytes; a plugin file read is capped at ${cap}`,
      );
    }
    return fs.readFileSync(target, "utf8");
  };

  const writeFile = (file: string, data: string): void => {
    if (typeof data !== "string") {
      throw new PluginCapabilityError("fs", "write data must be a string");
    }
    const target = guardedPath(granted.writePaths, file, homeDir, "fs", "write");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, "utf8");
  };

  const getSecret = (name: string): string => {
    if (!granted.secrets.has(name)) {
      throw new PluginCapabilityError(
        "secrets",
        `secret ${name} is not declared in the manifest`,
      );
    }
    const resolver = env.resolveSecret ?? env.secrets;
    const value =
      resolver === undefined
        ? undefined
        : typeof resolver === "function"
          ? resolver(name)
          : resolver.get(name);
    if (value === undefined) {
      throw new PluginCapabilityError(
        "secrets",
        `secret ${name} is declared but the host resolved no value`,
      );
    }
    return value;
  };

  const emitEvent = (type: string, payload: Record<string, unknown> = {}): void => {
    if (!granted.events.has(type)) {
      throw new PluginCapabilityError(
        "events",
        `event type ${type} is not subscribed in the manifest`,
      );
    }
    if (!isRecord(payload)) {
      throw new PluginCapabilityError("events", "event payload must be a plain object");
    }
    if (env.emitEvent !== undefined) env.emitEvent(type, payload);
    else env.events?.emit(type, payload);
  };

  const log = (level: PluginLogLevel, message: string): void => {
    if (!PLUGIN_LOG_LEVELS.includes(level)) {
      throw new TypeError(`log level must be one of ${PLUGIN_LOG_LEVELS.join(", ")}`);
    }
    if (typeof message !== "string") {
      throw new TypeError("log message must be a string");
    }
    env.log?.(level, message);
  };

  return Object.freeze({
    manifest,
    net: Object.freeze({ fetch: netFetch }),
    fs: Object.freeze({ read: readFile, write: writeFile }),
    secrets: Object.freeze({ get: getSecret }),
    events: Object.freeze({ emit: emitEvent }),
    log,
  });
}
