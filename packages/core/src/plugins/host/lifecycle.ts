/** Supervisor lifecycle: live plugins, start/stop/restart, crash loop policy. */

import { messageOf } from "../../errors.js";
import { EVENT_TYPE } from "../../events/types.js";
import { preflightPlugin } from "../preflight.js";
import type { PolicyOperation } from "../wire.js";
import { PluginChannel } from "./channel.js";
import { PluginHostError } from "./errors.js";
import { notReadyError } from "./requests.js";
import type { HostStatusBoard } from "./status-board.js";
import { PLUGIN_HOST_STATE } from "./types.js";
import type {
  HostTimers,
  PluginChildProcess,
  PluginFailureCode,
  PluginHostStateSource,
  PluginHostStatus,
  PluginLaunch,
  PluginRequestTarget,
} from "./types.js";

interface LivePlugin {
  readonly id: string;
  readonly channel: PluginChannel;
  readonly exitWaiters: Set<() => void>;
  stopped: boolean;
  exited: boolean;
  failure: { code: PluginFailureCode; reason: string } | null;
  settle: { resolve: (status: PluginHostStatus) => void; reject: (error: Error) => void } | null;
  readyTimer: unknown;
}

export interface PluginLifecycleOptions {
  readonly state: PluginHostStateSource;
  readonly pluginsDir: string;
  readonly spawnChild: (launch: PluginLaunch) => PluginChildProcess;
  readonly command: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timers: HostTimers;
  readonly actor: string;
  readonly readyTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly maxInFlight: number;
  readonly restartWindowMs: number;
  readonly restartDelayMs: number;
  readonly stopGraceMs: number;
  readonly board: HostStatusBoard;
}

export class PluginLifecycle {
  private readonly state: PluginHostStateSource;
  private readonly pluginsDir: string;
  private readonly spawnChild: (launch: PluginLaunch) => PluginChildProcess;
  private readonly command: string;
  private readonly env: Readonly<Record<string, string>>;
  private readonly timers: HostTimers;
  private readonly board: HostStatusBoard;
  private readonly actor: string;
  private readonly readyTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxInFlight: number;
  private readonly restartWindowMs: number;
  private readonly restartDelayMs: number;
  private readonly stopGraceMs: number;

  private readonly live = new Map<string, LivePlugin>();
  private readonly lastCrash = new Map<string, number>();
  private readonly restartTimers = new Map<string, unknown>();
  private readonly starting = new Map<string, Promise<PluginHostStatus>>();

