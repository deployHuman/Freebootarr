/**
 * The job contract: what a scheduled unit of work is, what it receives, and
 * what one attempt leaves behind.
 *
 * A job is identity plus a schedule plus a handler. It is deliberately not a
 * class with a timer: the scheduler owns time, the handler owns the work, and
 * the run store owns the history. That split is what lets a test run a job
 * without waiting and a handler be replaced without rescheduling it.
 *
 * `timeoutMs` is optional on purpose. There is no universal safe duration for
 * "an RSS sync", so the module invents none: a job either names its own bound
 * or the composition supplies one.
 */

import type { Logger } from "../logs/logger.js";
import { messageOf } from "../errors.js";
import { EVENT_TYPE } from "../events/types.js";

export const JOB_RUN_STATUSES = ["running", "ok", "failed", "skipped", "timed-out"] as const;
export type JobRunStatus = (typeof JOB_RUN_STATUSES)[number];

const JOB_RUN_STATUS_SET: ReadonlySet<string> = new Set(JOB_RUN_STATUSES);

export function isJobRunStatus(value: unknown): value is JobRunStatus {
  return typeof value === "string" && JOB_RUN_STATUS_SET.has(value);
}

export type JobSummary = Record<string, unknown>;

/**
 * Only abnormal attempts reach the event stream: `job.finished` closes one that
 * was skipped or timed out, and `job.failed` closes one that threw or was left
 * running by a dead process. A successful attempt emits no job event at all;
 * the run store is its history and any work it did is its own domain events.
 * `job.started` appears in rows written by older builds and is no longer
 * emitted.
 */
/** The event types a job attempt emits; ordinary successes write none. */
export const JOB_FINISHED_EVENT = EVENT_TYPE.jobFinished;
export const JOB_FAILED_EVENT = EVENT_TYPE.jobFailed;
export const JOB_EVENT_TYPES = [JOB_FINISHED_EVENT, JOB_FAILED_EVENT] as const;
export type JobEventType = (typeof JOB_EVENT_TYPES)[number];

export interface JobEvent {
  readonly type: string;
  readonly jobId: string;
  readonly runId: string;
  /** ISO 8601, read from the scheduler's injected clock. */
  readonly at: string;
  readonly payload: JobSummary;
}

export type JobEventSink = (event: JobEvent) => void;

export interface JobContext {
  /** The scheduler's clock at the start of the attempt, in epoch milliseconds. */
  readonly now: number;
  /** Aborted when the attempt reaches `timeoutMs`; handlers must honour it. */
  readonly signal: AbortSignal;
  readonly log: Logger;
  /** A domain event, tagged with this job and run by the scheduler. */
  emit(type: string, payload?: JobSummary): void;
}

export type JobHandler = (context: JobContext) => unknown;

/**
 * The settings keys a job's manifest derives. The keys are full dotted paths;
 * `intervalSeconds` is null for a cron job, which has no editable interval.
 *
 * They travel with `JobInfo` so a client never re-derives a key from an id and
 * drifts from the server's token rule.
 */
export interface JobSettingKeys {
  readonly enabled: string;
  readonly intervalSeconds: string | null;
}

/**
 * What a job is, independent of what it does.
 *
 * A manifest is the one extension point: the scheduler consumes the definition
 * built from it, `config/` derives the operator-editable leaves from it, and
 * the settings page and CLI render whatever `GET /api/jobs` reports. Adding a
 * job therefore means adding a manifest and its handler, not editing a second
 * list of settings keys.
 */
export interface JobManifest {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultEnabled: boolean;
  /** Exactly one schedule shape; the manifest is the source of the default. */
  readonly schedule:
    | { readonly kind: "interval"; readonly everyMs: number }
    | { readonly kind: "cron"; readonly cron: string };
  /** Bounds for the generated interval setting; defaults to ten seconds … one day. */
  readonly intervalBounds?: { readonly min: number; readonly max: number };
  /** Optional bound for one attempt. */
  readonly timeoutMs?: number;
}

/** One runtime override, produced from the generated settings leaves. */
export interface JobConfiguration {
  readonly id: string;
  readonly enabled: boolean;
  /** Interval in milliseconds; absent for a cron job. */
  readonly everyMs?: number;
}

export interface JobDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** An interval schedule. Exactly one of `everyMs` and `cron` must be set. */
  readonly everyMs?: number;
  /** A five-field cron expression, evaluated in UTC. */
  readonly cron?: string;
  /** Run once as soon as `start()` is called, before the first scheduled tick. */
  readonly runOnStart?: boolean;
  /** Whether the schedule is armed; defaults to true when omitted. */
  readonly enabled?: boolean;
  /** The settings leaves a client writes to change this job. */
  readonly settings?: JobSettingKeys;
  readonly timeoutMs?: number;
  handler(context: JobContext): unknown;
}

export interface JobRun {
  readonly id: string;
  readonly jobId: string;
  readonly startedAt: string;
  /** Null while the attempt is still running. */
  readonly finishedAt: string | null;
  readonly status: JobRunStatus;
  readonly durationMs: number;
  readonly error: string | null;
  readonly summary: JobSummary | null;
}

export interface JobSchedule {
  readonly kind: "interval" | "cron";
  readonly everyMs: number | null;
  readonly cron: string | null;
}

export interface JobInfo {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly schedule: JobSchedule;
  readonly enabled: boolean;
  /** The generated settings keys, or null for a definition without a manifest. */
  readonly settings: JobSettingKeys | null;
  readonly timeoutMs: number | null;
  /** ISO 8601 of the next scheduled attempt; null while stopped or disabled. */
  readonly nextDue: string | null;
  readonly running: boolean;
  readonly lastRun: JobRun | null;
}

/** A handler's return value becomes a summary only when it is a plain object. */
export function summaryOf(value: unknown): JobSummary | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as JobSummary;
}

export function errorMessage(error: unknown): string {
  return messageOf(error, "unprintable failure");
}
