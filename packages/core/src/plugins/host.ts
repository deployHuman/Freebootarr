/**
 * The plugin host: the process boundary a plugin runs behind.
 *
 * Everything before this module was a gate over data — a strict manifest, a
 * bundle check, a static analysis, a scoped context object. None of it launched
 * anything, so "a plugin runs in its own process" was a target, not a fact.
 * This supervisor is that target: it starts one child per plugin, speaks the
 * wire in `wire.ts` to it, correlates requests and events, and turns every
 * exit into a recorded reason.
 *
 * Three decisions are deliberate:
 *
 * - **A refusal is a status, not a throw into the void.** `start()` throws for
 *   the caller, but it also writes `refused` with a code and a reason onto the
 *   plugin, and sends the same to the audit sink. There is no silent disable.
 * - **A crash loop is permanent.** The first unexpected exit records a reason
 *   and schedules one restart; a second exit inside the window deactivates the
 *   plugin through the state store, so a process restart does not resurrect it.
 * - **The environment is a grant.** The child gets the caller's resolved grant
 *   map, never `process.env`. A secret value enters through that map, never
 *   through a message, so the wire only ever carries grant *names*.
 *
 * What this cannot do is deliberate: the host is the boundary between
 * processes, not a sandbox. It does not control egress,
 * memory or CPU, and a plugin that ignores its grants inside its own process is
 * only caught by the activation analysis and by review.
 *
 * Two gates have their own files: `preflight.ts` turns a state record into a
 * verified folder and entry point, and `registrations.ts` validates what a
 * child announces before the host routes anything to it. What remains here is
 * the supervisor, which owns the live map, the timers and the status record.
 */

import { spawn } from "node:child_process";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { appendEvent } from "../events.js";
import type { MediaType } from "../domain.js";
import type { RaterResult, ReasonInput } from "../engine/types.js";
import { PLUGIN_LOG_LEVELS, type PluginLogLevel } from "./context.js";
import { CORE_API, type PluginManifest, type PolicyKind } from "./manifest.js";
import { preflightPlugin } from "./preflight.js";
import { acceptRegistrations } from "./registrations.js";
import type { PluginStateEntry } from "./state.js";
import {
  PluginWireReader,
  encodeMessage,
  parseRateResult,
  parseScoreResult,
  parseValidateResult,
  type PolicyDescriptor,
  type PolicyOperation,
  type PluginMessage,
} from "./wire.js";
import { messageOf } from "../errors.js";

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

export type PluginHostState = "stopped" | "starting" | "ready" | "crashed" | "refused" | "disabled";

export type PluginFailureCode =
  | "not-installed"
  | "not-active"
  | "modified"
  | "manifest-invalid"
  | "core-api-mismatch"
  | "identity-mismatch"
  | "unsupported-kind"
  | "entry-missing"
  | "spawn-failed"
  | "ready-timeout"
  | "protocol"
  | "plugin-error"
  | "exit"
  | "crash-loop"
  | "request-timeout"
  | "stopped";

export type PluginRequestFailure =
  | "not-ready"
  | "busy"
  | "no-registration"
  | "invalid-target"
  | "timeout"
  | "exited"
  | "stopped"
  | "refused"
  | "invalid-result"
  | "unsendable";

export type PluginHostAuditType =
  | "plugin.start_refused"
  | "plugin.ready"
  | "plugin.crashed"
  | "plugin.disabled"
  | "plugin.stopped";

export interface PluginHostStatus {
  readonly id: string;
  readonly state: PluginHostState;
  readonly code: PluginFailureCode | null;
  readonly reason: string | null;
  readonly restarts: number;
  /** Epoch milliseconds from the injected clock. */
  readonly since: number | null;
  readonly registrations: readonly PolicyDescriptor[];
}

export interface PluginRequestTarget {
  readonly pluginId: string;
  readonly mediaType: MediaType;
  /** Required for `score`; the component the target scorer owns. */
  readonly component?: string;
}

/** What the host needs from the lifecycle store; `PluginStateStore` satisfies it. */
export interface PluginHostStateSource {
  readonly directory: string;
  get(id: string): PluginStateEntry | null;
  deactivate(id: string, actor: string): PluginStateEntry;
}

export interface PluginLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The slice of `ChildProcess` the host uses. Narrow on purpose: a test supplies
 * an in-memory pair and never spawns Node.
 */