  constructor(options: PluginLifecycleOptions) {
    this.state = options.state;
    this.pluginsDir = options.pluginsDir;
    this.spawnChild = options.spawnChild;
    this.command = options.command;
    this.env = options.env;
    this.timers = options.timers;
    this.board = options.board;
    this.actor = options.actor;
    this.readyTimeoutMs = options.readyTimeoutMs;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.maxInFlight = options.maxInFlight;
    this.restartWindowMs = options.restartWindowMs;
    this.restartDelayMs = options.restartDelayMs;
    this.stopGraceMs = options.stopGraceMs;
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
  sendEvent(pluginId: string, type: string, payload: Record<string, unknown>): boolean {
    const plugin = this.live.get(pluginId);
    if (plugin === undefined) return false;
    return plugin.channel.sendEvent(type, payload);
  }

  call(
    target: PluginRequestTarget,
    operation: PolicyOperation,
    candidate: unknown,
  ): Promise<unknown> {
    const plugin = this.live.get(target.pluginId);
    if (plugin === undefined) {
      return Promise.reject(notReadyError(target.pluginId, operation));
    }
    return plugin.channel.call(target, operation, candidate);
  }

  /** Closes stdin, waits for the child to leave, then kills it. Idempotent. */
  async stop(id: string): Promise<PluginHostStatus> {
    const plugin = this.live.get(id);
    this.clearRestart(id);

    if (plugin === undefined) {
      if (this.board.status(id).state === PLUGIN_HOST_STATE.crashed) {
        this.board.setStatus(id, { state: PLUGIN_HOST_STATE.stopped, code: null, reason: null });
      }
      return this.board.status(id);
    }

    plugin.stopped = true;
    this.clearReadyTimer(plugin);
    plugin.channel.rejectPending("stopped", "the plugin was stopped");
    const settle = plugin.settle;
    plugin.settle = null;
    settle?.reject(new PluginHostError(id, "stopped", "was stopped during the handshake"));

    try {
      plugin.channel.closeInput();
      await this.waitForExit(plugin, this.stopGraceMs);
    } finally {
      plugin.channel.kill("SIGKILL");
      if (this.live.get(id) === plugin) this.live.delete(id);
      plugin.channel.rejectPending("stopped", "the plugin was stopped");
      this.board.setStatus(id, { state: PLUGIN_HOST_STATE.stopped, code: null, reason: null });
      this.board.audit(EVENT_TYPE.pluginStopped, id, null, null);
    }

    return this.board.status(id);
  }

  async stopAll(): Promise<void> {
    const ids = new Set([...this.live.keys(), ...this.restartTimers.keys()]);
    await Promise.all([...ids].map((id) => this.stop(id)));
  }

  private async startPlugin(id: string): Promise<PluginHostStatus> {
    if (this.live.has(id)) return this.board.status(id);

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

    const channel = new PluginChannel({
      id,
      manifest,
      child,
      timers: this.timers,
      requestTimeoutMs: this.requestTimeoutMs,
      maxInFlight: this.maxInFlight,
      nextId: () => this.board.nextId(),
      log: (level, pluginId, message) => this.board.log(level, pluginId, message),
    });

    const plugin: LivePlugin = {
      id,
      channel,
      exitWaiters: new Set(),
      stopped: false,
      exited: false,
      failure: null,
      settle: null,
      readyTimer: null,
    };

    this.live.set(id, plugin);
    this.board.setStatus(id, {
      state: PLUGIN_HOST_STATE.starting,
      code: null,
      reason: null,
      registrations: [],
    });

    channel.attach({
      isHalted: () => plugin.exited || plugin.stopped || plugin.failure !== null,
      onRegistered: (registrations) => {
        this.clearReadyTimer(plugin);
        this.board.setStatus(plugin.id, {
          state: PLUGIN_HOST_STATE.ready,
          code: null,
          reason: null,
          registrations,
        });
        this.board.audit(EVENT_TYPE.pluginReady, plugin.id, null, null);

        const settle = plugin.settle;
        plugin.settle = null;
        settle?.resolve(this.board.status(plugin.id));
      },
      onBreakdown: (code, reason) => this.breakdown(plugin, code, reason),
      onExit: (code, signal) => this.onExit(plugin, code, signal),
      onChildError: (error) => this.onChildError(plugin, error),
    });

    plugin.readyTimer = this.timers.setTimeout(() => {
      if (plugin.channel.isRegistered() || plugin.stopped || plugin.exited) return;
      this.failStart(
        plugin,
        "ready-timeout",
        `did not answer hello within ${this.readyTimeoutMs} ms`,
      );
    }, this.readyTimeoutMs);

    const settled = new Promise<PluginHostStatus>((resolve, reject) => {
      plugin.settle = { resolve, reject };
    });

    const greeted = channel.greet();
    if (!greeted) {
      this.failStart(plugin, "spawn-failed", "the plugin process has no stdin to receive hello");
    }

    return settled;
  }

  private onExit(
    plugin: LivePlugin,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    plugin.exited = true;
    this.clearReadyTimer(plugin);
    this.resolveExitWaiters(plugin);
    plugin.channel.rejectPending(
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
    this.board.setStatus(plugin.id, { state: PLUGIN_HOST_STATE.crashed, code: "exit", reason });
    this.board.audit(EVENT_TYPE.pluginCrashed, plugin.id, "exit", reason);
    this.scheduleRestart(plugin.id);
  }

  private onChildError(plugin: LivePlugin, error: Error): void {
    if (plugin.stopped || plugin.exited) return;
    this.breakdown(plugin, "spawn-failed", `the plugin process failed: ${error.message}`);
  }

  private scheduleRestart(id: string): void {
    this.clearRestart(id);
    // Reserved before arming: the callback deletes this key, and a timer that
    // fired synchronously would delete nothing and then be overwritten by a dead
    // handle, so `restartTimers` would claim a pending restart that is not one.
    this.restartTimers.set(id, null);
    const handle = this.timers.setTimeout(() => {
      this.restartTimers.delete(id);
      if (!this.board.beginRestart(id)) return;
      void this.start(id).catch((error: unknown) => {
        this.board.log("error", id, `restart failed: ${messageOf(error)}`);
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
    plugin.channel.rejectPending("exited", `the plugin did not start: ${reason}`);
    this.board.setStatus(plugin.id, { state: PLUGIN_HOST_STATE.refused, code, reason });
    this.live.delete(plugin.id);

    const settle = plugin.settle;
    plugin.settle = null;
    settle?.reject(new PluginHostError(plugin.id, code, reason));

    plugin.channel.kill("SIGKILL");
    this.board.audit(EVENT_TYPE.pluginStartRefused, plugin.id, code, reason);
  }

  private breakdown(plugin: LivePlugin, code: PluginFailureCode, reason: string): void {
    if (plugin.failure !== null) return;
    if (!plugin.channel.isRegistered()) {
      this.failStart(plugin, code, reason);
      return;
    }

    plugin.failure = { code, reason };
    this.clearReadyTimer(plugin);
    plugin.channel.rejectPending("stopped", reason);
    this.live.delete(plugin.id);
    plugin.channel.kill("SIGKILL");
    this.disable(plugin.id, code, reason);
  }

  private disable(id: string, code: PluginFailureCode, reason: string): void {
    this.clearRestart(id);
    this.board.setStatus(id, { state: PLUGIN_HOST_STATE.disabled, code, reason });

    try {
      this.state.deactivate(id, this.actor);
    } catch (error) {
      this.board.log("error", id, `could not deactivate the plugin: ${messageOf(error)}`);
    }

    this.board.audit(EVENT_TYPE.pluginDisabled, id, code, reason);
  }

  private refuse(id: string, code: PluginFailureCode, reason: string): never {
    this.board.setStatus(id, { state: PLUGIN_HOST_STATE.refused, code, reason });
    this.board.audit(EVENT_TYPE.pluginStartRefused, id, code, reason);
    throw new PluginHostError(id, code, reason);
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

  private clearReadyTimer(plugin: LivePlugin): void {
    if (plugin.readyTimer === null) return;
    this.timers.clearTimeout(plugin.readyTimer);
    plugin.readyTimer = null;
  }
}
