/** Policy request bookkeeping: pending calls, timeouts and reply settlement. */

import { messageOf } from "../../errors.js";
import type { PolicyKind } from "../manifest.js";
import type { PluginLogLevel } from "../context.js";
import {
  parseRateResult,
  parseScoreResult,
  parseValidateResult,
  type PluginMessage,
  type PolicyDescriptor,
  type PolicyOperation,
} from "../wire.js";
import { PluginRequestError } from "./errors.js";
import type {
  HostTimers,
  PluginRequestFailure,
  PluginRequestTarget,
} from "./types.js";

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

export function notReadyError(pluginId: string, operation: PolicyOperation): PluginRequestError {
  return new PluginRequestError(
    pluginId,
    "not-ready",
    `cannot ${operation}: the plugin is not running and registered`,
  );
}

export interface PluginRequestsOptions {
  readonly pluginId: string;
  readonly timers: HostTimers;
  readonly requestTimeoutMs: number;
  readonly maxInFlight: number;
  readonly send: (message: PluginMessage) => boolean;
  readonly nextId: () => string;
  readonly isRegistered: () => boolean;
  readonly registrations: () => readonly PolicyDescriptor[];
  readonly log: (level: PluginLogLevel, message: string) => void;
}

export class PluginRequests {
  private readonly pluginId: string;
  private readonly timers: HostTimers;
  private readonly requestTimeoutMs: number;
  private readonly maxInFlight: number;
  private readonly send: (message: PluginMessage) => boolean;
  private readonly nextId: () => string;
  private readonly isRegistered: () => boolean;
  private readonly registrations: () => readonly PolicyDescriptor[];
  private readonly log: (level: PluginLogLevel, message: string) => void;
  private readonly pending = new Map<string, PendingCall>();

  constructor(options: PluginRequestsOptions) {
    this.pluginId = options.pluginId;
    this.timers = options.timers;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.maxInFlight = options.maxInFlight;
    this.send = options.send;
    this.nextId = options.nextId;
    this.isRegistered = options.isRegistered;
    this.registrations = options.registrations;
    this.log = options.log;
  }

  async call(
    target: PluginRequestTarget,
    operation: PolicyOperation,
    candidate: unknown,
  ): Promise<unknown> {
    if (!this.isRegistered()) {
      throw notReadyError(this.pluginId, operation);
    }
    if (this.pending.size >= this.maxInFlight) {
      throw new PluginRequestError(
        this.pluginId,
        "busy",
        `cannot ${operation}: ${this.maxInFlight} requests are already in flight`,
      );
    }

    const kind: PolicyKind =
      operation === "rate" ? "rater" : operation === "score" ? "scorer" : "validator";
    if (operation === "score" && typeof target.component !== "string") {
      throw new PluginRequestError(
        this.pluginId,
        "invalid-target",
        "a score request must name the component the scorer owns",
      );
    }
    const registration = this.registrations().find(
      (descriptor) =>
        descriptor.kind === kind &&
        descriptor.mediaType === target.mediaType &&
        (descriptor.kind !== "scorer" || descriptor.component === target.component),
    );
    if (registration === undefined) {
      throw new PluginRequestError(
        this.pluginId,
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
      this.pending.set(id, call);
      call.timer = this.timers.setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(
          new PluginRequestError(
            this.pluginId,
            "timeout",
            `${operation} did not answer within ${this.requestTimeoutMs} ms`,
          ),
        );
      }, this.requestTimeoutMs);
    });

    const sent = this.send({
      id,
      type: "request",
      operation,
      mediaType: target.mediaType,
      ...(operation === "score" ? { component: target.component as string } : {}),
      candidate,
    });

    if (!sent) {
      const pending = this.pending.get(id);
      if (pending !== undefined) {
        this.pending.delete(id);
        this.timers.clearTimeout(pending.timer);
        pending.reject(
          new PluginRequestError(
            this.pluginId,
            "unsendable",
            `${operation} could not be written to the plugin`,
          ),
        );
      }
    }

    return promise;
  }

  settle(message: Extract<PluginMessage, { type: "response" }>): void {
    const pending = this.pending.get(message.replyTo);
    if (pending === undefined) {
      // A late answer to a request that already timed out is harmless; it is
      // not a reason to kill a plugin that is otherwise working.
      this.log("warn", `answered an unknown or expired request ${message.replyTo}`);
      return;
    }

    this.pending.delete(message.replyTo);
    this.timers.clearTimeout(pending.timer);

    if (!message.ok) {
      pending.reject(new PluginRequestError(this.pluginId, "refused", message.error.message));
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
      pending.reject(new PluginRequestError(this.pluginId, "invalid-result", messageOf(error)));
    }
  }

  rejectAll(code: PluginRequestFailure, message: string): void {
    for (const [id, pending] of [...this.pending]) {
      this.pending.delete(id);
      this.timers.clearTimeout(pending.timer);
      pending.reject(new PluginRequestError(this.pluginId, code, message));
    }
  }
}
