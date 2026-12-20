/** Child-process wire channel: framing, message protocol and request transport. */

import { messageOf } from "../../errors.js";
import type { PluginLogLevel } from "../context.js";
import { CORE_API, type PluginManifest } from "../manifest.js";
import { acceptRegistrations } from "../registrations.js";
import {
  PluginWireReader,
  encodeMessage,
  type PluginMessage,
  type PolicyDescriptor,
  type PolicyOperation,
} from "../wire.js";
import { PluginRequests } from "./requests.js";
import type {
  HostTimers,
  PluginChildProcess,
  PluginFailureCode,
  PluginRequestFailure,
  PluginRequestTarget,
} from "./types.js";

export interface PluginChannelOptions {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly child: PluginChildProcess;
  readonly timers: HostTimers;
  readonly requestTimeoutMs: number;
  readonly maxInFlight: number;
  readonly nextId: () => string;
  readonly log: (level: PluginLogLevel, pluginId: string, message: string) => void;
}

export interface PluginChannelHandlers {
  isHalted(): boolean;
  onRegistered(registrations: readonly PolicyDescriptor[]): void;
  onBreakdown(code: PluginFailureCode, reason: string): void;
  onExit(code: number | null, signal: NodeJS.Signals | null): void;
  onChildError(error: Error): void;
}

export class PluginChannel {
  private readonly id: string;
  private readonly manifest: PluginManifest;
  private readonly child: PluginChildProcess;
  private readonly reader = new PluginWireReader();
  private readonly subscriptions: ReadonlySet<string>;
  private readonly nextId: () => string;
  private readonly logSink: (level: PluginLogLevel, pluginId: string, message: string) => void;
  private readonly requests: PluginRequests;
  private ready = false;
  private registered = false;
  private registrations: readonly PolicyDescriptor[] = [];

  constructor(options: PluginChannelOptions) {
    this.id = options.id;
    this.manifest = options.manifest;
    this.child = options.child;
    this.subscriptions = new Set(options.manifest.capabilities.events);
    this.nextId = options.nextId;
    this.logSink = options.log;
    this.requests = new PluginRequests({
      pluginId: options.id,
      timers: options.timers,
      requestTimeoutMs: options.requestTimeoutMs,
      maxInFlight: options.maxInFlight,
      send: (message) => this.send(message),
      nextId: options.nextId,
      isRegistered: () => this.registered,
      registrations: () => this.registrations,
      log: (level, message) => this.log(level, message),
    });
  }

  attach(handlers: PluginChannelHandlers): void {
    const child = this.child;
    child.stdout?.on("data", (chunk) => this.onData(handlers, chunk));
    child.stderr?.on("data", (chunk) => this.onStderr(chunk));
    child.on("exit", (code, signal) => handlers.onExit(code, signal));
    child.on("error", (error) => handlers.onChildError(error));
  }

  isRegistered(): boolean {
    return this.registered;
  }

  greet(): boolean {
    return this.send({
      id: this.nextId(),
      type: "hello",
      manifestId: this.manifest.id,
      coreApi: CORE_API,
      grants: this.manifest.capabilities,
    });
  }

  sendEvent(type: string, payload: Record<string, unknown>): boolean {
    if (!this.registered) return false;
    if (!this.subscriptions.has(type)) return false;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      this.log("warn", `refused event ${type}: payload must be a plain object`);
      return false;
    }
    return this.send({
      id: this.nextId(),
      type: "event",
      event: type,
      payload,
    });
  }

  call(
    target: PluginRequestTarget,
    operation: PolicyOperation,
    candidate: unknown,
  ): Promise<unknown> {
    return this.requests.call(target, operation, candidate);
  }

  rejectPending(code: PluginRequestFailure, message: string): void {
    this.requests.rejectAll(code, message);
  }

  closeInput(): void {
    try {
      this.child.stdin?.end();
    } catch {
      // stdin is already closed; the exit path still applies.
    }
  }

  kill(signal: NodeJS.Signals): void {
    try {
      this.child.kill(signal);
    } catch {
      // A process that is already gone cannot be killed again.
    }
  }

  private send(message: PluginMessage): boolean {
    const stdin = this.child.stdin;
    if (stdin === null) return false;

    let line: string;
    try {
      line = encodeMessage(message);
    } catch (error) {
      this.log("error", messageOf(error));
      return false;
    }

    try {
      stdin.write(line);
      return true;
    } catch (error) {
      this.log("error", `could not write to the plugin: ${messageOf(error)}`);
      return false;
    }
  }

  private onData(handlers: PluginChannelHandlers, chunk: Buffer | string): void {
    let messages: PluginMessage[];
    try {
      messages = this.reader.push(chunk);
    } catch (error) {
      handlers.onBreakdown("protocol", messageOf(error));
      return;
    }

    for (const message of messages) {
      if (handlers.isHalted()) return;
      this.handle(handlers, message);
    }
  }

  private handle(handlers: PluginChannelHandlers, message: PluginMessage): void {
    if (message.type === "hello" || message.type === "request" || message.type === "event") {
      handlers.onBreakdown(
        "protocol",
        `sent a ${message.type} message, which only the host may send`,
      );
      return;
    }

    switch (message.type) {
      case "ready": {
        if (this.ready) {
          handlers.onBreakdown("protocol", "sent ready twice");
          return;
        }
        this.ready = true;
        return;
      }
      case "register": {
        if (!this.ready) {
          handlers.onBreakdown("protocol", "registered before it was ready");
          return;
        }
        if (this.registered) {
          handlers.onBreakdown("protocol", "registered twice");
          return;
        }

        let registrations: readonly PolicyDescriptor[];
        try {
          registrations = acceptRegistrations(this.manifest, message.contributions);
        } catch (error) {
          handlers.onBreakdown("protocol", messageOf(error));
          return;
        }

        this.registrations = registrations;
        this.registered = true;
        handlers.onRegistered(registrations);
        return;
      }
      case "response": {
        this.requests.settle(message);
        return;
      }
      case "log": {
        this.log(message.level, message.message);
        return;
      }
      case "error": {
        handlers.onBreakdown(
          "plugin-error",
          `reported ${message.code === undefined ? "an error" : message.code}: ${message.message}`,
        );
        return;
      }
    }
  }

  private onStderr(chunk: Buffer | string): void {
    const text = chunk.toString().trim();
    if (text.length > 0) this.log("warn", text.slice(0, 2000));
  }

  private log(level: PluginLogLevel, message: string): void {
    this.logSink(level, this.id, message);
  }
}