export interface PluginChildProcess {
  readonly stdin: { write(chunk: string): unknown; end(): unknown } | null;
  readonly stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  readonly stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  readonly pid?: number | undefined;
}

export interface HostTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export interface PluginHostLogEntry {
  readonly level: PluginLogLevel;
  readonly pluginId: string;
  readonly message: string;
}

export interface PluginHostAudit {
  readonly type: PluginHostAuditType;
  readonly pluginId: string;
  readonly actor: string;
  readonly at: string;
  readonly code: PluginFailureCode | null;
  readonly reason: string | null;
}

export interface PluginHostOptions {
  readonly state: PluginHostStateSource;
  /** Defaults to `process.execPath`, so `node <entry>` is the running Node. */
  readonly command?: string;
  /** The granted environment. Nothing from `process.env` is inherited. */
  readonly env?: Readonly<Record<string, string>>;
  readonly spawn?: (launch: PluginLaunch) => PluginChildProcess;
  readonly timers?: HostTimers;
  readonly readyTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly maxInFlight?: number;
  readonly restartWindowMs?: number;
  readonly restartDelayMs?: number;
  readonly stopGraceMs?: number;
  /** The actor named in the event stream and on a crash-loop deactivation. */
  readonly actor?: string;
  readonly log?: (entry: PluginHostLogEntry) => void;
  readonly audit?: (entry: PluginHostAudit) => void;
}

export class PluginHostError extends Error {
  readonly pluginId: string;
  readonly code: PluginFailureCode;

  constructor(pluginId: string, code: PluginFailureCode, reason: string) {
    super(`${pluginId}: ${reason}`);
    this.name = "PluginHostError";
    this.pluginId = pluginId;
    this.code = code;
  }
}

export class PluginRequestError extends Error {
  readonly pluginId: string;
  readonly code: PluginRequestFailure;

  constructor(pluginId: string, code: PluginRequestFailure, message: string) {
    super(`${pluginId}: ${message}`);
    this.name = "PluginRequestError";
    this.pluginId = pluginId;
    this.code = code;
  }
}

interface PendingCall {
  readonly operation: PolicyOperation;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  /**
   * Assigned *after* the entry is in the map. `timers` is injectable, so a fake
   * can fire synchronously; setting the entry first means such a timer finds and
   * removes its own bookkeeping instead of leaving a permanently hung request.
   */
  timer: unknown;
}

interface LivePlugin {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly child: PluginChildProcess;
  readonly reader: PluginWireReader;
  readonly subscriptions: ReadonlySet<string>;
  readonly pending: Map<string, PendingCall>;
  readonly exitWaiters: Set<() => void>;
  ready: boolean;
  registered: boolean;
  registrations: readonly PolicyDescriptor[];
  stopped: boolean;
  exited: boolean;
  failure: { code: PluginFailureCode; reason: string } | null;
  settle: { resolve: (status: PluginHostStatus) => void; reject: (error: Error) => void } | null;
  readyTimer: unknown;
}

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

const RECORD_BY_DEFAULT = (entry: PluginHostAudit): void => {
  appendEvent({
    type: entry.type,
    actor: entry.actor,
    at: entry.at,
    payload: {
      id: entry.pluginId,
      code: entry.code,
      reason: entry.reason,
    },
  });
};

export class PluginHost {
  private readonly state: PluginHostStateSource;
  private readonly pluginsDir: string;
  private readonly spawnChild: (launch: PluginLaunch) => PluginChildProcess;
  private readonly command: string;
  private readonly env: Readonly<Record<string, string>>;
  private readonly timers: HostTimers;
  private readonly logSink: (entry: PluginHostLogEntry) => void;
  private readonly auditSink: (entry: PluginHostAudit) => void;
  private readonly actor: string;
  private readonly readyTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxInFlight: number;
  private readonly restartWindowMs: number;
  private readonly restartDelayMs: number;
  private readonly stopGraceMs: number;

  private readonly live = new Map<string, LivePlugin>();
  private readonly statuses = new Map<string, PluginHostStatus>();
  private readonly lastCrash = new Map<string, number>();
  private readonly restartTimers = new Map<string, unknown>();
  private readonly starting = new Map<string, Promise<PluginHostStatus>>();
  private sequence = 0;

