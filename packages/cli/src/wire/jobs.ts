/** Scheduled jobs, their cadence and their runs. */

/** One scheduled run, as the jobs router reports it. Mirrors `core/src/jobs/types.ts`. */
export interface JobRun {
  id: string;
  jobId: string;
  status: "running" | "ok" | "failed" | "skipped" | "timed-out";
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  error: string | null;
  summary: Record<string, unknown> | null;
}

/** A job's cadence, nested inside the job exactly as the server sends it. */
export interface JobSchedule {
  kind: "interval" | "cron";
  everyMs: number | null;
  cron: string | null;
}

export interface JobSettingKeys {
  enabled: string;
  intervalSeconds: string | null;
}

export interface JobView {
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

export interface JobsListResponse {
  jobs: JobView[];
  running: boolean;
}

export interface JobRunsResponse {
  runs: JobRun[];
}
