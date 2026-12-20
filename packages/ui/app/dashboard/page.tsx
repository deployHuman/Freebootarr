"use client";

import Link from "next/link";
import { useState } from "react";
import { useApi, type ApiState } from "../../lib/useApi";
import { SCHEDULED_TASKS_HREF } from "../../lib/jobs";
import type {
  DashboardSummary,
  DashboardWindowKey,
  EventRecord,
  MediaType,
  SetupResponse,
} from "../../lib/types";
import { Shell } from "../../components/Shell";
import { TrendBars, type TrendBar } from "../../components/dashboard/TrendBars";
import { formatBytes } from "../../lib/bytes";
import styles from "../../components/dashboard/dashboard.module.css";
import {
  Card,
  Empty,
  ErrorNote,
  Loading,
  Stat,
  Table,
  ViewSwitcher,
  formatDate,
  formatRelative,
} from "../../components/ui";

interface WindowOption {
  key: DashboardWindowKey;
  label: string;
  phrase: string;
}

const TODAY_WINDOW: WindowOption = { key: "today", label: "Today", phrase: "today" };
const WINDOWS: readonly WindowOption[] = [
  TODAY_WINDOW,
  { key: "7d", label: "7 days", phrase: "in the last 7 days" },
  { key: "30d", label: "30 days", phrase: "in the last 30 days" },
];

const MEDIA_ORDER: readonly MediaType[] = ["music", "movie", "tv"];
const MEDIA_LABELS: Record<MediaType, string> = { music: "Music", movie: "Movies", tv: "TV" };
const MEDIA_COLORS: Record<MediaType, string> = {
  music: "var(--blue)",
  movie: "var(--green)",
  tv: "var(--violet)",
};

type TrendMode = "releases" | "imports" | "grabs";

interface TrendOption {
  key: TrendMode;
  label: string;
  subtitle: string;
}

const RELEASES_TREND: TrendOption = {
  key: "releases",
  label: "Releases",
  subtitle: "Releases evaluated by media type, per day",
};
const TREND_MODES: readonly TrendOption[] = [
  RELEASES_TREND,
  { key: "imports", label: "Imported size", subtitle: "Bytes placed by committed imports, per day" },
  { key: "grabs", label: "Grabs", subtitle: "Download grabs created, per day" },
];