  constructor(options: PluginHostOptions) {
    if (options === null || typeof options !== "object") {
      throw new TypeError("PluginHost requires a state source");
    }
    this.state = options.state;
    this.pluginsDir = path.resolve(options.state.directory);
    this.spawnChild = options.spawn ?? launch;
    this.command = options.command ?? process.execPath;
    this.env = Object.freeze({ ...options.env });
    this.timers = options.timers ?? SYSTEM_TIMERS;
    this.logSink = options.log ?? (() => {});
    this.auditSink = options.audit ?? RECORD_BY_DEFAULT;
    this.actor = options.actor ?? "plugin-host";
    this.readyTimeoutMs = positive(options.readyTimeoutMs, HOST_DEFAULTS.readyTimeoutMs, "readyTimeoutMs");
    this.requestTimeoutMs = positive(options.requestTimeoutMs, HOST_DEFAULTS.requestTimeoutMs, "requestTimeoutMs");
    this.maxInFlight = positive(options.maxInFlight, HOST_DEFAULTS.maxInFlight, "maxInFlight");
    if (!Number.isInteger(this.maxInFlight)) throw new TypeError("maxInFlight must be an integer");
    this.restartWindowMs = positive(options.restartWindowMs, HOST_DEFAULTS.restartWindowMs, "restartWindowMs");
    this.restartDelayMs = nonNegative(
      options.restartDelayMs,
      HOST_DEFAULTS.restartDelayMs,
      "restartDelayMs",
    );
    this.stopGraceMs = positive(options.stopGraceMs, HOST_DEFAULTS.stopGraceMs, "stopGraceMs");
  }

  status(id: string): PluginHostStatus {
    return this.statuses.get(id) ?? {
      id,
      state: "stopped",
      code: null,
      reason: null,
      restarts: 0,
      since: null,
      registrations: [],
    };
  }

  list(): PluginHostStatus[] {
    return [...this.statuses.values()].sort((left, right) => left.id.localeCompare(right.id));
  }

  /**
   * Starts a plugin and resolves once its registration is applied. Refuses an
   * unknown, inactive or edited plugin, an adapter kind, and a plugin that does
   * not complete the handshake within `readyTimeoutMs`.
   */
  start(id: string): Promise<PluginHostStatus> {
    const inFlight = this.starting.get(id);
    if (inFlight !== undefined) return inFlight;

    const promise = this.startPlugin(id).finally(() => {
      if (this.starting.get(id) === promise) this.starting.delete(id);
    });
    this.starting.set(id, promise);
    return promise;
  }

