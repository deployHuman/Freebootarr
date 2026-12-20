/** Status, audit and log projection for the plugin host. */

import { appendEvent } from "../../events/stream.js";
import { messageOf } from "../../errors.js";
import { PLUGIN_LOG_LEVELS, type PluginLogLevel } from "../context.js";
import { PLUGIN_HOST_STATE } from "./types.js";
import type { PolicyDescriptor } from "../wire.js";
import type {
  HostTimers,
  PluginFailureCode,
  PluginHostAudit,
  PluginHostAuditType,
  PluginHostLogEntry,
  PluginHostStatus,
} from "./types.js";

export const RECORD_BY_DEFAULT = (entry: PluginHostAudit): void => {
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

export interface HostStatusBoardOptions {
  readonly timers: HostTimers;
  readonly actor: string;
  readonly logSink: (entry: PluginHostLogEntry) => void;
  readonly auditSink: (entry: PluginHostAudit) => void;
}

type HostStatusPatch = Pick<PluginHostStatus, "state" | "code" | "reason"> & {
  registrations?: readonly PolicyDescriptor[];
};

export class HostStatusBoard {
  private readonly timers: HostTimers;
  private readonly actor: string;
  private readonly logSink: (entry: PluginHostLogEntry) => void;
  private readonly auditSink: (entry: PluginHostAudit) => void;
  private readonly statuses = new Map<string, PluginHostStatus>();
  private sequence = 0;

  constructor(options: HostStatusBoardOptions) {
    this.timers = options.timers;
    this.actor = options.actor;
    this.logSink = options.logSink;
    this.auditSink = options.auditSink;
  }

  status(id: string): PluginHostStatus {
    return this.statuses.get(id) ?? {
      id,
      state: PLUGIN_HOST_STATE.stopped,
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

  setStatus(id: string, patch: HostStatusPatch): void {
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

  beginRestart(id: string): boolean {
    const current = this.status(id);
    if (current.state === PLUGIN_HOST_STATE.stopped || current.state === PLUGIN_HOST_STATE.disabled) return false;

    this.setStatus(id, { state: PLUGIN_HOST_STATE.starting, code: null, reason: null });
    this.statuses.set(id, {
      ...this.status(id),
      restarts: current.restarts + 1,
    });
    return true;
  }

  nextId(): string {
    this.sequence += 1;
    return `m${this.sequence}`;
  }

  log(level: PluginLogLevel, pluginId: string, message: string): void {
    if (!(PLUGIN_LOG_LEVELS as readonly string[]).includes(level)) return;
    try {
      this.logSink({ level, pluginId, message });
    } catch {
      // A log sink is a diagnostic; it must never take the supervisor down.
    }
  }

  audit(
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
