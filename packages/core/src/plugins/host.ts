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
 * child announces before the host routes anything to it. The supervisor's
 * collaborators live under `host/`: `options.ts` resolves the bounds and the
 * launch, `channel.ts` owns the child wire and pending calls, `status-board.ts`
 * projects status and audit, and `lifecycle.ts` owns the live map, the timers
 * and start/stop/restart. This module composes them behind the `PluginHost`
 * facade.
 */

import type { RaterResult, ReasonInput } from "../engine/types.js";
import { PluginLifecycle } from "./host/lifecycle.js";
import { resolvePluginHostOptions } from "./host/options.js";
import { HostStatusBoard } from "./host/status-board.js";
import type { PluginHostOptions, PluginHostStatus, PluginRequestTarget } from "./host/types.js";
import { parseRateResult, parseScoreResult, parseValidateResult } from "./wire.js";

export {
  PluginHostError,
  PluginRequestError,
} from "./host/errors.js";
export { PLUGIN_HOST_STATE } from "./host/types.js";

export type {
  HostTimers,
  PluginChildProcess,
  PluginFailureCode,
  PluginHostAudit,
  PluginHostAuditType,
  PluginHostLogEntry,
  PluginHostOptions,
  PluginHostState,
  PluginHostStateSource,
  PluginHostStatus,
  PluginLaunch,
  PluginRequestFailure,
  PluginRequestTarget,
} from "./host/types.js";

export class PluginHost {
  private readonly board: HostStatusBoard;
  private readonly lifecycle: PluginLifecycle;

  constructor(options: PluginHostOptions) {
    const resolved = resolvePluginHostOptions(options);
    this.board = new HostStatusBoard({
      timers: resolved.timers,
      actor: resolved.actor,
      logSink: resolved.logSink,
      auditSink: resolved.auditSink,
    });
    this.lifecycle = new PluginLifecycle({
      state: resolved.state,
      pluginsDir: resolved.pluginsDir,
      spawnChild: resolved.spawnChild,
      command: resolved.command,
      env: resolved.env,
      timers: resolved.timers,
      actor: resolved.actor,
      readyTimeoutMs: resolved.readyTimeoutMs,
      requestTimeoutMs: resolved.requestTimeoutMs,
      maxInFlight: resolved.maxInFlight,
      restartWindowMs: resolved.restartWindowMs,
      restartDelayMs: resolved.restartDelayMs,
      stopGraceMs: resolved.stopGraceMs,
      board: this.board,
    });
  }

  status(id: string): PluginHostStatus {
    return this.board.status(id);
  }

  list(): PluginHostStatus[] {
    return this.board.list();
  }

  /**
   * Starts a plugin and resolves once its registration is applied. Refuses an
   * unknown, inactive or edited plugin, an adapter kind, and a plugin that does
   * not complete the handshake within `readyTimeoutMs`.
   */
  start(id: string): Promise<PluginHostStatus> {
    return this.lifecycle.start(id);
  }

  /**
   * Sends an event to one plugin. Returns false when the plugin is not running
   * or did not subscribe to the type: the manifest's subscription list is the
   * filter, so a plugin never receives a stream it did not declare.
   */
  sendEvent(pluginId: string, type: string, payload: Record<string, unknown> = {}): boolean {
    return this.lifecycle.sendEvent(pluginId, type, payload);
  }

  rate(target: PluginRequestTarget, candidate: unknown): Promise<RaterResult> {
    return this.lifecycle.call(target, "rate", candidate).then((value) =>
      parseRateResult(value, "response.result"),
    );
  }

  score(target: PluginRequestTarget, candidate: unknown): Promise<number> {
    return this.lifecycle.call(target, "score", candidate).then((value) =>
      parseScoreResult(value, "response.result"),
    );
  }

  validate(target: PluginRequestTarget, candidate: unknown): Promise<readonly ReasonInput[]> {
    return this.lifecycle.call(target, "validate", candidate).then((value) =>
      parseValidateResult(value, "response.result"),
    );
  }

  /** Closes stdin, waits for the child to leave, then kills it. Idempotent. */
  stop(id: string): Promise<PluginHostStatus> {
    return this.lifecycle.stop(id);
  }

  stopAll(): Promise<void> {
    return this.lifecycle.stopAll();
  }
}
