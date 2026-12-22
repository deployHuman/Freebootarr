"use client";

import { useState, type FocusEvent, type ReactNode } from "react";
import Link from "next/link";
import { apiJson, errorText } from "../../lib/api";
import { formatDuration as formatSettingDuration, isDurationUnit } from "../../lib/duration";
import {
  STATUS_TONE,
  formatDuration,
  formatEvery,
  jobEnabled,
  scheduleLabel,
  type JobInfo,
  type JobRun,
  type JobRunStatus,
  type JobsResponse,
  type RunsResponse,
} from "../../lib/jobs";
import type { SettingsDescription } from "../../lib/types";
import { invalidateApi, useApi } from "../../lib/useApi";
import { SettingControl } from "../controls";
import styles from "./settings.module.css";
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Loading,
  Stat,
  Table,
  formatDate,
  formatRelative,
  pretty,
} from "../ui";

/**
 * The page-owned draft and validation state for one generated `jobs.*` leaf.
 * Passing this instead of a rendered row lets the job row own the compact
 * toggle and reveal the interval helpers only while it is being edited.
 */
export interface JobSettingBinding {
  readonly setting: SettingsDescription;
  readonly label: string;
  readonly value: unknown;
  readonly text: string | undefined;
  readonly durationUnit: string | undefined;
  readonly error: string | null;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onChange: (value: unknown, text?: string, durationUnit?: string) => void;
  readonly onReset: () => void;
}

