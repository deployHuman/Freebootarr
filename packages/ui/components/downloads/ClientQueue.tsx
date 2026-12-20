"use client";

import { useState } from "react";
import Link from "next/link";
import { formatQueueBytes } from "../../lib/bytes";
import { useApi } from "../../lib/useApi";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { Badge, Button, Card, Empty, ErrorNote, Loading } from "../ui";
import {
  CLIENT_STATES,
  CLIENT_STATE_TONES,
  clientStateLabel,
  percent,
  type ClientQueuePayload,
  type ClientState,
} from "./clientQueueModel";
import { queueTargetLabel, type QbitTarget } from "./clientTargets";

const CLIENTS_HREF = "/settings?scope=shared&category=downloads&tab=clients";

function queuePath(targetId: string, query: string, state: string): string {
  const params = new URLSearchParams({ limit: "500" });
  if (query !== "") params.set("q", query);
  if (state !== "") params.set("state", state);
  return `/api/qbit/${encodeURIComponent(targetId)}/queue?${params.toString()}`;
}

/**
 * Everything the download client currently holds — downloading, seeding,
 * paused or failed. Live status only; the search and state filter are applied
 * by the client route so large libraries stay usable.
 */
export function ClientQueue({
  targets,
  targetsLoading,
  targetsError,
  selectedId,
  query,
  onQueryChange,
  onSelect,
}: {
  targets: readonly QbitTarget[];
  targetsLoading: boolean;
  targetsError: string | null;
  selectedId: string | null;
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (id: string) => void;
}) {
  const [stateFilter, setStateFilter] = useState<"" | ClientState>("");
  const debouncedQuery = useDebouncedValue(query.trim(), 250);
  const selected = targets.find(({ id }) => id === selectedId) ?? targets[0] ?? null;
  const queue = useApi<ClientQueuePayload>(
    selected === null ? null : queuePath(selected.id, debouncedQuery, stateFilter),
  );
  const counts =
    queue.data === null
      ? []
      : CLIENT_STATES.map((state): [ClientState, number] => [state, queue.data?.byState[state] ?? 0])
          .filter(([, count]) => count > 0);
  const filtered = debouncedQuery !== "" || stateFilter !== "";

  return (
    <Card
      title="In client"
      subtitle={
        selected === null
          ? "Every torrent in your download client — downloading, seeding and finished"
          : `${selected.name} — every torrent, including finished and seeding`
      }
      actions={
        targets.length === 0 ? undefined : (
          <div className="row">
            <label className="visually-hidden" htmlFor="client-queue-select">qBittorrent client</label>
            <select
              id="client-queue-select"
              className="input input-inline"
              value={selected?.id ?? ""}
              onChange={(event) => onSelect(event.target.value)}
            >
              {targets.map((target) => (
                <option key={target.id} value={target.id}>{queueTargetLabel(target)}</option>
              ))}
            </select>
            <Button small onClick={queue.reload} disabled={queue.loading}>Refresh</Button>
          </div>
        )
      }
    >
      {targetsError !== null && <ErrorNote>{targetsError}</ErrorNote>}
      {targets.length === 0 ? (
        targetsLoading
          ? <Loading label="Loading download clients" />
          : (
            <Empty title="No qBittorrent clients">
              Add one in <Link href={CLIENTS_HREF}>Settings → Downloads → Clients</Link>.
            </Empty>
          )
      ) : (
        <>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="field" style={{ flex: "1 1 240px", margin: 0 }}>
              <span className="field-label">Search torrents</span>
              <input
                className="input"
                type="search"
                placeholder="Title, category, tag or hash"
                aria-label="Search torrents in the client"
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
              />
            </label>
            <label className="field" style={{ margin: 0 }}>
              <span className="field-label">State</span>
              <select
                className="select"
                aria-label="Filter by state"
                value={stateFilter}
                onChange={(event) => setStateFilter(event.target.value as "" | ClientState)}
              >
                <option value="">All states</option>
                {CLIENT_STATES.map((state) => (
                  <option key={state} value={state}>{clientStateLabel(state)}</option>
                ))}
              </select>
            </label>
          </div>
          {queue.loading && queue.data === null && <Loading label="Reading the client" />}
          {queue.error !== null && <ErrorNote>{queue.error}</ErrorNote>}
          {queue.data !== null && (
            <>
              {counts.length > 0 && (
                <div className="chip-row">
                  {counts.map(([state, count]) => (
                    <span className="chip" key={state} title={clientStateLabel(state)}>
                      {state} · {count}
                    </span>
                  ))}
                </div>
              )}
              {queue.data.items.length === 0 ? (
                <Empty
                  title={filtered ? "No torrents match this filter" : "The client has no torrents"}
                />
              ) : (
                <div className="table-scroll" role="region" aria-label="Torrents" tabIndex={0}>
                  <table className="table queue-table">
                    <thead>
                      <tr>
                        <th>Torrent</th>
                        <th>Category</th>
                        <th>Tags</th>
                        <th>State</th>
                        <th>Progress</th>
                        <th className="num">Size</th>
                        <th className="num">Seeds / peers</th>
                      </tr>
                    </thead>
                    <tbody>
                      {queue.data.items.map((item) => {
                        const tags = (item.tags ?? []).filter((tag) => tag !== item.category);
                        return (
                          <tr key={item.id}>
                            <td>
                              <div className="queue-name" title={item.name}>{item.name}</div>
                              <div className="mono small faint">{item.id}</div>
                            </td>
                            <td>
                              {item.category === null || item.category === undefined || item.category === "" ? (
                                <span className="faint">—</span>
                              ) : (
                                <span className="chip">{item.category}</span>
                              )}
                            </td>
                            <td>
                              {tags.length === 0 ? (
                                <span className="faint">—</span>
                              ) : (
                                <div className="chip-row">
                                  {tags.map((tag) => <span className="chip" key={tag}>{tag}</span>)}
                                </div>
                              )}
                            </td>
                            <td>
                              <span title={clientStateLabel(item.state)}>
                                <Badge tone={CLIENT_STATE_TONES[item.state]}>{item.state}</Badge>
                              </span>
                            </td>
                            <td>
                              <div className="queue-progress">
                                <div className="bar">
                                  <span style={{ width: `${percent(item.progress)}%` }} />
                                </div>
                                <span className="small num">{percent(item.progress)}%</span>
                              </div>
                            </td>
                            <td className="num">{formatQueueBytes(item.sizeBytes)}</td>
                            <td className="num">{item.seeds ?? "—"} / {item.peers ?? "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="small muted" style={{ marginTop: 10 }}>
                {filtered
                  ? `Showing ${queue.data.items.length} of ${queue.data.matched ?? queue.data.items.length} matching torrents (${queue.data.total} in the client).`
                  : queue.data.total > queue.data.items.length
                    ? `Showing ${queue.data.items.length} of ${queue.data.total} torrents.`
                    : `${queue.data.total} ${queue.data.total === 1 ? "torrent" : "torrents"} in the client.`}
              </p>
            </>
          )}
          {targets.some(({ legacy }) => legacy) && (
            <p className="small muted" style={{ marginTop: 10 }}>
              Legacy integrations can still be inspected, but are not eligible for new grabs. To use one for
              downloads, <Link href={`${CLIENTS_HREF}#configure-clients`}>add it as a download client</Link>.
              Existing records are not merged or removed.
            </p>
          )}
        </>
      )}
    </Card>
  );
}
