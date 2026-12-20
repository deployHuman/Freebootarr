"use client";

import type { ApiState } from "../../../lib/useApi";
import type { PluginHostListResponse, PluginHostStatus } from "../../../lib/types";
import { Badge, Button, Card, Empty, ErrorNote, Loading, Table } from "../../ui";
import { hostTone, registrationLabel, type PluginHostRow } from "./pluginModel";
import type { PluginHostActionsState } from "./usePluginHostActions";

export function PluginHostCard({
  hostStatus,
  hostStatuses,
  hostRows,
  ready,
  hostActions,
}: {
  hostStatus: ApiState<PluginHostListResponse>;
  hostStatuses: PluginHostStatus[];
  hostRows: PluginHostRow[];
  ready: number;
  hostActions: PluginHostActionsState;
}) {
  const { hostBusy, hostNotices, hostAction } = hostActions;

  return (
    <Card
      title="Plugin host"
      subtitle="Start and stop each plugin and see how it is doing"
      actions={
        <div className="chip-row">
          <Badge tone={ready > 0 ? "valid" : "neutral"}>{ready} ready</Badge>
          <Button small onClick={() => hostStatus.reload()} disabled={hostStatus.loading}>
            Refresh
          </Button>
        </div>
      }
      tight
    >
      {hostStatus.error !== null && <ErrorNote>{hostStatus.error}</ErrorNote>}

      {hostStatus.loading && hostRows.length === 0 ? (
        <Loading label="Reading host status" />
      ) : hostRows.length === 0 ? (
        <Empty title="No plugins are installed">
          Install one above. Nothing starts on install or activation; press Start
          when you want it running.
        </Empty>
      ) : (
        <>
          {hostStatuses.length === 0 && (
            <div className="small muted" style={{ margin: "10px 12px" }}>
              Nothing is running yet. Press Start on a row when you need it.
            </div>
          )}
          <Table label="Plugin host processes">
            <thead>
              <tr>
                <th>Plugin</th>
                <th>State</th>
                <th>Code / reason</th>
                <th>Restarts</th>
                <th>What it adds</th>
                <th>Controls</th>
              </tr>
            </thead>
            <tbody>
              {hostRows.map(({ id, status, plugin }) => {
                const state = status?.state ?? "stopped";
                const canStart =
                  plugin !== null &&
                  plugin.enabled &&
                  state !== "ready" &&
                  state !== "starting";
                const canStop =
                  state === "ready" ||
                  state === "starting" ||
                  state === "crashed" ||
                  state === "refused";
                return (
                  <tr key={id}>
                    <td className="mono small">
                      {id}
                      {plugin === null && (
                        <div className="faint">
                          not installed; its last state is kept until the server restarts
                        </div>
                      )}
                    </td>
                    <td>
                      <Badge tone={hostTone(status?.state ?? null)}>{state}</Badge>
                    </td>
                    <td className="small">
                      {status?.code === null || status?.code === undefined ? (
                        <span className="muted">—</span>
                      ) : (
                        <span className="mono">{status.code}</span>
                      )}
                      {status?.reason !== null && status?.reason !== undefined && (
                        <div className="faint" style={{ marginTop: 4 }}>
                          {status.reason}
                        </div>
                      )}
                    </td>
                    <td className="small muted">{status?.restarts ?? 0}</td>
                    <td className="small muted">
                      {status === null || status.registrations.length === 0
                        ? "—"
                        : status.registrations.map(registrationLabel).join(", ")}
                    </td>
                    <td>
                      <div className="chip-row">
                        {plugin !== null && (
                          <Button
                            small
                            variant="primary"
                            onClick={() => void hostAction(id, "run")}
                            disabled={hostBusy === id || !canStart}
                            title={plugin.enabled ? undefined : "Activate the plugin first"}
                          >
                            Start
                          </Button>
                        )}
                        {canStop && (
                          <Button
                            small
                            onClick={() => void hostAction(id, "stop")}
                            disabled={hostBusy === id}
                          >
                            Stop
                          </Button>
                        )}
                        {plugin === null && !canStop && (
                          <span className="small muted">—</span>
                        )}
                      </div>
                      {plugin !== null && !plugin.enabled && (
                        <div className="faint" style={{ marginTop: 4 }}>
                          inactive; activate it first
                        </div>
                      )}
                      {hostNotices[id] !== undefined && hostNotices[id] !== "" && (
                        <div className="small" style={{ marginTop: 6 }}>
                          {hostNotices[id]}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </>
      )}

      <div className="divider" />
      <div className="small muted">
        A plugin must be active before it can start, and must be activated again if
        its files change. One crash restarts it; a second crash switches it off
        until you activate it again. If Start is refused, the reason and its code
        appear in the row.
      </div>
    </Card>
  );
}
