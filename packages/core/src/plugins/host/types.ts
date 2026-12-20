/** Public types and option shapes for the plugin host. */

import type { MediaType } from "../../domain.js";
import type { EVENT_TYPE } from "../../events/types.js";
import type { PluginLogLevel } from "../context.js";
import type { PluginStateEntry } from "../state.js";
import type { PolicyDescriptor } from "../wire.js";

export const PLUGIN_HOST_STATE = {
  stopped: "stopped",
  starting: "starting",
  ready: "ready",
  crashed: "crashed",
  refused: "refused",
  disabled: "disabled",
} as const;
export type PluginHostState = (typeof PLUGIN_HOST_STATE)[keyof typeof PLUGIN_HOST_STATE];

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
  | typeof EVENT_TYPE.pluginStartRefused
  | typeof EVENT_TYPE.pluginReady
  | typeof EVENT_TYPE.pluginCrashed
  | typeof EVENT_TYPE.pluginDisabled
  | typeof EVENT_TYPE.pluginStopped;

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
