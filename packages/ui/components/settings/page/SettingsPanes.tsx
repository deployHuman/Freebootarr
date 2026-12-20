"use client";

import Link from "next/link";
import type { ApiState } from "../../../lib/useApi";
import type { SettingsChange, SettingsResponse } from "../../../lib/types";
import { SettingsExport } from "../../SettingsExport";
import { AuditValue } from "../AuditValue";
import { EncryptionCard } from "../EncryptionCard";
import { EventLogPanel } from "../EventLogPanel";
import { RecoveryPanel } from "../RecoveryPanel";
import { Button, Card, Empty, Table, formatDate } from "../../ui";
import styles from "../settings.module.css";
import type { SettingsPageView } from "./types";

export function SettingsPanes({
  view,
  settings,
  history,
}: {
  view: SettingsPageView;
  settings: SettingsResponse | null;
  history: ApiState<{ changes: SettingsChange[] }>;
}) {
  return (
    <>
      {view.visible.length === 0 &&
        !view.showingTools &&
        !view.showingRecovery &&
        !view.showingEvents &&
        !view.showingAudit &&
        !view.showingTabbedCategory && (
        <Card title={`${view.scopeLabel} settings`}>
          {view.inScope.length > 0 ? (
            <Empty title={view.query === "" ? "No changed settings" : "Nothing matches"}>
              {view.query === ""
                ? `There are no saved overrides or unsaved edits in ${view.scopeLabel}.`
                : view.changedOnly
                  ? "Try a different search, or turn off Changed only to include defaults."
                  : "Try a different name or key, or switch scopes to search elsewhere."}
            </Empty>
          ) : (
            <Empty
              title={
                view.activeTab === "movie"
                  ? "No movie-specific settings yet"
                  : view.activeTab === "tv"
                    ? "No TV-specific settings yet"
                    : "No settings in this scope"
              }
            >
              Every setting is shared for now; nothing in this scope is separate yet.
            </Empty>
          )}
        </Card>
      )}
      {view.showingTools && (
        <Card title="Settings tools">
          <div className="stack">
            <EncryptionCard />
            <SettingsExport />
            <div className={`${styles.tool} row`}>
              <Link className="button small" href="/setup">Setup wizard</Link>
              <span className="small muted">
                Re-run the startup wizard to add roots, a download client or a site. Your
                settings change only when you save a step.
              </span>
            </div>
            <div className={`${styles.tool} row`}>
              <Link className="button small" href="/events">Delivery status</Link>
              <span className="small muted">
                Check notification delivery or send a test on Events. Configure the webhook
                and its events in the Notifications category.
              </span>
            </div>
          </div>
        </Card>
      )}
      {view.showingRecovery && settings !== null && (
        <Card
          title="Recovery"
          subtitle="Backups kept before disk writes, restore previews, pruning and the recovery action log"
        >
          <RecoveryPanel
            settings={settings.settings}
            onSettingsSaved={view.onSettingsSaved}
          />
        </Card>
      )}
      {view.showingEvents && settings !== null && (
        <Card
          title="Event log"
          subtitle="Retention, expired rows and manual cleanup for the append-only event stream"
        >
          <EventLogPanel
            settings={settings.settings}
            onSettingsSaved={view.onSettingsSaved}
          />
        </Card>
      )}
      {view.showingAudit && settings !== null && (
        <Card
          title="Audit trail"
          subtitle="Every saved change and reset, newest first"
          actions={
            <Button small variant="ghost" onClick={history.reload}>
              Refresh
            </Button>
          }
          tight
        >
          {history.data === null || history.data.changes.length === 0 ? (
            <Empty title="No settings changes yet" />
          ) : (
            <Table label="Settings audit trail">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Key</th>
                  <th>By</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {history.data.changes.map((change) => (
                  <tr key={change.id}>
                    <td className="small nowrap">{formatDate(change.at)}</td>
                    <td className="mono small">{change.key}</td>
                    <td className="mono small">{change.by}</td>
                    <td className="mono small faint"><AuditValue value={change.before} /></td>
                    <td className="mono small"><AuditValue value={change.after} /></td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}
    </>
  );
}
