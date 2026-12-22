"use client";

import { useState } from "react";
import Link from "next/link";
import { formatQueueBytes } from "../../lib/bytes";
import { useApi } from "../../lib/useApi";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { Button, Card, Empty, ErrorNote, Loading } from "../ui";
import {
  CLIENT_STATES,
  clientFacets,
  clientStateLabel,
  filterClientItems,
  type ClientQueuePayload,
  type ClientState,
} from "./clientQueueModel";
import { QueueProgress } from "./QueueProgress";
import { queueTargetLabel, type QbitTarget } from "./clientTargets";
import styles from "./downloads.module.css";

const CLIENTS_HREF = "/settings?scope=shared&category=downloads&tab=clients";

function queuePath(targetId: string, query: string, state: string): string {
  const params = new URLSearchParams({ limit: "500" });
  if (query !== "") params.set("q", query);
  if (state !== "") params.set("state", state);
  return `/api/qbit/${encodeURIComponent(targetId)}/queue?${params.toString()}`;
}

interface FilterOption {
  key: string;
  label: string;
  count: number;
}

function FilterSection({
  title,
  allLabel,
  options,
  selected,
  onSelect,
  empty,
}: {
  title: string;
  allLabel?: string | undefined;
  options: readonly FilterOption[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  empty: string;
}) {
  return (
    <div className={styles.filterGroup} role="group" aria-label={title}>
      <h3 className={styles.filterHeading}>{title}</h3>
      {options.length === 0 && allLabel === undefined ? (
        <div className={styles.filterEmpty}>{empty}</div>
      ) : (
        <ul className={styles.filterList}>
          {allLabel !== undefined && (
            <li>
              <button
                type="button"
                className={styles.filterItem}
                aria-pressed={selected === null}
                onClick={() => onSelect(null)}
              >
                {allLabel}
              </button>
            </li>
          )}
          {options.map(({ key, label, count }) => (
            <li key={key}>
              <button
                type="button"
                className={styles.filterItem}
                aria-pressed={selected === key}
                title={label}
                onClick={() => onSelect(selected === key ? null : key)}
              >
                {`${label} (${count})`}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Everything the download client currently holds — downloading, seeding,
 * paused or failed. Live status only; the search and state filter are applied
 * by the client route so large libraries stay usable, while category and tag
 * filters narrow the loaded rows in place.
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
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const debouncedQuery = useDebouncedValue(query.trim(), 250);
  const selected = targets.find(({ id }) => id === selectedId) ?? targets[0] ?? null;
  const queue = useApi<ClientQueuePayload>(
    selected === null ? null : queuePath(selected.id, debouncedQuery, stateFilter),
  );
  const serverItems = queue.data?.items ?? [];
  const items = filterClientItems(serverItems, categoryFilter, tagFilter);
  const facets = clientFacets(serverItems);
  const total = queue.data?.total ?? 0;
  const statusCount = (state: ClientState): number => queue.data?.byState[state] ?? 0;
  const filtered =
    debouncedQuery !== "" || stateFilter !== "" || categoryFilter !== null || tagFilter !== null;
  const localFiltered = categoryFilter !== null || tagFilter !== null;

  function clearLocalFilters(): void {
    setCategoryFilter(null);
    setTagFilter(null);
  }

  function chooseClient(id: string): void {
    setStateFilter("");
    clearLocalFilters();
    onSelect(id);
  }

  function chooseState(key: string | null): void {
    setStateFilter(CLIENT_STATES.find((state) => state === key) ?? "");
  }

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
              onChange={(event) => chooseClient(event.target.value)}
            >
              {targets.map((target) => (
                <option key={target.id} value={target.id}>{queueTargetLabel(target)}</option>
              ))}
            </select>
            <Button small onClick={queue.reload} disabled={queue.loading}>Refresh</Button>
          </div>
        )
      }
      tight
    >
      {targetsError !== null && (
        <div className={styles.emptyPad}><ErrorNote>{targetsError}</ErrorNote></div>
      )}
      {targets.length === 0 ? (
        targetsLoading
          ? <div className={styles.emptyPad}><Loading label="Loading download clients" /></div>
          : (
            <div className={styles.emptyPad}>
              <Empty title="No qBittorrent clients">
                Add one in <Link href={CLIENTS_HREF}>Settings → Downloads & import → Clients</Link>.
              </Empty>
            </div>
          )
      ) : (
        <>
          <div className={styles.workspace}>
            <aside className={styles.filters} aria-label="Torrent filters">
              <FilterSection
                title="Status"
                allLabel={queue.data === null ? "All" : `All (${total})`}
                options={CLIENT_STATES.map((state) => ({
                  key: state,
                  label: clientStateLabel(state),
                  count: statusCount(state),
                }))}
                selected={stateFilter === "" ? null : stateFilter}
                onSelect={chooseState}
                empty=""
              />
              <FilterSection
                title="Categories"
                options={facets.categories.map(({ name, count }) => ({ key: name, label: name, count }))}
                selected={categoryFilter}
                onSelect={setCategoryFilter}
                empty="None"
              />
              <FilterSection
                title="Tags"
                options={facets.tags.map(({ name, count }) => ({ key: name, label: name, count }))}
                selected={tagFilter}
                onSelect={setTagFilter}
                empty="None"
              />
            </aside>
            <section className={styles.main} aria-label="Torrent list">
              <div className={styles.toolbar}>
                <div className={styles.searchWrap}>
                  <input
                    className={styles.searchInput}
                    type="search"
                    placeholder="Filter torrents by title, category, tag or hash"
                    aria-label="Search torrents in the client"
                    value={query}
                    onChange={(event) => onQueryChange(event.target.value)}
                  />
                </div>
                {categoryFilter !== null && (
                  <span className={styles.activeFilter}>
                    {`Category: ${categoryFilter}`}
                    <button type="button" onClick={() => setCategoryFilter(null)}>clear</button>
                  </span>
                )}
                {tagFilter !== null && (
                  <span className={styles.activeFilter}>
                    {`Tag: ${tagFilter}`}
                    <button type="button" onClick={() => setTagFilter(null)}>clear</button>
                  </span>
                )}
                {localFiltered && <Button small onClick={clearLocalFilters}>Clear filters</Button>}
              </div>
              {queue.error !== null && (
                <div className={styles.emptyPad}><ErrorNote>{queue.error}</ErrorNote></div>
              )}
              {queue.loading && queue.data === null ? (
                <div className={styles.emptyPad}><Loading label="Reading the client" /></div>
              ) : queue.data === null ? null : items.length === 0 ? (
                <div className={styles.emptyPad}>
                  <Empty title={filtered ? "No torrents match this filter" : "The client has no torrents"} />
                </div>
              ) : (
                <>
                  <div className={styles.tableWrap} role="region" aria-label="Torrents" tabIndex={0}>
                    <table className={styles.transferTable}>
                      <colgroup>
                        <col className={styles.colFill} />
                        <col className={styles.colSize} />
                        <col className={styles.colProgress} />
                        <col className={styles.colSeeds} />
                        <col className={styles.colPeers} />
                        <col className={styles.colCategory} />
                        <col className={styles.colTags} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th className={styles.num}>Size</th>
                          <th>Progress</th>
                          <th className={styles.num}>Seeds</th>
                          <th className={styles.num}>Peers</th>
                          <th>Category</th>
                          <th>Tags</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((item) => {
                          const tags = (item.tags ?? []).filter((tag) => tag !== item.category);
                          const category = item.category ?? "";
                          const stateLabel = clientStateLabel(item.state);
                          return (
                            <tr key={item.id}>
                              <td className={styles.nameCell}>
                                <div className={styles.nameLine}>
                                  <span
                                    className={styles.stateDot}
                                    data-state={item.state}
                                    role="img"
                                    aria-label={stateLabel}
                                    title={stateLabel}
                                  />
                                  <span className={styles.name} title={item.name}>{item.name}</span>
                                </div>
                                <div className={styles.hash} title={item.id}>{item.id}</div>
                              </td>
                              <td className={styles.num}>{formatQueueBytes(item.sizeBytes)}</td>
                              <td className={styles.progressCell}>
                                <QueueProgress
                                  progress={item.progress}
                                  state={item.state}
                                  label={`${item.name} progress`}
                                />
                              </td>
                              <td className={styles.num}>
                                {item.seeds === null
                                  ? <span className={styles.missing}>—</span>
                                  : <span className={styles.seeds}>{item.seeds}</span>}
                              </td>
                              <td className={styles.num}>
                                {item.peers === null
                                  ? <span className={styles.missing}>—</span>
                                  : <span className={styles.peers}>{item.peers}</span>}
                              </td>
                              <td>
                                {category === ""
                                  ? <span className={styles.missing}>—</span>
                                  : <span className={styles.categoryChip} title={category}>{category}</span>}
                              </td>
                              <td>
                                {tags.length === 0
                                  ? <span className={styles.missing}>—</span>
                                  : (
                                    <div className={styles.tagList}>
                                      {tags.map((tag) => (
                                        <span className={styles.tagChip} key={tag} title={tag}>{tag}</span>
                                      ))}
                                    </div>
                                  )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className={styles.statusBar}>
                    <span className={styles.statusCounts}>
                      <span><strong>{total}</strong> {total === 1 ? "torrent" : "torrents"}</span>
                      {CLIENT_STATES.filter((state) => statusCount(state) > 0).map((state) => (
                        <span key={state}>
                          {clientStateLabel(state)}: <strong>{statusCount(state)}</strong>
                        </span>
                      ))}
                    </span>
                    <span>
                      {filtered
                        ? `Showing ${items.length} of ${queue.data.matched ?? serverItems.length} matching torrents (${queue.data.total} in the client).`
                        : queue.data.total > serverItems.length
                          ? `Showing ${serverItems.length} of ${queue.data.total} torrents.`
                          : `${queue.data.total} ${queue.data.total === 1 ? "torrent" : "torrents"} in the client.`}
                    </span>
                  </div>
                </>
              )}
            </section>
          </div>
          {targets.some(({ legacy }) => legacy) && (
            <p className={styles.statusNote}>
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