interface AttentionItem {
  key: string;
  text: string;
  href: string;
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function attentionFor(data: DashboardSummary, phrase: string): AttentionItem[] {
  const items: AttentionItem[] = [];
  const failedGrabs = (data.grabs.byState.failed ?? 0) + (data.grabs.byState.stalled ?? 0);
  if (failedGrabs > 0) {
    items.push({
      key: "grab-failed",
      text: `${plural(failedGrabs, "download")} failed or stalled ${phrase}`,
      href: "/downloads",
    });
  }
  if (data.imports.failed > 0 || data.imports.refused > 0) {
    const count = data.imports.failed + data.imports.refused;
    items.push({
      key: "import-failed",
      text: `${plural(count, "import")} failed or was refused ${phrase}`,
      href: "/downloads",
    });
  }
  if (data.logs.errors > 0) {
    items.push({
      key: "log-errors",
      text: `${plural(data.logs.errors, "log error")} ${phrase}`,
      href: "/logs",
    });
  }
  if (data.jobs.failed > 0) {
    items.push({
      key: "job-failed",
      text: `${plural(data.jobs.failed, "job run")} failed ${phrase}`,
      href: SCHEDULED_TASKS_HREF,
    });
  }
  if (data.jobs.jobs.length > 0 && !data.jobs.running) {
    items.push({ key: "jobs-stopped", text: "Scheduled tasks are stopped", href: SCHEDULED_TASKS_HREF });
  }
  return items;
}

function seriesBars(data: DashboardSummary, mode: TrendMode): TrendBar[] {
  return data.series.map((day) => {
    if (mode === "imports") {
      return {
        day: day.day,
        segments: [
          { key: "imports", label: "Imported", value: day.importedBytes, color: "var(--green)" },
        ],
      };
    }
    if (mode === "grabs") {
      return {
        day: day.day,
        segments: [{ key: "grabs", label: "Grabs", value: day.grabs, color: "var(--blue)" }],
      };
    }
    return {
      day: day.day,
      segments: MEDIA_ORDER.map((type) => ({
        key: type,
        label: MEDIA_LABELS[type],
        value: day.decisions[type],
        color: MEDIA_COLORS[type],
      })),
    };
  });
}

function trendSummary(data: DashboardSummary, mode: TrendMode): string {
  if (mode === "imports") {
    const bytes = data.series.reduce((sum, day) => sum + day.importedBytes, 0);
    const imports = data.series.reduce((sum, day) => sum + day.importsCommitted, 0);
    return `${formatBytes(bytes)} across ${plural(imports, "committed import")}`;
  }
  if (mode === "grabs") {
    const grabs = data.series.reduce((sum, day) => sum + day.grabs, 0);
    return `${plural(grabs, "grab")} in 30 days`;
  }
  const totals = { music: 0, movie: 0, tv: 0 };
  for (const day of data.series) {
    for (const type of MEDIA_ORDER) totals[type] += day.decisions[type];
  }
  return `${plural(totals.music + totals.movie + totals.tv, "release")} evaluated in 30 days`;
}

export function Dashboard({ setup }: { setup: ApiState<SetupResponse> }) {
  const [windowKey, setWindowKey] = useState<DashboardWindowKey>("today");
  const [trend, setTrend] = useState<TrendMode>("releases");
  const dashboard = useApi<DashboardSummary>(`/api/dashboard?window=${windowKey}`);
  const recent = useApi<{ events: EventRecord[] }>("/api/events?limit=8");

  const data = dashboard.data;
  const windowInfo = WINDOWS.find((entry) => entry.key === windowKey) ?? TODAY_WINDOW;
  const trendInfo = TREND_MODES.find((entry) => entry.key === trend) ?? RELEASES_TREND;

  function refresh() {
    dashboard.reload();
    recent.reload();
    setup.reload();
  }

  const attention = data === null ? [] : attentionFor(data, windowInfo.phrase);

  return (
    <Shell
      title="Dashboard"
      subtitle="What Freebootarr did and how it is doing"
      actions={
        <button className="button small" type="button" onClick={refresh}>
          Refresh
        </button>
      }
    >
      {setup.data?.firstRun === true && (
        <div className="card" style={{ borderColor: "#1d4b3a", background: "var(--green-dim)" }}>
          <div className="card-body small">
            This install has not been set up yet.{" "}
            <Link href="/setup">Open the setup page</Link> to name the import roots and add a
            client and an indexer.
          </div>
        </div>
      )}

      <div className={styles.toolbar}>
        <div className={styles.toolbarGroup}>
          <ViewSwitcher label="Summary window">
            {WINDOWS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={`tab${windowKey === entry.key ? " active" : ""}`}
                aria-pressed={windowKey === entry.key}
                onClick={() => setWindowKey(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </ViewSwitcher>
          <span className="small muted">
            Totals cover {windowInfo.phrase} · chart covers the last 30 days
          </span>
        </div>
        {data !== null && (
          <span className="small faint">Updated {formatRelative(data.generatedAt)}</span>
        )}
      </div>

      {dashboard.error !== null && <ErrorNote>{dashboard.error}</ErrorNote>}

      {data === null ? (
        dashboard.loading ? <Loading /> : <Empty title="No overview yet" />
      ) : (
        <>
          {attention.length > 0 && (
            <section className={`card ${styles.attention}`} aria-label="Needs attention">
              <div className="card-body">
                <div className="row between">
                  <h2 className="card-title">Needs attention</h2>
                  <span className="small faint">{windowInfo.phrase}</span>
                </div>
                <ul className={styles.attentionList}>
                  {attention.map((item) => (
                    <li key={item.key} className={styles.attentionItem}>
                      <span className={styles.attentionMark} aria-hidden="true" />
                      <Link href={item.href}>{item.text}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}

          <div className={styles.kpis}>
            <Stat
              label="Downloads"
              value={data.grabs.total}
              hint={`${data.imports.committed} imported · ${data.imports.failed} failed`}
            />
            <Stat
              label="Releases evaluated"
              value={data.releases.evaluated}
              hint={`${data.releases.approved} approved · ${data.releases.filtered} filtered`}
            />
            <Stat
              label="Music discovered"
              value={data.media.music.discovered}
              hint={`${data.media.music.wantedTotal} wanted in total`}
              tone={data.media.music.discovered > 0 ? "green" : undefined}
            />
            <Stat
              label="Log issues"
              value={data.logs.errors + data.logs.warnings}
              hint={`${data.logs.errors} errors · ${data.logs.warnings} warnings`}
              tone={data.logs.errors > 0 ? "red" : data.logs.warnings > 0 ? "amber" : undefined}
            />
            <Stat
              label="Imported"
              value={formatBytes(data.imports.bytes)}
              hint={`${plural(data.imports.committed, "import")} · ${plural(data.imports.files, "file")}`}
              tone={data.imports.bytes > 0 ? "green" : undefined}
            />
            <Stat
              label="Library size"
              value={formatBytes(data.library.bytes)}
              hint={`${plural(data.library.items, "item")} · +${data.library.added.items} ${windowInfo.phrase}`}
            />
          </div>

          <Card
            title="Activity"
            subtitle={trendInfo.subtitle}
            actions={
              <ViewSwitcher label="Trend metric">
                {TREND_MODES.map((mode) => (
                  <button
                    key={mode.key}
                    type="button"
                    className={`tab${trend === mode.key ? " active" : ""}`}
                    aria-pressed={trend === mode.key}
                    onClick={() => setTrend(mode.key)}
                  >
                    {mode.label}
                  </button>
                ))}
              </ViewSwitcher>
            }
          >
            <div className={styles.trendTotals}>
              <span className={styles.trendTotalValue}>{trendSummary(data, trend)}</span>
            </div>
            <TrendBars
              bars={seriesBars(data, trend)}
              label={`${trendInfo.label} per day for the last 30 days`}
              emptyText="Nothing recorded in the last 30 days."
              formatValue={trend === "imports" ? (value) => formatBytes(value) : undefined}
            />
            {trend === "releases" && (
              <div className={styles.legend}>
                {MEDIA_ORDER.map((type) => (
                  <span key={type} className={styles.legendItem}>
                    <span
                      className={styles.legendSwatch}
                      style={{ background: MEDIA_COLORS[type] }}
                    />
                    {MEDIA_LABELS[type]}
                  </span>
                ))}
              </div>
            )}
          </Card>

          <div className="grid grid-3">
            {MEDIA_ORDER.map((type) => {
              const summary = data.media[type];
              const wantedStates = Object.entries(summary.wantedByState);
              return (
                <Card
                  key={type}
                  title={MEDIA_LABELS[type]}
                  subtitle={type === "music" ? "Discovery, wanted and owned" : "Wanted and owned"}
                >
                  <div className={styles.metrics}>
                    <div className={styles.metricRow}>
                      <span className="small muted">Releases evaluated</span>
                      <span>
                        <strong>{summary.evaluated}</strong>{" "}
                        <span className="small faint">· {summary.approved} approved</span>
                      </span>
                    </div>
                    <div className={styles.metricRow}>
                      <span className="small muted">Wanted</span>
                      <span>
                        <strong>{summary.discovered}</strong>{" "}
                        <span className="small faint">· {summary.wantedTotal} total</span>
                      </span>
                    </div>
                    <div className={styles.metricRow}>
                      <span className="small muted">Library</span>
                      <span>
                        <strong>{summary.libraryItems}</strong>{" "}
                        <span className="small faint">· {formatBytes(summary.libraryBytes)}</span>
                      </span>
                    </div>
                  </div>
                  {wantedStates.length > 0 && (
                    <div className="chip-row" style={{ marginTop: 10 }}>
                      {wantedStates.map(([state, count]) => (
                        <span className="chip" key={state}>
                          {state} {count}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className={styles.cardLinks}>
                    <Link className="small" href="/discover?view=wanted">
                      Open wanted
                    </Link>
                    <Link className="small" href="/library">
                      Open library
                    </Link>
                  </div>
                </Card>
              );
            })}
          </div>

          <Card
            title="Storage"
            subtitle="Configured folders, what the library manages there and free disk space"
            actions={<Link className="small" href="/storage">Open storage</Link>}
          >
            {data.storage.length === 0 ? (
              <Empty title="No library folder configured">
                Set a library folder in Settings or the setup wizard.
              </Empty>
            ) : (
              <Table label="Mapped folders">
                <thead>
                  <tr>
                    <th>Folder</th>
                    <th>Used for</th>
                    <th className="num">Managed size</th>
                    <th className="num">Items</th>
                    <th>Disk</th>
                    <th>Last scan</th>
                  </tr>
                </thead>
                <tbody>
                  {data.storage.map((root) => (
                    <tr key={`${root.kind}:${root.path}`}>
                      <td className="mono">{root.path}</td>
                      <td>
                        <div className="chip-row">
                          {root.kind === "download" ? (
                            <span className="chip">Downloads</span>
                          ) : (
                            root.mediaTypes.map((type) => (
                              <span className="chip" key={type}>
                                {MEDIA_LABELS[type]}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="num">{root.bytes === null ? "—" : formatBytes(root.bytes)}</td>
                      <td className="num">{root.items === null ? "—" : root.items}</td>
                      <td className="small muted">
                        {root.accessible
                          ? root.freeBytes === null || root.totalBytes === null
                            ? "reachable"
                            : `${formatBytes(root.freeBytes)} free of ${formatBytes(root.totalBytes)}`
                          : "not reachable"}
                      </td>
                      <td className="small muted">
                        {root.lastScanAt === null
                          ? "—"
                          : `${formatRelative(root.lastScanAt)} · ${root.lastScanState ?? "scanned"}${
                              (root.lastScanWarnings ?? 0) > 0
                                ? ` · ${plural(root.lastScanWarnings ?? 0, "warning")}`
                                : ""
                            }`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <Card title="Health" subtitle={`Logs and scheduled jobs ${windowInfo.phrase}`}>
            <div className={styles.healthGrid}>
              <div>
                <div className="row between">
                  <h3 className={styles.subTitle}>Logs</h3>
                  <Link className="small" href="/logs">
                    Open logs
                  </Link>
                </div>
                <div className={styles.healthSummary}>
                  <span className={`badge ${data.logs.errors > 0 ? "rejected" : "neutral"}`}>
                    {plural(data.logs.errors, "error")}
                  </span>
                  <span className={`badge ${data.logs.warnings > 0 ? "deferred" : "neutral"}`}>
                    {plural(data.logs.warnings, "warning")}
                  </span>
                  <span className="small faint">{data.logs.total} entries</span>
                </div>
                {data.logs.modules.length === 0 ? (
                  <div className="small muted">No warnings or errors in this window.</div>
                ) : (
                  <ul className={styles.plainList}>
                    {data.logs.modules.map((entry) => (
                      <li key={entry.module} className={styles.issueRow}>
                        <span className="mono small">{entry.module}</span>
                        <span className="small muted">
                          {entry.errors} errors · {entry.warnings} warnings
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <div className="row between">
                  <h3 className={styles.subTitle}>Scheduled tasks</h3>
                  <Link className="small" href={SCHEDULED_TASKS_HREF}>
                    Open scheduled tasks
                  </Link>
                </div>
                {data.jobs.jobs.length === 0 ? (
                  <div className="small muted">No scheduled jobs.</div>
                ) : (
                  <ul className={styles.plainList}>
                    {data.jobs.jobs.map((job) => (
                      <li key={job.id} className={styles.issueRow}>
                        <span>{job.label}</span>
                        <span className="small muted">
                          {job.lastStatus === null
                            ? "never run"
                            : `${job.lastStatus}${
                                job.lastFinishedAt === null
                                  ? ""
                                  : ` ${formatRelative(job.lastFinishedAt)}`
                              }`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Card>

          <Card
            title="Latest activity"
            subtitle="Newest entries in the record"
            actions={<Link className="small" href="/events">Open events</Link>}
          >
            {recent.error !== null ? (
              <ErrorNote>Recent activity could not be loaded: {recent.error}</ErrorNote>
            ) : recent.data === null ? (
              recent.loading ? (
                <Loading label="Loading recent activity…" />
              ) : (
                <Empty title="Recent activity is unavailable" />
              )
            ) : recent.data.events.length === 0 ? (
              <Empty title="Nothing recorded yet" />
            ) : (
              <ul className={styles.activityList}>
                {recent.data.events.map((event) => (
                  <li key={event.id} className={styles.activityItem}>
                    <span className={styles.activityTime}>{formatRelative(event.at)}</span>
                    <span className="mono small">{event.type}</span>
                    {event.mediaType !== null && (
                      <span className="chip">{MEDIA_LABELS[event.mediaType]}</span>
                    )}
                    {event.subjectId !== null && (
                      <span className="small muted">{event.subjectId}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <div className="small faint">
            Generated {formatDate(data.generatedAt)} · window starts {formatDate(data.window.since)} in{" "}
            {data.window.timezone}
          </div>
        </>
      )}
    </Shell>
  );
}

export default function DashboardPage() {
  const setup = useApi<SetupResponse>("/api/setup");
  return <Dashboard setup={setup} />;
}
