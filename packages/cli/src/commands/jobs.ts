/**
 * The scheduler, from a terminal.
 *
 * The dashboard can start, stop and trigger a job; so can this. `run` and the
 * start/stop pair mutate, so they support `--dry-run`: the scheduler is a timer
 * and a dry run should print what would change, not change it.
 */

import type { CommandDefinition } from "../command.js";
import type { JobRun, JobsListResponse, JobRunsResponse } from "../api-types.js";
import { CliError, UsageError } from "../errors.js";
import { booleanText, keyValues, requirePositional } from "./helpers.js";

/**
 * The dry-run preview cannot read `GET /api/jobs` (dry-run sends nothing), so
 * the generated key shape is repeated here only for that preview. The runtime
 * path reads the keys the server publishes, and a test pins the two together.
 */
function settingToken(id: string): string {
  return id.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function runDetail(run: JobRun): string {
  if (run.error !== null) return run.error;
  return run.summary === null ? "" : JSON.stringify(run.summary);
}

function runRow(run: JobRun): string[] {
  return [
    run.jobId,
    run.status,
    run.startedAt,
    run.finishedAt ?? "—",
    `${run.durationMs} ms`,
    runDetail(run),
  ];
}

export const jobsListCommand: CommandDefinition = {
  name: "jobs list",
  summary: "List scheduled jobs with their enablement, cadence, next due and last run.",
  mutates: false,
  endpoint: "GET /api/jobs",
  args: [],
  example: "freebootarr jobs list --json",
  async run({ client }) {
    const payload = await client.get<JobsListResponse>("/api/jobs");
    return {
      data: payload,
      table: {
        columns: ["job", "enabled", "every", "next due", "last", "running"],
        rows: payload.jobs.map((job) => [
          job.id,
          job.enabled !== false ? "yes" : "no",
          job.schedule.cron ??
            (job.schedule.everyMs === null ? "—" : `${Math.round(job.schedule.everyMs / 1000)} s`),
          job.nextDue ?? "—",
          job.lastRun?.status ?? "never",
          job.running ? "yes" : "no",
        ]),
      },
      quiet: payload.jobs.map((job) => job.id),
    };
  },
};

export const jobsConfigureCommand: CommandDefinition = {
  name: "jobs configure",
  summary: "Enable, disable or set the interval of one job through the settings store.",
  mutates: true,
  endpoint: "PATCH /api/settings",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    { name: "--enabled", required: false, type: "string", description: "true or false" },
    { name: "--interval-seconds", required: false, type: "number", description: "interval job cadence" },
  ],
  example: "freebootarr jobs configure music-discovery --enabled false",
  async run({ client, dryRun }, args) {
    const id = requirePositional(args, 0, "id");
    const enabled = args.has("--enabled")
      ? booleanText(args.string("--enabled"), "--enabled")
      : undefined;
    const intervalSeconds = args.number("--interval-seconds");
    if (enabled === undefined && intervalSeconds === undefined) {
      throw new UsageError("pass --enabled and/or --interval-seconds");
    }

    // The preview shape is the generated key rule; the runtime path below uses
    // the keys the server publishes so a manifest change is never invisible.
    const previewKeys = {
      enabled: `jobs.${settingToken(id)}_enabled`,
      intervalSeconds: `jobs.${settingToken(id)}_interval_seconds`,
    };
    if (dryRun) {
      const updates = [
        ...(enabled === undefined ? [] : [{ key: previewKeys.enabled, value: enabled }]),
        ...(intervalSeconds === undefined
          ? []
          : [{ key: previewKeys.intervalSeconds, value: intervalSeconds }]),
      ];
      return {
        data: { dryRun: true, updates },
        table: keyValues(updates.map((update) => [update.key, update.value])),
        quiet: updates.map((update) => update.key),
        text: "dry run: no setting was written",
        always: true,
      };
    }

    const jobs = await client.get<JobsListResponse>("/api/jobs");
    const job = jobs.jobs.find((candidate) => candidate.id === id);
    if (job === undefined) throw new CliError(`job ${id} is not registered`, 404);
    if (job.settings === null) throw new CliError(`job ${id} publishes no settings keys`);
    if (intervalSeconds !== undefined && job.settings.intervalSeconds === null) {
      throw new UsageError(`job ${id} is cron-scheduled; it has no editable interval`);
    }
    const updates = [
      ...(enabled === undefined ? [] : [{ key: job.settings.enabled, value: enabled }]),
      ...(intervalSeconds === undefined
        ? []
        : [{ key: job.settings.intervalSeconds, value: intervalSeconds }]),
    ];
    const payload = await client.request<{ changed: string[] }>("PATCH", "/api/settings", {
      body: { updates },
    });
    return {
      data: payload,
      table: keyValues(payload.changed.map((key) => [key, "changed"])),
      quiet: payload.changed,
    };
  },
};

