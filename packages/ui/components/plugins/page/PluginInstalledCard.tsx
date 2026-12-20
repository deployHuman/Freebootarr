"use client";

import type { ApiState } from "../../../lib/useApi";
import type { DiscoveredPlugin } from "../../../lib/types";
import { Badge, Button, Card, Empty, Loading, Table } from "../../ui";
import { grantsSummary, riskTone, type PluginsResponse } from "./pluginModel";
import type { PluginActionsState } from "./usePluginActions";

export function PluginInstalledCard({
  plugins,
  discovered,
  active,
  valid,
  actions,
}: {
  plugins: ApiState<PluginsResponse>;
  discovered: DiscoveredPlugin[];
  active: number;
  valid: number;
  actions: PluginActionsState;
}) {
  const { busy, notices, refusals, forceOpen, act } = actions;

  return (
    <Card
      title="Installed plugins"
      subtitle={
        plugins.data === null
          ? "Reading the plugin folder…"
          : "Every folder found, and what it contains"
      }
      actions={
        <div className="chip-row">
          {plugins.data !== null && (
            <>
              <Badge tone={active > 0 ? "valid" : "neutral"}>{active} active</Badge>
              <Badge tone={valid > 0 ? "valid" : "neutral"}>
                {valid} valid / {discovered.length} found
              </Badge>
            </>
          )}
          <a className="button small" href="#plugin-upload">Upload plugin</a>
        </div>
      }
      tight
    >
      {plugins.data !== null && (
        <div className="small faint" style={{ margin: "10px 12px" }}>
          Plugin folder: <span className="mono">{plugins.data.dir}</span>
        </div>
      )}
      {plugins.loading && discovered.length === 0 ? (
        <Loading />
      ) : discovered.length === 0 ? (
        <Empty title="No plugin folders found">
          Add a plugin with the uploader, or copy its folder into the plugin
          directory. Nothing starts until you press Start in the host panel below.
        </Empty>
      ) : (
        <Table label="Installed plugins">
          <thead>
            <tr>
              <th>Folder</th>
              <th>Status</th>
              <th>Id / version</th>
              <th>Kinds</th>
              <th>Media</th>
              <th>Permissions</th>
              <th>Enabled</th>
              <th>Risk</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {discovered.map((plugin) => {
              const id = plugin.manifest?.id ?? null;
              const findings = id === null ? [] : refusals[id] ?? [];
              return (
                <tr key={plugin.folder}>
                  <td className="mono small">{plugin.folder}</td>
                  <td>
                    <Badge tone={plugin.status}>{plugin.status}</Badge>
                    {plugin.error !== null && (
                      <div className="small" style={{ color: "var(--red)", marginTop: 4 }}>
                        {plugin.error}
                      </div>
                    )}
                  </td>
                  <td className="small">
                    {plugin.manifest === null ? "—" : (
                      <>
                        <div className="mono">{plugin.manifest.id}</div>
                        <div className="faint">v{plugin.manifest.version} · API {plugin.manifest.coreApi}</div>
                      </>
                    )}
                  </td>
                  <td>
                    <div className="chip-row">
                      {(plugin.manifest?.kinds ?? []).map((kind) => (
                        <span className="chip" key={kind}>{kind}</span>
                      ))}
                    </div>
                  </td>
                  <td className="small muted">
                    {plugin.manifest?.mediaTypes.join(", ") || "—"}
                  </td>
                  <td className="small muted">{grantsSummary(plugin.grants)}</td>
                  <td>
                    <Badge
                      tone={plugin.installed ? (plugin.enabled ? "valid" : "neutral") : "planned"}
                    >
                      {plugin.installed
                        ? plugin.enabled
                          ? "active"
                          : "inactive"
                        : "not installed"}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={riskTone(plugin.risk)}>{plugin.risk ?? "unknown"}</Badge>
                    {plugin.blocking && (
                      <div className="small" style={{ color: "var(--red)", marginTop: 4 }}>
                        blocking
                      </div>
                    )}
                    {plugin.modified && (
                      <div className="small" style={{ color: "var(--amber)", marginTop: 4 }}>
                        modified · re-activate
                      </div>
                    )}
                  </td>
                  <td>
                    {id === null || !plugin.installed ? (
                      <span className="small muted">
                        {id === null ? "—" : "upload or install this folder"}
                      </span>
                    ) : (
                      <div className="chip-row">
                        {plugin.enabled ? (
                          <Button
                            small
                            onClick={() => void act(id, "deactivate")}
                            disabled={busy === id}
                          >
                            Deactivate
                          </Button>
                        ) : (
                          <Button
                            small
                            variant="primary"
                            onClick={() => void act(id, "activate")}
                            disabled={busy === id}
                          >
                            Activate
                          </Button>
                        )}
                        <Button
                          small
                          variant="danger"
                          onClick={() => void act(id, "remove")}
                          disabled={busy === id}
                        >
                          Delete
                        </Button>
                        {forceOpen[id] === true && (
                          <Button
                            small
                            variant="danger"
                            onClick={() => void act(id, "force-remove")}
                            disabled={busy === id}
                          >
                            Force delete
                          </Button>
                        )}
                      </div>
                    )}
                    {id !== null && notices[id] !== undefined && notices[id] !== "" && (
                      <div className="small" style={{ marginTop: 6 }}>
                        {notices[id]}
                      </div>
                    )}
                    {findings.length > 0 && (
                      <ul
                        className="small"
                        style={{ color: "var(--red)", margin: "6px 0 0 16px", padding: 0 }}
                      >
                        {findings.map((finding) => (
                          <li key={`${finding.id}-${finding.title}`}>{finding.title}</li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