  /**
   * Sends an event to one plugin. Returns false when the plugin is not running
   * or did not subscribe to the type: the manifest's subscription list is the
   * filter, so a plugin never receives a stream it did not declare.
   */
  sendEvent(pluginId: string, type: string, payload: Record<string, unknown> = {}): boolean {
    const plugin = this.live.get(pluginId);
    if (plugin === undefined || !plugin.registered) return false;
    if (!plugin.subscriptions.has(type)) return false;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      this.log("warn", pluginId, `refused event ${type}: payload must be a plain object`);
      return false;
    }
    return this.send(plugin, {
      id: this.nextId(),
      type: "event",
      event: type,
      payload,
    });
  }

  rate(target: PluginRequestTarget, candidate: unknown): Promise<RaterResult> {
    return this.call(target, "rate", candidate).then((value) =>
      parseRateResult(value, "response.result"),
    );
  }

  score(target: PluginRequestTarget, candidate: unknown): Promise<number> {
    return this.call(target, "score", candidate).then((value) =>
      parseScoreResult(value, "response.result"),
    );
  }

  validate(target: PluginRequestTarget, candidate: unknown): Promise<readonly ReasonInput[]> {
    return this.call(target, "validate", candidate).then((value) =>
      parseValidateResult(value, "response.result"),
    );
  }

  /** Closes stdin, waits for the child to leave, then kills it. Idempotent. */
  async stop(id: string): Promise<PluginHostStatus> {
    const plugin = this.live.get(id);
    this.clearRestart(id);

    if (plugin === undefined) {
      if (this.status(id).state === "crashed") {
        this.setStatus(id, { state: "stopped", code: null, reason: null });
      }
      return this.status(id);
    }

    plugin.stopped = true;
    this.clearReadyTimer(plugin);
    this.rejectPending(plugin, "stopped", "the plugin was stopped");
    const settle = plugin.settle;
    plugin.settle = null;
    settle?.reject(new PluginHostError(id, "stopped", "was stopped during the handshake"));

    try {
      try {
        plugin.child.stdin?.end();
      } catch {
        // stdin is already closed; the exit path still applies.
      }
      await this.waitForExit(plugin, this.stopGraceMs);
    } finally {
      this.kill(plugin, "SIGKILL");
      if (this.live.get(id) === plugin) this.live.delete(id);
      this.rejectPending(plugin, "stopped", "the plugin was stopped");
      this.setStatus(id, { state: "stopped", code: null, reason: null });
      this.audit("plugin.stopped", id, null, null);
    }

    return this.status(id);
  }

  async stopAll(): Promise<void> {
    const ids = new Set([...this.live.keys(), ...this.restartTimers.keys()]);
    await Promise.all([...ids].map((id) => this.stop(id)));
  }

  private async startPlugin(id: string): Promise<PluginHostStatus> {
    if (this.live.has(id)) return this.status(id);

    const prepared = preflightPlugin(id, this.state, this.pluginsDir);
    if (!prepared.ok) this.refuse(id, prepared.code, prepared.reason);
    const { folder, manifest, entryPath } = prepared;

    let child: PluginChildProcess;
    try {
      child = this.spawnChild({
        command: this.command,
        args: [entryPath],
        cwd: folder,
        env: this.env,
      });
    } catch (error) {
      this.refuse(id, "spawn-failed", `could not start the plugin process: ${messageOf(error)}`);
    }

    const plugin: LivePlugin = {
      id,
      manifest,
      child,
      reader: new PluginWireReader(),
      subscriptions: new Set(manifest.capabilities.events),
      pending: new Map(),
      exitWaiters: new Set(),
      ready: false,
      registered: false,
      registrations: [],
      stopped: false,
      exited: false,
      failure: null,
      settle: null,
      readyTimer: null,
    };

    this.live.set(id, plugin);
    this.setStatus(id, { state: "starting", code: null, reason: null, registrations: [] });

    child.stdout?.on("data", (chunk) => this.onData(plugin, chunk));
    child.stderr?.on("data", (chunk) => this.onStderr(plugin, chunk));
    child.on("exit", (code, signal) => this.onExit(plugin, code, signal));
    child.on("error", (error) => this.onChildError(plugin, error));

    plugin.readyTimer = this.timers.setTimeout(() => {
      if (plugin.registered || plugin.stopped || plugin.exited) return;
      this.failStart(
        plugin,
        "ready-timeout",
        `did not answer hello within ${this.readyTimeoutMs} ms`,
      );
    }, this.readyTimeoutMs);

    const settled = new Promise<PluginHostStatus>((resolve, reject) => {
      plugin.settle = { resolve, reject };
    });

    const greeted = this.send(plugin, {
      id: this.nextId(),
      type: "hello",
      manifestId: manifest.id,
      coreApi: CORE_API,
      grants: manifest.capabilities,
    });
    if (!greeted) {
      this.failStart(plugin, "spawn-failed", "the plugin process has no stdin to receive hello");
    }

    return settled;
  }

  private onData(plugin: LivePlugin, chunk: Buffer | string): void {
    let messages: PluginMessage[];
    try {
      messages = plugin.reader.push(chunk);
    } catch (error) {
      this.breakdown(plugin, "protocol", messageOf(error));
      return;
    }

    for (const message of messages) {
      if (plugin.exited || plugin.stopped || plugin.failure !== null) return;
      this.handle(plugin, message);
    }
  }

  private handle(plugin: LivePlugin, message: PluginMessage): void {
    if (message.type === "hello" || message.type === "request" || message.type === "event") {
      this.breakdown(
        plugin,
        "protocol",
        `sent a ${message.type} message, which only the host may send`,
      );
      return;
    }

    switch (message.type) {
      case "ready": {
        if (plugin.ready) {
          this.breakdown(plugin, "protocol", "sent ready twice");
          return;
        }
        plugin.ready = true;
        return;
      }
      case "register": {
        if (!plugin.ready) {
          this.breakdown(plugin, "protocol", "registered before it was ready");
          return;
        }
        if (plugin.registered) {
          this.breakdown(plugin, "protocol", "registered twice");
          return;
        }

        let registrations: readonly PolicyDescriptor[];
        try {
          registrations = acceptRegistrations(plugin.manifest, message.contributions);
        } catch (error) {
          this.breakdown(plugin, "protocol", messageOf(error));
          return;
        }

        plugin.registrations = registrations;
        plugin.registered = true;
        this.clearReadyTimer(plugin);
        this.setStatus(plugin.id, {
          state: "ready",
          code: null,
          reason: null,
          registrations,
        });
        this.audit("plugin.ready", plugin.id, null, null);

        const settle = plugin.settle;
        plugin.settle = null;
        settle?.resolve(this.status(plugin.id));
        return;
      }
      case "response": {
        this.settleResponse(plugin, message);
        return;
      }
      case "log": {
        this.log(message.level, plugin.id, message.message);
        return;
      }
      case "error": {
        this.breakdown(
          plugin,
          "plugin-error",
          `reported ${message.code === undefined ? "an error" : message.code}: ${message.message}`,
        );
        return;
      }
    }
  }

  private settleResponse(
    plugin: LivePlugin,
    message: Extract<PluginMessage, { type: "response" }>,
  ): void {
    const pending = plugin.pending.get(message.replyTo);
    if (pending === undefined) {
      // A late answer to a request that already timed out is harmless; it is
      // not a reason to kill a plugin that is otherwise working.
      this.log("warn", plugin.id, `answered an unknown or expired request ${message.replyTo}`);
      return;
    }

    plugin.pending.delete(message.replyTo);
    this.timers.clearTimeout(pending.timer);

    if (!message.ok) {
      pending.reject(
        new PluginRequestError(plugin.id, "refused", message.error.message),
      );
      return;
    }

    try {
      const result =
        pending.operation === "rate"
          ? parseRateResult(message.result, "response.result")
          : pending.operation === "score"
            ? parseScoreResult(message.result, "response.result")
            : parseValidateResult(message.result, "response.result");
      pending.resolve(result);
    } catch (error) {
      pending.reject(
        new PluginRequestError(plugin.id, "invalid-result", messageOf(error)),
      );
    }
  }

  private async call(
    target: PluginRequestTarget,
    operation: PolicyOperation,
    candidate: unknown,
  ): Promise<unknown> {
    const plugin = this.live.get(target.pluginId);
    if (plugin === undefined || !plugin.registered) {
      throw new PluginRequestError(
        target.pluginId,
        "not-ready",
        `cannot ${operation}: the plugin is not running and registered`,
      );
    }
    if (plugin.pending.size >= this.maxInFlight) {
      throw new PluginRequestError(
        target.pluginId,
        "busy",
        `cannot ${operation}: ${this.maxInFlight} requests are already in flight`,
      );
    }

    const kind: PolicyKind =
      operation === "rate" ? "rater" : operation === "score" ? "scorer" : "validator";
    if (operation === "score" && typeof target.component !== "string") {
      throw new PluginRequestError(
        target.pluginId,
        "invalid-target",
        "a score request must name the component the scorer owns",
      );
    }
    const registration = plugin.registrations.find(
      (descriptor) =>
        descriptor.kind === kind &&
        descriptor.mediaType === target.mediaType &&
        (descriptor.kind !== "scorer" || descriptor.component === target.component),
    );
    if (registration === undefined) {
      throw new PluginRequestError(
        target.pluginId,
        "no-registration",
        `no ${kind} is registered for ${target.mediaType}`,
      );
    }

    const id = this.nextId();
    const promise = new Promise<unknown>((resolve, reject) => {
      // The entry goes in before the timer is armed: an injected `HostTimers`
      // that fires synchronously would otherwise run the timeout callback before
      // `pending` knew about the call, return early, and leave a promise that
      // never settles. Arming last makes the ordering independent of the clock.
      const call: PendingCall = { operation, resolve, reject, timer: null };
      plugin.pending.set(id, call);
      call.timer = this.timers.setTimeout(() => {
        if (!plugin.pending.delete(id)) return;
        reject(
          new PluginRequestError(
            plugin.id,
            "timeout",
            `${operation} did not answer within ${this.requestTimeoutMs} ms`,
          ),
        );
      }, this.requestTimeoutMs);
    });

    const sent = this.send(plugin, {
      id,
      type: "request",
      operation,
      mediaType: target.mediaType,
      ...(operation === "score" ? { component: target.component as string } : {}),
      candidate,
    });

    if (!sent) {
      const pending = plugin.pending.get(id);
      if (pending !== undefined) {
        plugin.pending.delete(id);
        this.timers.clearTimeout(pending.timer);
        pending.reject(
          new PluginRequestError(
            plugin.id,
            "unsendable",
            `${operation} could not be written to the plugin`,
          ),
        );
      }
    }

    return promise;
  }

  private onExit(
    plugin: LivePlugin,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    plugin.exited = true;
    this.clearReadyTimer(plugin);
    this.resolveExitWaiters(plugin);
    this.rejectPending(
      plugin,
      plugin.stopped ? "stopped" : "exited",
      plugin.stopped ? "the plugin was stopped" : "the plugin exited",
    );

    const reason =
      code === null
        ? `was killed with ${signal ?? "an unknown signal"}`
        : `exited with code ${code}`;

    // A child that dies during the handshake still has to settle `start()`;
    // otherwise the caller would wait for a timeout that no longer applies.
    const settle = plugin.settle;
    plugin.settle = null;
    settle?.reject(new PluginHostError(plugin.id, "exit", reason));

    if (this.live.get(plugin.id) !== plugin) return;
    if (plugin.stopped) return;
    if (plugin.failure !== null) return;

    this.live.delete(plugin.id);

    const now = this.timers.now();
    const previous = this.lastCrash.get(plugin.id);

    if (previous !== undefined && now - previous <= this.restartWindowMs) {
      this.disable(
        plugin.id,
        "crash-loop",
        `${reason}; it had already failed within the ${this.restartWindowMs} ms window, so it stays disabled until it is activated again`,
      );
      return;
    }

    this.lastCrash.set(plugin.id, now);
    this.setStatus(plugin.id, { state: "crashed", code: "exit", reason });
    this.audit("plugin.crashed", plugin.id, "exit", reason);
    this.scheduleRestart(plugin.id);
  }

  private onChildError(plugin: LivePlugin, error: Error): void {
    if (plugin.stopped || plugin.exited) return;
    this.breakdown(plugin, "spawn-failed", `the plugin process failed: ${error.message}`);
  }

  private onStderr(plugin: LivePlugin, chunk: Buffer | string): void {
    const text = chunk.toString().trim();
    if (text.length > 0) this.log("warn", plugin.id, text.slice(0, 2000));
  }

  private scheduleRestart(id: string): void {
    this.clearRestart(id);
    // Reserved before arming: the callback deletes this key, and a timer that
    // fired synchronously would delete nothing and then be overwritten by a dead
    // handle, so `restartTimers` would claim a pending restart that is not one.
    this.restartTimers.set(id, null);
    const handle = this.timers.setTimeout(() => {
      this.restartTimers.delete(id);
      const current = this.status(id);
      if (current.state === "stopped" || current.state === "disabled") return;

      this.setStatus(id, { state: "starting", code: null, reason: null });
      this.statuses.set(id, {
        ...this.status(id),
        restarts: current.restarts + 1,
      });
      void this.start(id).catch((error: unknown) => {
        this.log("error", id, `restart failed: ${messageOf(error)}`);
      });
    }, this.restartDelayMs);
    // Only while the reservation survived: a synchronous fire removed it.
    if (this.restartTimers.has(id)) this.restartTimers.set(id, handle);
  }

  private clearRestart(id: string): void {
    const handle = this.restartTimers.get(id);
    if (handle === undefined) return;
    this.timers.clearTimeout(handle);
    this.restartTimers.delete(id);
  }

  private failStart(plugin: LivePlugin, code: PluginFailureCode, reason: string): void {
    if (plugin.failure !== null) return;
    plugin.failure = { code, reason };

    this.clearReadyTimer(plugin);
    this.rejectPending(plugin, "exited", `the plugin did not start: ${reason}`);
    this.setStatus(plugin.id, { state: "refused", code, reason });
    this.live.delete(plugin.id);

    const settle = plugin.settle;
    plugin.settle = null;
    settle?.reject(new PluginHostError(plugin.id, code, reason));

    this.kill(plugin, "SIGKILL");
    this.audit("plugin.start_refused", plugin.id, code, reason);
  }

  private breakdown(plugin: LivePlugin, code: PluginFailureCode, reason: string): void {
    if (plugin.failure !== null) return;
    if (!plugin.registered) {
      this.failStart(plugin, code, reason);
      return;
    }

    plugin.failure = { code, reason };
    this.clearReadyTimer(plugin);
    this.rejectPending(plugin, "stopped", reason);
    this.live.delete(plugin.id);
    this.kill(plugin, "SIGKILL");
    this.disable(plugin.id, code, reason);
  }

  private disable(id: string, code: PluginFailureCode, reason: string): void {
    this.clearRestart(id);
    this.setStatus(id, { state: "disabled", code, reason });

    try {
      this.state.deactivate(id, this.actor);
    } catch (error) {
      this.log("error", id, `could not deactivate the plugin: ${messageOf(error)}`);
    }

    this.audit("plugin.disabled", id, code, reason);
  }

  private refuse(id: string, code: PluginFailureCode, reason: string): never {
    this.setStatus(id, { state: "refused", code, reason });
    this.audit("plugin.start_refused", id, code, reason);
    throw new PluginHostError(id, code, reason);
  }

  private send(plugin: LivePlugin, message: PluginMessage): boolean {
    const stdin = plugin.child.stdin;
    if (stdin === null) return false;

    let line: string;
    try {
      line = encodeMessage(message);
    } catch (error) {
      this.log("error", plugin.id, messageOf(error));
      return false;
    }

    try {
      stdin.write(line);
      return true;
    } catch (error) {
      this.log("error", plugin.id, `could not write to the plugin: ${messageOf(error)}`);
      return false;
    }
  }

  private kill(plugin: LivePlugin, signal: NodeJS.Signals): void {
    try {
      plugin.child.kill(signal);
    } catch {
      // A process that is already gone cannot be killed again.
    }
  }

  private waitForExit(plugin: LivePlugin, ms: number): Promise<void> {
    if (plugin.exited) return Promise.resolve();

    return new Promise((resolve) => {
      let timer: unknown = null;
      let done = false;

      const finish = (): void => {
        if (done) return;
        done = true;
        // `null` when a synchronously-firing timer called this before the handle
        // was assigned; there is nothing to clear in that case.
        if (timer !== null) this.timers.clearTimeout(timer);
        plugin.exitWaiters.delete(finish);
        resolve();
      };

      // Registered before the timer for the same reason as `call`: a waiter that
      // is added after a synchronous `finish` is a leak nobody ever resolves.
      plugin.exitWaiters.add(finish);
      timer = this.timers.setTimeout(finish, ms);
    });
  }

  private resolveExitWaiters(plugin: LivePlugin): void {
    for (const waiter of [...plugin.exitWaiters]) waiter();
  }

  private rejectPending(
    plugin: LivePlugin,
    code: PluginRequestFailure,
    message: string,
  ): void {
    for (const [id, pending] of [...plugin.pending]) {
      plugin.pending.delete(id);
      this.timers.clearTimeout(pending.timer);
      pending.reject(new PluginRequestError(plugin.id, code, message));
    }
  }

  private clearReadyTimer(plugin: LivePlugin): void {
    if (plugin.readyTimer === null) return;
    this.timers.clearTimeout(plugin.readyTimer);
    plugin.readyTimer = null;
  }

  private setStatus(
    id: string,
    patch: Pick<PluginHostStatus, "state" | "code" | "reason"> & {
      registrations?: readonly PolicyDescriptor[];
    },
  ): void {
    const previous = this.status(id);
    this.statuses.set(id, {
      id,
      state: patch.state,
      code: patch.code,
      reason: patch.reason,
      restarts: previous.restarts,
      since: this.timers.now(),
      registrations: patch.registrations ?? previous.registrations,
    });
  }

  private nextId(): string {
    this.sequence += 1;
    return `m${this.sequence}`;
  }

  private log(level: PluginLogLevel, pluginId: string, message: string): void {
    if (!(PLUGIN_LOG_LEVELS as readonly string[]).includes(level)) return;
    try {
      this.logSink({ level, pluginId, message });
    } catch {
      // A log sink is a diagnostic; it must never take the supervisor down.
    }
  }

  private audit(
    type: PluginHostAuditType,
    pluginId: string,
    code: PluginFailureCode | null,
    reason: string | null,
  ): void {
    try {
      this.auditSink({
        type,
        pluginId,
        actor: this.actor,
        at: new Date(this.timers.now()).toISOString(),
        code,
        reason,
      });
    } catch (error) {
      this.log("error", pluginId, `audit sink failed: ${messageOf(error)}`);
    }
  }
}
