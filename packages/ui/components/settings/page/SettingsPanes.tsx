"use client";

import type { ApiState } from "../../../lib/useApi";
import type { SettingsChange, SettingsResponse } from "../../../lib/types";
import { AuditValue } from "../AuditValue";
import { EventLogPanel } from "../EventLogPanel";
import { RecoveryPanel } from "../RecoveryPanel";
import { Button, Card, Empty, Table, formatDate } from "../../ui";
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
        !view.showingOverview &&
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