export const jobsRunsCommand: CommandDefinition = {
  name: "jobs runs",
  summary: "Read the run history, newest first.",
  mutates: false,
  endpoint: "GET /api/jobs/runs",
  args: [
    { name: "--job", required: false, type: "string", description: "filter by job id" },
    { name: "--status", required: false, type: "string", description: "filter by run status" },
    { name: "--limit", required: false, type: "number", description: "default 50" },
  ],
  example: "freebootarr jobs runs --job music-discovery --status failed --json",
  async run({ client }, args) {
    const query = new URLSearchParams();
    // Optional filters: `args.string` is undefined when the flag is absent.
    const job = args.string("--job");
    const status = args.string("--status");
    const limit = args.number("--limit");
    if (job !== undefined) query.set("jobId", job);
    if (status !== undefined) query.set("status", status);
    if (limit !== undefined) query.set("limit", String(limit));

    const suffix = query.size === 0 ? "" : `?${query.toString()}`;
    const payload = await client.get<JobRunsResponse>(`/api/jobs/runs${suffix}`);

    return {
      data: payload,
      table: {
        columns: ["job", "status", "started", "finished", "duration", "detail"],
        rows: payload.runs.map(runRow),
      },
      quiet: payload.runs.map((run) => run.id),
    };
  },
};

export const jobsRunCommand: CommandDefinition = {
  name: "jobs run",
  summary: "Run one job now, without waiting for its schedule.",
  mutates: true,
  endpoint: "POST /api/jobs/:id/run",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr jobs run music-discovery --dry-run",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");

    const payload = await client.request<{ run: JobRun }>(
      "POST",
      `/api/jobs/${encodeURIComponent(id)}/run`,
      { body: {} },
    );

    return {
      data: payload,
      table: keyValues([
        ["job", payload.run.jobId],
        ["status", payload.run.status],
        ["duration", `${payload.run.durationMs} ms`],
      ]),
      quiet: [payload.run.id],
    };
  },
};

export const jobsStartCommand: CommandDefinition = {
  name: "jobs start",
  summary: "Start the scheduler, or restart it after a stop.",
  mutates: true,
  endpoint: "POST /api/jobs/start",
  args: [],
  example: "freebootarr jobs start --dry-run",
  async run({ client }) {
    const payload = await client.request<{ running: boolean }>("POST", "/api/jobs/start", {
      body: {},
    });
    return {
      data: payload,
      table: keyValues([["running", payload.running]]),
      quiet: [],
    };
  },
};

export const jobsStopCommand: CommandDefinition = {
  name: "jobs stop",
  summary: "Stop the scheduler; running jobs may finish.",
  mutates: true,
  endpoint: "POST /api/jobs/stop",
  args: [],
  example: "freebootarr jobs stop --dry-run",
  async run({ client }) {
    const payload = await client.request<{ running: boolean }>("POST", "/api/jobs/stop", {
      body: {},
    });
    return {
      data: payload,
      table: keyValues([["running", payload.running]]),
      quiet: [],
    };
  },
};
