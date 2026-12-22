"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { api } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import { formatQueueBytes } from "../../lib/bytes";
import { Shell } from "../../components/Shell";
import { ClientQueue } from "../../components/downloads/ClientQueue";
import { QueueProgress } from "../../components/downloads/QueueProgress";
import downloadsStyles from "../../components/downloads/downloads.module.css";
import {
  qbitTargets,
  targetMatchesClientId,
  type IntegrationsPayload,
  type QbitTarget,
} from "../../components/downloads/clientTargets";
import {
  CLIENT_STATE,
  clientStateLabel,
  matchesTokens,
  sameTorrentId,
  searchTokens,
  type ClientItemWithSource,
} from "../../components/downloads/clientQueueModel";
import { useAllClientItems } from "../../components/downloads/useAllClientItems";
import {
  DOWNLOAD_STATE_GROUP,
  DOWNLOAD_STATE_GROUP_KEY,
  DOWNLOAD_STATE_GROUP_LABELS,
  DOWNLOAD_STATE_TONE,
  SEND_INTENT_STATE_TONE,
  type DownloadStateGroup,
} from "../../lib/downloadStates";
import { endReasonText } from "../../lib/grab-feedback";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Loading,
  PageIntro,
  ViewSwitcher,
  formatDate,
} from "../../components/ui";
import type {
  DownloadAttempt,
  DownloadDetailResponse,
  DownloadState,
  DownloadsHistoryResponse,
  DownloadsQueueResponse,
  FeaturesResponse,
  GrabView,
  HistoryGrabView,
  ProvidersResponse,
} from "../../lib/types";
import { pageSizes } from "../../lib/page-sizes";
import { libraryTitleHref } from "../../lib/title-links";

const DOWNLOAD_VIEW = { all: "downloads", clients: "clients" } as const;
type DownloadView = (typeof DOWNLOAD_VIEW)[keyof typeof DOWNLOAD_VIEW];
type StateGroup = "" | DownloadStateGroup;

const URL_PARAM = { view: "view", client: "client", query: "q" } as const;

