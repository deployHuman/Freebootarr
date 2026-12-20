"use client";

import { Fragment } from "react";
import { Badge, Button, formatDate } from "../../ui";
import type { IntegrationInstanceView, MediaPlaylistsSyncReport } from "../../../lib/types";
import { tenantSentence } from "./provider-servers-model";
import type { ServersTabModel } from "./provider-servers-state";

export function ServersTabInstanceRow({
  instance,
  model,
}: {
  instance: IntegrationInstanceView;
  model: ServersTabModel;
}) {
  const {
    actionsFor,
    busy,
    checkTenant,
    edit,
    implementationOf,
    kindLabel,
    playlistPreviews,
    refreshLibrary,
    remove,
    results,
    setActionsFor,
    syncPlaylists,
    tenants,
    test,
    toggle,
  } = model;
  const result = results[instance.id];
  const tenant = tenants[instance.id];
  const implementation = implementationOf(instance.kind);
  const usable = implementation?.available === true;
  const stored = instance.source === "stored";
  const hasMore = usable || stored;
  const moreOpen = actionsFor === instance.id;

  return (
    <Fragment>
                      <tr>
                        <td>
                          <div>{instance.name}</div>
                          <div className="mono small faint">{instance.baseUrl}</div>
                          <div className="small faint">
                            {kindLabel(instance.kind)} · added{" "}
                            {formatDate(instance.createdAt)} by {instance.createdBy}
                            {instance.available === false && (
                              <> · <span className="faint">no adapter in this build</span></>
                            )}
                          </div>
                          {result !== undefined && (
                            <div
                              className="small"
                              style={{ color: result.ok ? "var(--green)" : "var(--red)" }}
                            >
                              {result.ok
                                ? "connection ok"
                                : `${result.error?.kind ?? "unavailable"}: ${
                                    result.error?.message ?? "failed"
                                  }`}
                            </div>
                          )}
                          {tenant !== undefined && (
                            <div
                              className="small"
                              style={{
                                marginTop: 4,
                                color: tenant.verdict === "uses" ? "var(--amber)" : "var(--muted)",
                              }}
                            >
                              {tenantSentence(tenant)}
                            </div>
                          )}
                          {playlistPreviews[instance.id] !== undefined && (() => {
                            const preview = playlistPreviews[instance.id] as MediaPlaylistsSyncReport;
                            const integration = preview.integrations[0];
                            const items = integration?.playlists ?? [];
                            const changes = items.filter((item) =>
                              item.action === "create" || item.action === "update" || item.action === "delete",
                            );
                            return (
                              <div className="small" style={{ marginTop: 4 }}>
                                <div className="faint">
                                  Playlist preview: {changes.length} change
                                  {changes.length === 1 ? "" : "s"}
                                  {preview.enabled ? "" : " · playlists.enabled is off"}
                                  {integration?.message === null || integration?.message === undefined
                                    ? ""
                                    : ` · ${integration.message}`}
                                </div>
                                {items.map((item) => (
                                  <div key={`${item.kind}:${item.period}`} className="faint">
                                    {item.name}: {item.action}
                                    {item.addCount + item.removeCount > 0
                                      ? ` (+${item.addCount}/−${item.removeCount}, ${item.desiredCount} tracks)`
                                      : ""}
                                    {item.pendingAlbums > 0
                                      ? ` · ${item.pendingAlbums} album(s) pending`
                                      : ""}
                                  </div>
                                ))}
                                {preview.enabled && changes.length > 0 && (
                                  <div style={{ marginTop: 4 }}>
                                    <Button
                                      small
                                      onClick={() => void syncPlaylists(instance, true)}
                                      disabled={busy !== null}
                                    >
                                      {busy === `playlists:${instance.id}`
                                        ? "Applying…"
                                        : "Apply playlist sync"}
                                    </Button>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td>
                          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                            <Badge tone={instance.source === "env" ? "neutral" : "ready"}>
                              {instance.source}
                            </Badge>
                            <Badge tone={instance.hasApiKey ? "ready" : "deferred"}>
                              {instance.hasApiKey ? "key set" : "key missing"}
                            </Badge>
                            <Badge tone={instance.enabled ? "ready" : "planned"}>
                              {instance.enabled ? "enabled" : "disabled"}
                            </Badge>
                          </div>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                            {usable && (
                              <Button small onClick={() => void test(instance)} disabled={busy !== null}>
                                {busy === `test:${instance.id}` ? "Testing…" : "Test"}
                              </Button>
                            )}
                            {stored && (
                              <Button small variant="ghost" onClick={() => edit(instance)} disabled={busy !== null}>
                                Edit
                              </Button>
                            )}
                            {hasMore && (
                              <Button
                                small
                                variant="ghost"
                                ariaExpanded={moreOpen}
                                ariaControls={`instance-more-${encodeURIComponent(instance.id)}`}
                                ariaLabel={
                                  moreOpen
                                    ? `Close actions for ${instance.name}`
                                    : `More actions for ${instance.name}`
                                }
                                onClick={() =>
                                  setActionsFor((current) =>
                                    current === instance.id ? null : instance.id,
                                  )
                                }
                                disabled={busy !== null}
                              >
                                {moreOpen ? "Close" : "More"}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {moreOpen && (
                        <tr id={`instance-more-${encodeURIComponent(instance.id)}`}>
                          <td colSpan={3} style={{ paddingTop: 0 }}>
                            <div
                              className="row"
                              role="group"
                              aria-label={`More actions for ${instance.name}`}
                              style={{ flexWrap: "wrap", gap: 6 }}
                            >
                              {usable && (
                                <Button
                                  small
                                  onClick={() => {
                                    setActionsFor(null);
                                    void checkTenant(instance);
                                  }}
                                  disabled={busy !== null}
                                  title="Whether this server also queries MusicBrainz, which shares the rate limit"
                                >
                                  {busy === `tenant:${instance.id}` ? "Checking…" : "Check MusicBrainz"}
                                </Button>
                              )}
                              {usable && implementation?.capabilities.playlists === true && (
                                <Button
                                  small
                                  onClick={() => {
                                    setActionsFor(null);
                                    void syncPlaylists(instance, false);
                                  }}
                                  disabled={busy !== null}
                                >
                                  {busy === `playlists:${instance.id}`
                                    ? "Previewing…"
                                    : "Preview playlists"}
                                </Button>
                              )}
                              {usable && implementation?.capabilities.refresh === true && (
                                <Button
                                  small
                                  onClick={() => {
                                    setActionsFor(null);
                                    void refreshLibrary(instance);
                                  }}
                                  disabled={busy !== null}
                                >
                                  Refresh
                                </Button>
                              )}
                              {stored && (
                                <Button
                                  small
                                  variant="ghost"
                                  onClick={() => {
                                    setActionsFor(null);
                                    void toggle(instance);
                                  }}
                                  disabled={busy !== null}
                                >
                                  {instance.enabled ? "Disable" : "Enable"}
                                </Button>
                              )}
                              {stored && (
                                <Button
                                  small
                                  variant="danger"
                                  onClick={() => {
                                    setActionsFor(null);
                                    void remove(instance);
                                  }}
                                  disabled={busy !== null}
                                >
                                  Delete
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
    </Fragment>
  );
}
