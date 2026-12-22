/**
 * The jobs payload and its display helpers for Settings → Downloads & import → Schedule.
 *
 * One copy of the wire shape keeps the schedule table, job cards and run
 * history in step when the server adds `enabled` or another status field.
 */

import { formatDuration as formatHumanDuration } from "./duration";

export const SCHEDULED_TASKS_HREF = "/settings?scope=shared&category=jobs";

export type JobRunStatus = "running" | "ok" | "failed" | "skipped" | "timed-out";

export interface JobRun {
  id: string;
  jobId: string;
  startedAt: string;
  finishedAt: string | null;
  status: JobRunStatus;
  durationMs: number;
  error: string | null;
  summary: Record<string, unknown> | null;
}

export interface JobSchedule {
  kind: "interval" | "cron";
  everyMs: number | null;
  cron: string | null;
}

export interface JobSettingKeys {
  enabled: string;
  intervalSeconds: string | null;
}

export interface JobInfo {
  id: string;
  label: string;
  description: string;
  schedule: JobSchedule;
  enabled: boolean;
  settings: JobSettingKeys | null;
  timeoutMs: number | null;
  nextDue: string | null;
  running: boolean;
  lastRun: JobRun | null;
}

export interface JobsResponse {
  running: boolean;
  stoppedAt: string | null;
  jobs: JobInfo[];
}

export interface RunsResponse {
  runs: JobRun[];
}

export const STATUS_TONE: Record<JobRunStatus, string> = {
  running: "partial",
  ok: "published",
  failed: "rejected",
  skipped: "deferred",
  "timed-out": "invalid",
};

export function formatEvery(ms: number): string {
  return formatHumanDuration(ms, "milliseconds");
}

export function scheduleLabel(schedule: JobSchedule): string {
  if (schedule.kind === "cron") return schedule.cron ?? "cron";
  return schedule.everyMs === null ? "—" : `every ${formatEvery(schedule.everyMs)}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)}m`;
}

/** An older server or test fixture omits `enabled`; absent means enabled. */
export function jobEnabled(job: JobInfo): boolean {
  return job.enabled !== false;
}