function formatAge(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function stateGroup(state: DownloadState): DownloadStateGroup {
  return DOWNLOAD_STATE_GROUP[state];
}

function clientNameOf(clientId: string | null, targets: readonly QbitTarget[]): string {
  if (clientId === null || clientId === "") return "none";
  const target = targets.find((candidate) => targetMatchesClientId(candidate, clientId));
  return target?.name ?? clientId;
}

interface DownloadRow {
  grab: GrabView | HistoryGrabView;
  chain: DownloadAttempt[];
  clientItem: ClientItemWithSource | null;
}

function titleOf(row: DownloadRow): string {
  const title = row.grab.title?.trim();
  if (title !== undefined && title !== "") return title;
  if (row.clientItem !== null) return row.clientItem.name;
  return row.grab.releaseId;
}

function matchesQuery(row: DownloadRow, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const clientItem = row.clientItem;
  return matchesTokens([
    titleOf(row),
    row.grab.id,
    row.grab.releaseId,
    row.grab.clientId ?? "",
    row.grab.clientItemId ?? "",
    row.grab.state,
    row.grab.endReason ?? "",
    row.grab.endReasonLabel ?? "",
    clientItem?.name ?? "",
    clientItem?.category ?? "",
    ...(clientItem?.tags ?? []),
  ].join(" "), tokens);
}

function AttemptChain({ chain }: { chain: DownloadAttempt[] }) {
  if (chain.length === 0) {
    return <span className="small faint">No send attempt recorded.</span>;
  }
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
      {chain.map((attempt, index) => {
        const previous = index === 0 ? undefined : chain[index - 1];
        const failedOver = previous !== undefined && previous.clientId !== attempt.clientId;
        return (
          <li key={attempt.intentId} className="small" style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
            <span className="mono faint">#{index + 1}</span>
            <span className="mono">{attempt.clientId}</span>
            <Badge tone={SEND_INTENT_STATE_TONE[attempt.state]}>
              {attempt.state}
            </Badge>
            {failedOver && <Badge tone="neutral">failover</Badge>}
            {attempt.current && <span className="faint">current</span>}
            <span className="faint">
              {attempt.waitedMs === null
                ? "not proven yet"
                : `resolved in ${formatAge(attempt.waitedMs)}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function readUrl(): { view: DownloadView; client: string | null; query: string } {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get(URL_PARAM.view);
  return {
    view: raw === DOWNLOAD_VIEW.clients ? DOWNLOAD_VIEW.clients : DOWNLOAD_VIEW.all,
    client: params.get(URL_PARAM.client),
    query: params.get(URL_PARAM.query) ?? "",
  };
}

export default function DownloadsPage() {
  const [tab, setTab] = useState<DownloadView>(DOWNLOAD_VIEW.all);
  const [clientId, setClientId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<StateGroup>("");
  const [historyLimit, setHistoryLimit] = useState(100);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [fetchedChains, setFetchedChains] = useState<Record<string, DownloadAttempt[]>>({});

  useEffect(() => {
    const sync = () => {
      const next = readUrl();
      setTab(next.view);
      setClientId(next.client);
      setQuery(next.query);
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  const writeUrl = useCallback((
    nextTab: DownloadView,
    nextClient: string | null,
    nextQuery: string,
    replace = false,
  ): void => {
    const params = new URLSearchParams();
    if (nextTab !== DOWNLOAD_VIEW.all) params.set(URL_PARAM.view, nextTab);
    if (nextTab === DOWNLOAD_VIEW.clients && nextClient !== null && nextClient !== "") {
      params.set(URL_PARAM.client, nextClient);
    }
    if (nextQuery.trim() !== "") params.set(URL_PARAM.query, nextQuery.trim());
    const search = params.toString();
    const href = `${window.location.pathname}${search === "" ? "" : `?${search}`}`;
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
  }, []);

  function show(next: DownloadView, client: string | null | undefined = undefined, replace = false): void {
    const chosen = client === undefined ? clientId : client;
    setTab(next);
    setClientId(chosen);
    writeUrl(next, chosen, query, replace);
  }

  function changeQuery(next: string): void {
    setQuery(next);
    writeUrl(tab, clientId, next, true);
  }

  const features = useApi<FeaturesResponse>("/api/features");
  const historyLimitOptions = pageSizes(features.data?.limits?.maxLimit, 50);
  const queue = useApi<DownloadsQueueResponse>("/api/downloads/queue");
  const history = useApi<DownloadsHistoryResponse>(`/api/downloads/history?limit=${historyLimit}`);
  const providers = useApi<ProvidersResponse>("/api/providers?kind=download-client");
  const integrations = useApi<IntegrationsPayload>("/api/integrations");
  const targetsError = providers.error ?? integrations.error;
  const targets = useMemo(
    () => qbitTargets(providers.data?.providers ?? [], integrations.data?.instances ?? []),
    [providers.data, integrations.data],
  );
  const clientData = useAllClientItems(tab === DOWNLOAD_VIEW.all ? targets : []);
  const lookupId = /^grab-/.test(query.trim()) ? query.trim() : null;
  const detail = useApi<DownloadDetailResponse>(
    lookupId === null ? null : `/api/downloads/${encodeURIComponent(lookupId)}`,
  );

  function matchClientItem(
    grab: GrabView,
    chain: readonly DownloadAttempt[],
  ): ClientItemWithSource | null {
    if (grab.clientItemId !== null) {
      const direct = clientData.items.find((item) => sameTorrentId(item.id, grab.clientItemId));
      if (direct !== undefined) return direct;
    }
    // A refused duplicate never records a client item id, but the send
    // intent's expected hash is proof the client already held this torrent.
    for (const attempt of chain) {
      if (attempt.expectedId === null) continue;
      const held = clientData.items.find((item) => sameTorrentId(item.id, attempt.expectedId));
      if (held !== undefined) return held;
    }
    return null;
  }

  const mergedRows = useMemo((): DownloadRow[] => {
    const byId = new Map<string, DownloadRow>();
    const add = (grab: GrabView | HistoryGrabView, chain: DownloadAttempt[]): void => {
      if (byId.has(grab.id)) return;
      byId.set(grab.id, { grab, chain, clientItem: matchClientItem(grab, chain) });
    };
    for (const grab of queue.data?.grabs ?? []) add(grab, []);
    for (const grab of history.data?.grabs ?? []) add(grab, grab.chain);
    if (detail.data !== null) add(detail.data.grab, detail.data.chain);
    return [...byId.values()].sort((left, right) =>
      right.grab.createdAt.localeCompare(left.grab.createdAt) || left.grab.id.localeCompare(right.grab.id));
  }, [queue.data, history.data, detail.data, clientData.items]);

  const tokens = useMemo(() => searchTokens(query), [query]);
  const visibleRows = useMemo(
    () => mergedRows.filter((row) =>
      matchesQuery(row, tokens) &&
      (stateFilter === "" || stateGroup(row.grab.state) === stateFilter)),
    [mergedRows, tokens, stateFilter],
  );
  const stateCounts = useMemo((): Record<DownloadStateGroup, number> => {
    const counts: Record<DownloadStateGroup, number> = {
      [DOWNLOAD_STATE_GROUP_KEY.active]: 0,
      [DOWNLOAD_STATE_GROUP_KEY.done]: 0,
      [DOWNLOAD_STATE_GROUP_KEY.problem]: 0,
    };
    for (const row of mergedRows) counts[stateGroup(row.grab.state)] += 1;
    return counts;
  }, [mergedRows]);

  const totalTracked =
    (queue.data?.counts.total ?? 0) + (history.data?.counts.total ?? 0);
  const loading = queue.loading || history.loading;

  function refresh(): void {
    queue.reload();
    history.reload();
    clientData.reload();
    detail.reload();
  }

  function toggleDetails(row: DownloadRow): void {
    const id = row.grab.id;
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (row.chain.length === 0 && fetchedChains[id] === undefined) {
      void api<DownloadDetailResponse>(`/api/downloads/${encodeURIComponent(id)}`).then(
        (response) => setFetchedChains((previous) => ({ ...previous, [id]: response.chain })),
        () => setFetchedChains((previous) => ({ ...previous, [id]: [] })),
      );
    }
  }

  const emptyExplanation = (
    <>
      A grab is written when you ask for one from Discover, a wanted card, Settings search,
      or <span className="mono">freebootarr downloads grab</span> in a terminal. It is kept
      current by the <span className="mono">download-poll</span> job, and a finished grab with
      a linked decision is placed by the <span className="mono">import-poll</span> job. A client
      added in <Link href="/settings?scope=shared&category=downloads&tab=clients">Settings → Downloads & import → Clients</Link>{" "}
      receives the grab.
    </>
  );

  const queueActive = queue.data?.counts.total ?? 0;
  const historyTotal = history.data?.counts.total ?? 0;
  const historyReturned = history.data?.returned ?? 0;

  return (
    <Shell
      title="Downloads"
      subtitle="Everything Freebootarr sent, and everything your client holds"
      actions={
        <Button small onClick={refresh} disabled={loading || clientData.loading}>
          {loading || clientData.loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <PageIntro>
        <strong>Downloads</strong> lists every release Freebootarr sent to a download client —
        active, finished, imported or failed — with its release title. <strong>In client</strong>{" "}
        shows every torrent the client itself holds, including finished and seeding items.
      </PageIntro>

      <ViewSwitcher label="Download views">
        <button
          type="button"
          className={`tab${tab === DOWNLOAD_VIEW.all ? " active" : ""}`}
          aria-pressed={tab === DOWNLOAD_VIEW.all}
          onClick={() => show(DOWNLOAD_VIEW.all)}
        >
          Downloads{queue.data === null && history.data === null ? "" : ` (${totalTracked})`}
        </button>
        <button
          type="button"
          className={`tab${tab === DOWNLOAD_VIEW.clients ? " active" : ""}`}
          aria-pressed={tab === DOWNLOAD_VIEW.clients}
          onClick={() => show(DOWNLOAD_VIEW.clients)}
        >
          In client
        </button>
      </ViewSwitcher>

      {tab === DOWNLOAD_VIEW.clients ? (
        <ClientQueue
          targets={targets}
          targetsLoading={providers.loading || integrations.loading}
          targetsError={targetsError}
          selectedId={clientId}
          query={query}
          onQueryChange={changeQuery}
          onSelect={(id) => show(DOWNLOAD_VIEW.clients, id, true)}
        />
      ) : (
        <Card title="Downloads" subtitle="Every tracked grab, newest first" tight>
          <div className={downloadsStyles.workspace}>
            <aside className={downloadsStyles.filters} aria-label="Download filters">
              <div className={downloadsStyles.filterGroup} role="group" aria-label="Download state">
                <h3 className={downloadsStyles.filterHeading}>State</h3>
                <ul className={downloadsStyles.filterList}>
                  <li>
                    <button
                      type="button"
                      className={downloadsStyles.filterItem}
                      aria-pressed={stateFilter === ""}
                      onClick={() => setStateFilter("")}
                    >
                      {`All (${mergedRows.length})`}
                    </button>
                  </li>
                  {Object.entries(DOWNLOAD_STATE_GROUP_LABELS).map(([group, label]) => (
                    <li key={group}>
                      <button
                        type="button"
                        className={downloadsStyles.filterItem}
                        aria-pressed={stateFilter === group}
                        onClick={() => setStateFilter(group as StateGroup)}
                      >
                        {`${label} (${stateCounts[group as DownloadStateGroup]})`}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </aside>
            <section className={downloadsStyles.main} aria-label="Download list">
              <div className={downloadsStyles.toolbar}>
                <div className={downloadsStyles.searchWrap}>
                  <input
                    className={downloadsStyles.searchInput}
                    type="search"
                    aria-label="Search downloads"
                    placeholder="Filter by title, grab ID, client or state"
                    value={query}
                    onChange={(event) => changeQuery(event.target.value)}
                  />
                </div>
                {query.trim() !== "" && (
                  <Button small onClick={() => changeQuery("")}>Clear search</Button>
                )}
                <label className={downloadsStyles.toolbarField}>
                  <span>History limit</span>
                  <select
                    className={downloadsStyles.toolbarSelect}
                    aria-label="History limit"
                    value={historyLimit}
                    onChange={(event) => setHistoryLimit(Number(event.target.value))}
                  >
                    {historyLimitOptions.map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </label>
              </div>
              {queue.error !== null && (
                <div className={downloadsStyles.emptyPad}><ErrorNote>{queue.error}</ErrorNote></div>
              )}
              {history.error !== null && (
                <div className={downloadsStyles.emptyPad}><ErrorNote>{history.error}</ErrorNote></div>
              )}
              {clientData.error !== null && (
                <p className="small muted" style={{ padding: "8px 12px 0" }}>
                  Client titles could not be loaded: {clientData.error}
                </p>
              )}
              {queue.data === null && history.data === null ? (
                <div className={downloadsStyles.emptyPad}>
                  {loading
                    ? <Loading />
                    : <Empty title="The downloads could not be read">{emptyExplanation}</Empty>}
                </div>
              ) : mergedRows.length === 0 ? (
                <div className={downloadsStyles.emptyPad}>
                  <Empty title="No downloads tracked yet">{emptyExplanation}</Empty>
                </div>
              ) : visibleRows.length === 0 ? (
                <div className={downloadsStyles.emptyPad}>
                  <Empty title="No downloads match this view">
                    Try a different title, grab ID or state filter.
                  </Empty>
                </div>
              ) : (
                <div className={downloadsStyles.tableWrap} role="region" aria-label="Downloads" tabIndex={0}>
                  <table className={downloadsStyles.transferTable}>
                    <colgroup>
                      <col className={downloadsStyles.colRelease} />
                      <col className={downloadsStyles.colState} />
                      <col className={downloadsStyles.colClient} />
                      <col className={downloadsStyles.colCreated} />
                      <col className={downloadsStyles.colActions} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>Release</th>
                        <th>State</th>
                        <th>Client</th>
                        <th>Created</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRows.map((row) => {
                        const { grab } = row;
                        const title = titleOf(row);
                        const chain = row.chain.length > 0 ? row.chain : fetchedChains[grab.id] ?? [];
                        const clientItem = row.clientItem ?? matchClientItem(grab, chain);
                        const open = expanded.has(grab.id);
                        const fallbackRelease = grab.title?.trim() === undefined || grab.title.trim() === "";
                        const endCaption = endReasonText(grab);
                        const libraryHref = grab.catalogKey === null || grab.catalogKey === undefined
                          ? null
                          : libraryTitleHref(grab.catalogKey, grab.mediaType ?? undefined);
                        return (
                          <Fragment key={grab.id}>
                            <tr>
                              <td className={downloadsStyles.nameCell}>
                                <div className={downloadsStyles.nameLine}>
                                  <span className={downloadsStyles.name} title={title}>
                                    {libraryHref !== null ? (
                                      <Link
                                        className={downloadsStyles.nameLink}
                                        href={libraryHref}
                                        title={`${title} — open in Library`}
                                      >
                                        {title}
                                      </Link>
                                    ) : fallbackRelease && clientItem === null ? (
                                      <span className={downloadsStyles.namePlain}>{title}</span>
                                    ) : title}
                                  </span>
                                </div>
                                <div className={downloadsStyles.meta}>
                                  <span className="mono">{grab.id}</span>
                                  <span>{formatAge(grab.ageMs)} ago</span>
                                  {clientItem !== null && clientItem.sizeBytes !== null && (
                                    <span>{formatQueueBytes(clientItem.sizeBytes)}</span>
                                  )}
                                  {clientItem !== null && clientItem.seeds !== null && (
                                    <span>{clientItem.seeds} seeds</span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <Badge tone={DOWNLOAD_STATE_TONE[grab.state]}>{grab.state}</Badge>
                                {endCaption !== null && (
                                  <div className="small faint" title={grab.endReason ?? undefined}>
                                    {endCaption}
                                  </div>
                                )}
                              </td>
                              <td className="small">
                                {clientNameOf(grab.clientId, targets)}
                                {clientItem !== null && (
                                  <div className="small faint" title={clientStateLabel(clientItem.state)}>
                                    In client: {clientStateLabel(clientItem.state)}
                                  </div>
                                )}
                                {clientItem !== null && clientItem.state === CLIENT_STATE.downloading && (
                                  <div className={downloadsStyles.inlineProgress}>
                                    <QueueProgress
                                      progress={clientItem.progress}
                                      state={clientItem.state}
                                      label={`${title} progress`}
                                    />
                                  </div>
                                )}
                              </td>
                              <td className="small nowrap" title={formatDate(grab.createdAt)}>
                                {formatDate(grab.createdAt)}
                              </td>
                              <td>
                                <div className={downloadsStyles.rowActions}>
                                  {libraryHref !== null && (
                                    <Link
                                      className={downloadsStyles.rowLink}
                                      href={libraryHref}
                                      aria-label={`Open ${title} in Library`}
                                    >
                                      Library
                                    </Link>
                                  )}
                                  <Button small onClick={() => toggleDetails(row)} aria-expanded={open}>
                                    {open ? "Hide details" : "Details"}
                                  </Button>
                                </div>
                              </td>
                            </tr>
                            {open && (
                              <tr className={downloadsStyles.detailRow}>
                                <td colSpan={5}>
                                  <div className={`small ${downloadsStyles.detailPanel}`}>
                                    {grab.endReason !== null && (
                                      <div>
                                        <div>
                                          <strong>Why it ended:</strong> {endCaption}
                                        </div>
                                        {grab.endReasonHint !== null && grab.endReasonHint !== undefined && (
                                          <div className="faint">{grab.endReasonHint}</div>
                                        )}
                                        <div className="faint">
                                          Recorded reason: <span className="mono">{grab.endReason}</span>
                                        </div>
                                      </div>
                                    )}
                                    <div className="faint">
                                      Client item: <span className="mono">{grab.clientItemId ?? "none"}</span>
                                      {" · "}Decision: <span className="mono">{grab.decisionId ?? "none"}</span>
                                      {" · "}Attempts: {grab.attempts}
                                      {" · "}Last seen: {formatAge(grab.unseenForMs)} ago
                                    </div>
                                    {clientItem !== null && (
                                      <div className="faint">
                                        Matching torrent in {clientItem.clientName}:{" "}
                                        <span className="mono">{clientItem.name}</span>
                                      </div>
                                    )}
                                    <div className="faint">
                                      Recorded at {formatDate(grab.createdAt)}. State as last seen by the
                                      download poll; the client is not polled from this page.
                                    </div>
                                    <div className="faint">Each client that was asked, oldest first:</div>
                                    <AttemptChain chain={chain} />
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {history.data !== null && (
                <div className={downloadsStyles.statusBar}>
                  <span className={downloadsStyles.statusCounts}>
                    <span><strong>{mergedRows.length}</strong> tracked</span>
                    {Object.entries(DOWNLOAD_STATE_GROUP_LABELS).map(([group, label]) => (
                      <span key={group}>
                        {label}: <strong>{stateCounts[group as DownloadStateGroup]}</strong>
                      </span>
                    ))}
                  </span>
                  <span>
                    {queueActive} active · {historyTotal} ended · showing {historyReturned} ended
                    {historyReturned < historyTotal ? ` (raise the history limit to see older rows)` : ""}.
                    {" "}The client is not polled here: an unreachable client keeps its grab visible.
                  </span>
                </div>
              )}
            </section>
          </div>
        </Card>
      )}
    </Shell>
  );
}
