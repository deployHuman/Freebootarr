"use client";

/**
 * Settings → Event log: the event-stream retention window, what is eligible
 * now and the previewed manual cleanup dialog.
 *
 * The prune is a preview first and an apply second. A full wipe requires the
 * typed phrase; decisions are never pruned, and one events.pruned record is
 * left behind so the log explains what the cleanup did.
 */

import { useState } from "react";
import { EVENT_TYPE, SETTING_KEY, eventClassLabel, formatEventCount } from "../../lib/events";
import { invalidateApi, useApi } from "../../lib/useApi";
import type {
  EventPruneResponse,
  EventRetentionStats,
  SettingsDescription,
} from "../../lib/types";
import { Button, Empty, ErrorNote, Loading, Table, formatDate } from "../ui";
import { EventCleanupDialog } from "./EventCleanupDialog";
import { RetentionField } from "./RetentionField";
import styles from "./settings.module.css";

const CLEANUP_PATH = "/api/events/cleanup";
const RETENTION_KEY = SETTING_KEY.eventsRetentionDays;
const SERVICE_PATHS = [CLEANUP_PATH, "/api/events", "/api/overview", "/api/settings/history"];

export function EventLogPanel({
  settings,
  onSettingsSaved,
}: {
  /** The raw `/api/settings` rows, including hidden leaves such as retention. */
  readonly settings: readonly SettingsDescription[];
  /** Called after a retention save or reset so the page refreshes its settings rows. */
  readonly onSettingsSaved: (settings?: readonly SettingsDescription[]) => void;
}) {
  const stats = useApi<EventRetentionStats>(CLEANUP_PATH);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  function cleanupApplied(result: EventPruneResponse): void {
    setDialogOpen(false);
    setMessage(
      `Deleted ${formatEventCount(result.deleted)}; ${result.remaining} remain` +
        (result.markerEventId === null
          ? "."
          : ` (one ${EVENT_TYPE.eventPruned} record kept).`),
    );
    invalidateApi(...SERVICE_PATHS);
  }

  const expiredByClass = new Map(
    (stats.data?.expiredByClass ?? []).map((entry) => [entry.eventClass, entry.count]),
  );
  const rows = stats.data?.byClass ?? [];
  const summary =
    stats.data === null
      ? "Reading the event log…"
      : stats.data.retentionDays === 0
        ? `${formatEventCount(stats.data.total)} · retention is off (${RETENTION_KEY} = 0)`
        : `${formatEventCount(stats.data.total)} · ${stats.data.expired} older than ${stats.data.retentionDays} days`;

  return (
    <div className="stack">
      <section className={`stack ${styles.recoverySection}`} aria-label="Event log retention">
        <h3 className="card-title">Retention</h3>
        <RetentionField
          settings={settings}
          settingKey={RETENTION_KEY}
          label="Event retention"
          noun="event retention"
          note="edited on Settings → Event log"
          reloadPath={CLEANUP_PATH}
          missingMessage="This server does not publish the event retention setting."
          onSettingsSaved={onSettingsSaved}
          onMessage={setMessage}
          onError={setError}
        />
        <p className="small muted">
          The weekly <strong>Event retention</strong> job removes events older than this window.
          Decisions are never pruned; <code>0</code> keeps every event until you clean up by hand.
        </p>
      </section>

      {message !== null && (
        <div className={`${styles.success} card`} role="status">
          <div className="card-body small">{message}</div>
        </div>
      )}
      {error !== null && <ErrorNote>{error}</ErrorNote>}

      <section className={`stack ${styles.recoverySection}`} aria-label="Event log cleanup">
        <div className="toolbar" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h3 className="card-title">Stored events</h3>
            <div className="card-sub">{summary}</div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Button small variant="ghost" onClick={() => stats.reload()} disabled={stats.loading}>
              Refresh
            </Button>
            <Button
              small
              variant="primary"
              onClick={() => setDialogOpen(true)}
              disabled={stats.data === null || stats.loading}
            >
              Clean up events…
            </Button>
          </div>
        </div>

        {stats.data === null ? (
          stats.loading ? (
            <Loading label="Reading the event log" />
          ) : (
            <ErrorNote>{stats.error ?? "The event log is unavailable."}</ErrorNote>
          )
        ) : (
          <>
            <div className={`${styles.provenance} small faint`}>
              <span>Oldest: {formatDate(stats.data.oldestAt)}</span>
              <span>Newest: {formatDate(stats.data.newestAt)}</span>
              {stats.data.cutoff !== null && (
                <span>
                  Cut-off: <code>{stats.data.cutoff}</code>
                </span>
              )}
            </div>
            {rows.length === 0 ? (
              <Empty title="No events yet" />
            ) : (
              <Table label="Events by class">
                <thead>
                  <tr>
                    <th>Class</th>
                    <th>Events</th>
                    <th>Older than retention</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((entry) => (
                    <tr key={entry.eventClass}>
                      <td className="small">{eventClassLabel(entry.eventClass)}</td>
                      <td className="small nowrap">{entry.count}</td>
                      <td className="small nowrap">{expiredByClass.get(entry.eventClass) ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </>
        )}
        <p className="small muted">
          A cleanup removes rows from the event stream only. Decisions, wanted items, grabs,
          imports and the library ledger are separate tables and stay. Every applied cleanup that
          deletes rows records one <code>{EVENT_TYPE.eventPruned}</code> event.
        </p>
      </section>

      {dialogOpen && (
        <EventCleanupDialog
          retentionDays={stats.data?.retentionDays ?? null}
          onClose={() => setDialogOpen(false)}
          onApplied={cleanupApplied}
        />
      )}
    </div>
  );
}
