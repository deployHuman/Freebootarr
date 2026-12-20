"use client";

import { useEffect, useState } from "react";
import { api, apiJson, errorText } from "../../lib/api";
import { tokenGeneration } from "../../lib/auth";
import { useApi } from "../../lib/useApi";
import { refreshDiscovery } from "../../lib/media-quality";
import type { MediaType } from "../../lib/types";
import { bulkRefusalSummary } from "./wanted-model";
import {
  ACTIVE_WANTED_STATES,
  WANTED_QUALITY_BEST,
  type DomainsResponse,
  type WantedBulkResponse,
  type WantedItem,
  type WantedItemsResponse,
  type WantedQualityChoice,
  type WantedRunReport,
  type WantedState,
} from "./wanted-types";

export function useWantedState({
  media, selecting, query, focus,
}: {
  media: MediaType | "all";
  selecting: boolean;
  query: string;
  focus: string | null;
}) {
  const domains = useApi<DomainsResponse>("/api/wanted/domains");
  const [stateFilter, setStateFilter] = useState("active");
  // The server pages a collection now; "show more" raises this window rather
  // than making the first request unbounded again. Named apart from the run's
  // per-source `limit` field below.
  const [itemLimit, setItemLimit] = useState(100);
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [floor, setFloor] = useState("");
  const [limit, setLimit] = useState("");
  const [promote, setPromote] = useState(false);
  const [runResult, setRunResult] = useState<{
    domainId: string;
    generation: number;
    report: WantedRunReport | null;
    error: string | null;
  } | null>(null);
  const [running, setRunning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [manualId, setManualId] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [manualBest, setManualBest] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [bulkBusy, setBulkBusy] = useState<"pause" | "restore" | "delete" | null>(null);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const [bulkWarning, setBulkWarning] = useState<string | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const activeAll = media === "all";
  const active = domains.data?.domains.find((domain) => domain.mediaType === media) ?? null;
  const activeEnabled = active?.enabled !== false;
  const sourceKey = active === null ? "" : active.sources.map((source) => source.id).join("\u0000");
  const allCount = (domains.data?.domains ?? []).reduce(
    (total, domain) =>
      total +
      ACTIVE_WANTED_STATES.reduce(
        (sum, stateName) => sum + (domain.counts.byState[stateName] ?? 0),
        0,
      ),
    0,
  );
  const acquireOffDomains = (domains.data?.domains ?? []).filter(
    (domain) => domain.acquire === false,
  );

  useEffect(() => {
    setSelectedSources(sourceKey === "" ? [] : sourceKey.split("\u0000"));
  }, [sourceKey]);

  useEffect(() => {
    setRunResult(null);
    setActionError(null);
    setStateFilter("active");
    setItemLimit(100);
  }, [media]);

  useEffect(() => {
    setSelectedIds(new Set());
    setSelectAllMatching(false);
    setBulkNotice(null);
    setBulkWarning(null);
    setBulkError(null);
  }, [media, stateFilter, query, selecting]);

  const params = new URLSearchParams();
  if (active !== null) params.set("domainId", active.id);
  if (stateFilter === "active" || stateFilter === "history") params.set("scope", stateFilter);
  else if (stateFilter !== "") params.set("state", stateFilter);
  if (focus !== null) params.set("catalogKey", focus);
  // The first request is unchanged; only "show more" names a larger window.
  if (itemLimit !== 100) params.set("limit", String(itemLimit));
  params.set("presentation", "discover");
  const itemQuery = params.toString();
  const itemPath = active === null && !activeAll
    ? null
    : `/api/wanted?${itemQuery}`;
  const items = useApi<WantedItemsResponse>(itemPath);
  const term = query.trim().toLocaleLowerCase();
  const loaded = items.data?.items ?? [];
  const rows = term === "" ? loaded : loaded.filter((item) =>
    item.subjectName.toLocaleLowerCase().includes(term) || item.title?.toLocaleLowerCase().includes(term));
  const totalMatching = items.data?.page?.total ?? loaded.length;
  const selectedCount = selectAllMatching ? totalMatching : selectedIds.size;
  const transitions = domains.data?.transitions ?? ({} as DomainsResponse["transitions"]);
  const visibleRun = runResult?.domainId === active?.id && runResult?.generation === tokenGeneration()
    ? runResult
    : null;
  const report = visibleRun?.report ?? null;
  const runError = visibleRun?.error ?? null;

  const run = async () => {
    if (active === null || !activeEnabled) return;
    const scope = { domainId: active.id, generation: tokenGeneration() };
    setRunning(true);
    setRunResult(null);
    try {
      const body: Record<string, unknown> = {
        domainId: active.id,
        promote,
      };
      if (active.sources.length > 0) body.sources = selectedSources;
      if (limit.trim() !== "") body.limit = Number(limit);
      if (floor.trim() !== "") body.floor = Number(floor);
      const result = await apiJson<{ report: WantedRunReport }>("/api/wanted/run", "POST", body);
      setRunResult({ ...scope, report: result.report ?? null, error: null });
      refreshDiscovery();
    } catch (error) {
      setRunResult({ ...scope, report: null, error: errorText(error) });
    } finally {
      setRunning(false);
    }
  };

  const changeState = async (item: WantedItem, next: WantedState) => {
    setBusy(item.id);
    setActionError(null);
    try {
      await apiJson<{ item: WantedItem }>(
        `/api/wanted/${encodeURIComponent(item.id)}/state`,
        "POST",
        { state: next },
      );
      refreshDiscovery();
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const setQuality = async (item: WantedItem, quality: WantedQualityChoice) => {
    setBusy(item.id);
    setActionError(null);
    try {
      await apiJson<{ item: WantedItem }>(
        `/api/wanted/${encodeURIComponent(item.id)}/quality`,
        "POST",
        { quality },
      );
      refreshDiscovery();
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (item: WantedItem) => {
    if (!window.confirm(`Remove ${item.subjectName} from the wanted list?`)) return;
    setBusy(item.id);
    setActionError(null);
    try {
      await api(`/api/wanted/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      refreshDiscovery();
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const clearBulkMessages = (): void => {
    setBulkNotice(null);
    setBulkWarning(null);
    setBulkError(null);
  };

  const clearSelection = (): void => {
    setSelectedIds(new Set());
    setSelectAllMatching(false);
  };

  const toggleRowSelection = (items: readonly WantedItem[]): void => {
    clearBulkMessages();
    setSelectAllMatching(false);
    setSelectedIds((current) => {
      const next = new Set(current);
      const removeGroup = items.every((item) => next.has(item.id));
      for (const item of items) {
        if (removeGroup) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const selectPageRows = (): void => {
    clearBulkMessages();
    setSelectAllMatching(false);
    setSelectedIds((current) => {
      const allSelected = rows.length > 0 && rows.every((row) => current.has(row.id));
      if (allSelected) return new Set<string>();
      const next = new Set(current);
      for (const row of rows) next.add(row.id);
      return next;
    });
  };

  const selectEveryMatch = (): void => {
    clearBulkMessages();
    setSelectedIds(new Set());
    setSelectAllMatching(true);
  };

  const bulkPayload = (
    action: "pause" | "restore" | "delete",
    dryRun: boolean,
    confirmedIds?: readonly string[],
  ): Record<string, unknown> => {
    const target = confirmedIds !== undefined ? { ids: confirmedIds } : selectAllMatching
      ? {
          filter: {
            ...(active !== null ? { domainId: active.id } : {}),
            ...(stateFilter === "active" || stateFilter === "history"
              ? { scope: stateFilter }
              : stateFilter === ""
                ? {}
                : { state: stateFilter }),
          },
        }
      : { ids: [...selectedIds] };
    if (action === "delete") return { action: "delete", ...target, dryRun };
    return {
      action: "state",
      state: action === "pause" ? "ignored" : "wanted",
      ...target,
      dryRun,
    };
  };

  const runBulk = async (action: "pause" | "restore" | "delete"): Promise<void> => {
    if (bulkBusy !== null || selectedCount === 0) return;
    setBulkBusy(action);
    clearBulkMessages();
    try {
      const preview = await apiJson<WantedBulkResponse>(
        "/api/wanted/bulk",
        "POST",
        bulkPayload(action, true),
      );
      const report = preview.report;
      if (report.matched === 0) {
        setBulkNotice("No wanted items matched the selection.");
        return;
      }
      if (report.changed === 0) {
        const notes: string[] = [];
        if (report.unchanged > 0) notes.push(`${report.unchanged} already in that state`);
        if (report.refused > 0) {
          notes.push(`${report.refused} refused: ${bulkRefusalSummary(report.refusals)}`);
        }
        const message = `Nothing to change: ${notes.join("; ")}.`;
        if (report.refused > 0) setBulkWarning(message);
        else setBulkNotice(message);
        return;
      }
      const verb = action === "delete" ? "Delete" : action === "pause" ? "Pause (ignore)" : "Restore to wanted";
      const notes: string[] = [];
      if (report.unchanged > 0) notes.push(`${report.unchanged} already in that state`);
      if (report.refused > 0) notes.push(`${report.refused} will be skipped`);
      const question =
        `${verb} ${report.changed} wanted item${report.changed === 1 ? "" : "s"}?` +
        (notes.length > 0 ? ` ${notes.join("; ")}.` : "") +
        (action === "delete" ? " This cannot be undone." : "");
      if (!window.confirm(question)) return;

      const applied = await apiJson<WantedBulkResponse>(
        "/api/wanted/bulk",
        "POST",
        bulkPayload(action, false, report.changedIds),
      );
      const result = applied.report;
      const done = action === "delete" ? "Deleted" : action === "pause" ? "Paused" : "Restored";
      const summary =
        `${done} ${result.changed} wanted item${result.changed === 1 ? "" : "s"}` +
        (result.unchanged > 0 ? `; ${result.unchanged} already in that state` : "") +
        ".";
      clearSelection();
      setBulkNotice(summary);
      if (result.refused > 0) {
        setBulkWarning(
          `${result.refused} item${result.refused === 1 ? "" : "s"} could not be changed: ` +
            bulkRefusalSummary(result.refusals),
        );
      }
      refreshDiscovery();
    } catch (error) {
      setBulkError(errorText(error));
    } finally {
      setBulkBusy(null);
    }
  };

  const addManually = async () => {
    if (active === null || !activeEnabled) return;
    const url = manualUrl.trim();
    const id = manualId.trim();
    const name = manualName.trim();
    // A URL carries its own id and name; an id needs its name typed. Sending
    // both is refused by the route, so the form picks one shape.
    const identity =
      url !== ""
        ? { subjectUrl: url, ...(name === "" ? {} : { subjectName: name }) }
        : { subjectId: id, subjectName: name };
    if (url === "" && (id === "" || name === "")) return;

    setBusy("manual-add");
    setActionError(null);
    try {
      await apiJson("/api/wanted", "POST", {
        domainId: active.id,
        ...identity,
        ...(manualReason.trim() === "" ? {} : { reason: manualReason }),
        ...(manualBest ? { quality: WANTED_QUALITY_BEST } : {}),
      });
      setManualId("");
      setManualUrl("");
      setManualName("");
      setManualReason("");
      setManualBest(false);
      refreshDiscovery();
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const selection = !selecting ? undefined : {
    isSelected: (item: WantedItem) => selectAllMatching || selectedIds.has(item.id),
    disabled: selectAllMatching || bulkBusy !== null,
    pageAllSelected:
      rows.length > 0 && rows.every((row) => selectAllMatching || selectedIds.has(row.id)),
    pageHasRows: rows.length > 0,
    onToggleRows: toggleRowSelection,
    onTogglePage: selectPageRows,
  };
  const count = items.data?.page?.total ?? items.data?.items.length ?? (activeAll ? allCount : 0);

  return {
    domains,
    stateFilter,
    setStateFilter,
    itemLimit,
    setItemLimit,
    selectedSources,
    setSelectedSources,
    floor,
    setFloor,
    limit,
    setLimit,
    promote,
    setPromote,
    report,
    runError,
    running,
    actionError,
    busy,
    manualId,
    setManualId,
    manualUrl,
    setManualUrl,
    manualName,
    setManualName,
    manualReason,
    setManualReason,
    manualBest,
    setManualBest,
    selectedIds,
    selectAllMatching,
    bulkBusy,
    bulkNotice,
    bulkWarning,
    bulkError,
    activeAll,
    active,
    activeEnabled,
    allCount,
    acquireOffDomains,
    rows,
    term,
    totalMatching,
    selectedCount,
    transitions,
    items,
    selection,
    count,
    run,
    changeState,
    setQuality,
    remove,
    clearBulkMessages,
    clearSelection,
    selectEveryMatch,
    runBulk,
    addManually,
  };
}

export type WantedStateModel = ReturnType<typeof useWantedState>;