function RunStatus({ status }: { status: JobRunStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{status}</Badge>;
}

function JobStatus({ job }: { job: JobInfo }) {
  if (job.running) return <Badge tone="partial">running</Badge>;
  if (job.lastRun === null) return <Badge tone="neutral">never</Badge>;
  if (job.lastRun.summary?.wired === false) {
    return <Badge tone="neutral">no handler wired</Badge>;
  }
  return <RunStatus status={job.lastRun.status} />;
}

function summaryFor(job: JobInfo): string {
  if (job.nextDue !== null) return `next ${formatDate(job.nextDue)}`;
  if (job.running) return "running now";
  if (job.lastRun !== null) return `last ${formatRelative(job.lastRun.startedAt)}`;
  return "never run";
}

function defaultText(setting: SettingsDescription): string {
  if (setting.default === null || setting.default === undefined) return "—";
  if (typeof setting.default === "boolean") return setting.default ? "enabled" : "disabled";
  if (typeof setting.default === "number") {
    return isDurationUnit(setting.unit)
      ? formatSettingDuration(setting.default, setting.unit)
      : String(setting.default);
  }
  if (typeof setting.default === "string") return setting.default;
  return "—";
}

/**
 * One job's latest attempts, read only while the row is open. The shared list
 * that used to sit under the whole schedule let the busiest job crowd every
 * other job out of the view.
 */
function JobRunList({ job }: { job: JobInfo }) {
  const runs = useApi<RunsResponse>(
    `/api/jobs/runs?jobId=${encodeURIComponent(job.id)}&limit=10`,
  );
  const history = runs.data?.runs ?? [];

  return (
    <div className={styles.jobRunSection}>
      <div className={styles.jobRunHead}>
        <span className={styles.jobRunTitle}>Recent runs</span>
        <span className="small faint">Newest first</span>
      </div>
      {runs.error !== null && <ErrorNote>{runs.error}</ErrorNote>}
      {runs.loading && history.length === 0 ? (
        <div className="small muted">Reading recent runs…</div>
      ) : history.length === 0 ? (
        runs.error === null && (
          <div className="small muted">
            No attempts yet. Run the job now and the first attempt appears here.
          </div>
        )
      ) : (
        <Table label={`Recent runs for ${job.label}`}>
          <thead>
            <tr>
              <th>Started</th>
              <th>Status</th>
              <th>Duration</th>
              <th>Error</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>
            {history.map((run) => (
              <tr key={run.id}>
                <td className="small nowrap">{formatDate(run.startedAt)}</td>
                <td><RunStatus status={run.status} /></td>
                <td className="small nowrap">{formatDuration(run.durationMs)}</td>
                <td className="small" style={{ color: "var(--red)" }}>{run.error ?? ""}</td>
                <td>
                  {run.summary === null ? (
                    <span className="small muted">—</span>
                  ) : (
                    <details>
                      <summary className="small">
                        {Object.keys(run.summary).length} value{Object.keys(run.summary).length === 1 ? "" : "s"}
                      </summary>
                      <pre className="code" style={{ marginTop: 6 }}>{pretty(run.summary)}</pre>
                    </details>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

function JobRow({
  job,
  enabledBinding,
  intervalBinding,
  busy,
  onRun,
}: {
  job: JobInfo;
  enabledBinding: JobSettingBinding | null;
  intervalBinding: JobSettingBinding | null;
  busy: string | null;
  onRun: (job: JobInfo) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const detailsId = `job-${job.id}-details`;

  // The draft is the source of truth while the page is open; the job payload
  // only fills in when an older server does not publish the toggle leaf.
  const enabled = enabledBinding !== null ? enabledBinding.value === true : jobEnabled(job);
  const scheduleText =
    intervalBinding !== null &&
    typeof intervalBinding.value === "number" &&
    intervalBinding.value > 0
      ? `every ${formatEvery(intervalBinding.value * 1000)}`
      : scheduleLabel(job.schedule);
  const showIntervalHelpers =
    engaged || intervalBinding?.dirty === true || intervalBinding?.error != null;
  const errors = [enabledBinding?.error, intervalBinding?.error].filter(
    (message): message is string => message !== null && message !== undefined,
  );

  return (
    <section
      className={[
        styles.jobCard,
        expanded ? styles.jobCardOpen : "",
        enabled ? "" : styles.jobCardDisabled,
      ]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join(" ")}
      aria-label={job.label}
    >
      <div className={styles.jobRow}>
        {enabledBinding !== null ? (
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={`${job.label} enabled`}
            title={enabled ? `Disable ${job.label}` : `Enable ${job.label}`}
            className={`switch ${styles.jobSwitch}`}
            disabled={enabledBinding.busy || busy !== null}
            onClick={() => enabledBinding.onChange(!enabled)}
          >
            <span className="switch-track" aria-hidden="true">
              <span className="switch-knob" />
            </span>
            <span>{enabled ? "Enabled" : "Disabled"}</span>
          </button>
        ) : (
          <Badge tone={enabled ? "neutral" : "deferred"}>{enabled ? "Enabled" : "Disabled"}</Badge>
        )}
        <div className={styles.jobMain}>
          <div className={styles.jobIdentity}>
            <span className={styles.jobRowTitle}>{job.label}</span>
            <JobStatus job={job} />
            {enabledBinding?.dirty === true && <Badge tone="deferred">unsaved</Badge>}
          </div>
          <div className={styles.jobSummary}>
            <span>{scheduleText}</span>
            <span aria-hidden="true">·</span>
            <span>{summaryFor(job)}</span>
          </div>
        </div>
        <button
          type="button"
          className={`button small ghost ${styles.jobExpand}`}
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={`${expanded ? "Hide" : "Show"} ${job.label} details`}
          onClick={() => {
            setExpanded((current) => !current);
            setEngaged(false);
          }}
        >
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          {expanded ? "Hide" : "Details"}
        </button>
      </div>
      {errors.length > 0 && (
        <div className={styles.jobRowError} role="alert">
          {errors.join(" ")}
        </div>
      )}
      <div id={detailsId} className={styles.jobDetails} hidden={!expanded}>
        {expanded && (
          <>
            <div className={styles.jobDetailHead}>
              <p className={styles.jobDescription}>{job.description}</p>
              <div className={styles.jobActions}>
                <Button small onClick={() => onRun(job)} disabled={busy !== null}>
                  {busy === job.id ? "Running…" : "Run now"}
                </Button>
              </div>
            </div>
            <div className={styles.jobFacts}>
              <div className={styles.jobFact}>
                <span className="small faint">Runs</span>
                <span className="small">{scheduleLabel(job.schedule)}</span>
              </div>
              <div className={styles.jobFact}>
                <span className="small faint">Next due</span>
                <span className="small">{formatDate(job.nextDue)}</span>
              </div>
              <div className={styles.jobFact}>
                <span className="small faint">Last attempt</span>
                <span className="small">{formatDate(job.lastRun?.startedAt ?? null)}</span>
                {job.lastRun !== null && (
                  <span className="small faint">
                    {job.lastRun.finishedAt === null
                      ? "running"
                      : `finished ${formatDate(job.lastRun.finishedAt)}`}
                  </span>
                )}
              </div>
              <div className={styles.jobFact}>
                <span className="small faint">Duration</span>
                <span className="small">
                  {job.lastRun === null ? "—" : formatDuration(job.lastRun.durationMs)}
                </span>
              </div>
              <div className={styles.jobFact}>
                <span className="small faint">Job id</span>
                <span className="mono small">{job.id}</span>
              </div>
            </div>
            {job.lastRun?.error !== null && job.lastRun?.error !== undefined && (
              <div className="small" style={{ color: "var(--red)" }}>
                {job.lastRun.error}
              </div>
            )}
            <JobRunList job={job} />
            {intervalBinding !== null && (
              <div className={styles.jobSettingBlock}>
                <div
                  className={styles.jobEditor}
                  onFocusCapture={() => setEngaged(true)}
                  onBlurCapture={(event: FocusEvent<HTMLDivElement>) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) {
                      setEngaged(false);
                    }
                  }}
                >
                  <SettingControl
                    setting={{
                      ...intervalBinding.setting,
                      label: intervalBinding.label,
                      help: showIntervalHelpers ? intervalBinding.setting.help : null,
                    }}
                    value={intervalBinding.value}
                    savedValue={intervalBinding.setting.value}
                    text={intervalBinding.text}
                    durationUnit={intervalBinding.durationUnit}
                    onChange={intervalBinding.onChange}
                    disabled={intervalBinding.busy}
                    error={intervalBinding.error}
                    showHelpers={showIntervalHelpers}
                  />
                </div>
              </div>
            )}
            {(enabledBinding !== null || intervalBinding !== null) && (
              <details className={styles.jobMetaDetails}>
                <summary>Defaults and setting keys</summary>
                <div className={styles.jobMetaList}>
                  {[enabledBinding, intervalBinding]
                    .filter((binding): binding is JobSettingBinding => binding !== null)
                    .map((binding) => (
                      <div className={styles.jobMetaLine} key={binding.setting.key}>
                        <code className="mono small">{binding.setting.key}</code>
                        <span className="small faint">
                          Default: {defaultText(binding.setting)}
                        </span>
                        {binding.setting.isOverride && (
                          <Button
                            small
                            variant="ghost"
                            onClick={binding.onReset}
                            disabled={binding.busy}
                            ariaLabel={`Reset ${binding.label}`}
                          >
                            Reset to default
                          </Button>
                        )}
                      </div>
                    ))}
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Settings → Downloads & import → Schedule: the single home for the scheduler, job
 * configuration and each job's latest attempts. Each job is one compact row
 * with its enable switch on the side; expanding the row reveals the facts,
 * manual actions, recent runs and the schedule editor, whose helpers appear
 * only while it is being edited.
 */
export function ScheduledTasksPanel({
  settings,
  renderSetting,
  jobSetting,
}: {
  settings: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
  jobSetting: (setting: SettingsDescription) => JobSettingBinding;
}) {
  const jobs = useApi<JobsResponse>("/api/jobs");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    jobs.reload();
    invalidateApi("/api/jobs/runs");
  };

  const toggle = async (action: "start" | "stop") => {
    setBusy(action);
    setError(null);
    try {
      await apiJson<JobsResponse>(`/api/jobs/${action}`, "POST", {});
      reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (job: JobInfo) => {
    setBusy(job.id);
    setError(null);
    try {
      await apiJson<{ run: JobRun }>(
        `/api/jobs/${encodeURIComponent(job.id)}/run`,
        "POST",
        {},
      );
      reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  const running = jobs.data?.running ?? false;
  const stoppedAt = jobs.data?.stoppedAt ?? null;
  const list = jobs.data?.jobs ?? [];
  const disabled = list.filter((job) => !jobEnabled(job)).length;
  const failed = list.filter(
    (job) => job.lastRun?.status === "failed" || job.lastRun?.status === "timed-out",
  ).length;
  const soonest = list
    .map((job) => job.nextDue)
    .filter((value): value is string => value !== null)
    .sort()[0] ?? null;

  const byKey = new Map(settings.map((setting) => [setting.key, setting]));
  const usedKeys = new Set<string>();
  const schedule = list.map((job) => {
    const enabledSetting =
      job.settings?.enabled !== null && job.settings?.enabled !== undefined
        ? byKey.get(job.settings.enabled)
        : undefined;
    const intervalSetting =
      job.settings?.intervalSeconds !== null && job.settings?.intervalSeconds !== undefined
        ? byKey.get(job.settings.intervalSeconds)
        : undefined;
    for (const key of [job.settings?.enabled, job.settings?.intervalSeconds]) {
      if (key === null || key === undefined) continue;
      if (byKey.has(key)) usedKeys.add(key);
    }
    return {
      job,
      enabledBinding: enabledSetting === undefined ? null : jobSetting(enabledSetting),
      intervalBinding: intervalSetting === undefined ? null : jobSetting(intervalSetting),
    };
  });
  const unattached = settings.filter((setting) => !usedKeys.has(setting.key));
  const scheduleLoading = jobs.loading && list.length === 0;

  return (
    <div className="stack">
      <div className={styles.taskToolbar}>
        <div className="stack" style={{ gap: 4, minWidth: 0 }}>
          <div className="small muted">
            Start the scheduler to run the recurring work on its cadence. Stopped, it runs
            nothing; Run now still works and leaves the cadence alone. Switches and intervals
            save with the Save button above.
          </div>
          <div className="small faint">
            Failed, skipped and timed-out attempts also appear in{" "}
            <Link href="/events">Events</Link>; each job's latest attempts sit in its
            details, and the diagnostics are in <Link href="/logs">Logs</Link>.
          </div>
        </div>
        <div className="row" style={{ flexShrink: 0 }}>
          <Button small variant="ghost" onClick={reload} disabled={busy !== null}>
            Refresh
          </Button>
          {running ? (
            <Button small variant="danger" onClick={() => void toggle("stop")} disabled={busy !== null}>
              {busy === "stop" ? "Stopping…" : "Stop scheduler"}
            </Button>
          ) : (
            <Button small variant="primary" onClick={() => void toggle("start")} disabled={busy !== null}>
              {busy === "start" ? "Starting…" : "Start scheduler"}
            </Button>
          )}
        </div>
      </div>

      <div className="small muted">
        {jobs.data === null
          ? "Reading the scheduler…"
          : running
            ? "The scheduler is running. A disabled job stays in the list but owns no next slot."
            : stoppedAt === null
              ? "The scheduler is stopped; no job is armed until it is started."
              : `The scheduler is stopped since ${formatDate(stoppedAt)}.`}
      </div>

      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {jobs.error !== null && <ErrorNote>{jobs.error}</ErrorNote>}

      <div className="grid grid-3">
        <Stat
          label="Scheduler"
          value={jobs.loading && jobs.data === null ? "…" : running ? "running" : "stopped"}
          hint={
            running
              ? "running on its cadence"
              : stoppedAt === null
                ? "start it to run the jobs"
                : `stopped ${formatDate(stoppedAt)}`
          }
          tone={running ? "green" : "amber"}
        />
        <Stat
          label="Jobs"
          value={list.length}
          hint={disabled === 0 ? "all enabled" : `${disabled} disabled`}
          tone={disabled === 0 ? undefined : "amber"}
        />
        <Stat
          label="Next due"
          value={soonest === null ? "—" : formatDate(soonest)}
          hint={failed === 0 ? "no job failed last time" : `${failed} failed on the last attempt`}
          tone={failed > 0 ? "red" : undefined}
        />
      </div>

      <div>
        <div className={styles.sectionHead}>
          <h3 className={styles.sectionTitle}>Schedule</h3>
          <span className="small faint">
            Open a job to see its details, run it now, or change its interval.
          </span>
        </div>
        {scheduleLoading ? (
          <Loading label="Reading the schedule" />
        ) : jobs.error !== null && list.length === 0 ? null : list.length === 0 ? (
          <Empty title="No jobs are registered">
            Restart the server; if the list is still empty, this build has no job definitions.
          </Empty>
        ) : (
          <div className={styles.jobList}>
            {schedule.map(({ job, enabledBinding, intervalBinding }) => (
              <JobRow
                key={job.id}
                job={job}
                enabledBinding={enabledBinding}
                intervalBinding={intervalBinding}
                busy={busy}
                onRun={(target) => void runNow(target)}
              />
            ))}
          </div>
        )}
        {unattached.length > 0 && !scheduleLoading && (
          <div className={styles.unattachedSettings}>
            {list.length > 0 && <h4 className={styles.jobRowTitle}>Other job settings</h4>}
            {unattached.map(renderSetting)}
          </div>
        )}
        <details style={{ marginTop: 10 }}>
          <summary className="small">Reading a cadence</summary>
          <div className="small faint" style={{ marginTop: 6 }}>
            An interval reads as <span className="mono">every 15 minutes</span> and is edited
            in the unit you pick. A cron schedule has five fields — minute, hour, day of the
            month, month, day of the week — and times are UTC.{" "}
            <span className="mono">*</span> means every value and{" "}
            <span className="mono">*/15</span> means every fifteenth.
          </div>
        </details>
      </div>
    </div>
  );
}
