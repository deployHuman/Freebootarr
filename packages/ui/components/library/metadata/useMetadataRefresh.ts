"use client";

/**
 * Owns the refresh action, its streamed progress, the elapsed timer and the
 * background-activity polling.
 *
 * A refresh follows the browser request and aborts with the component; the
 * summary poll keeps watching a job another tab or the scheduler started.
 */

import { useEffect, useRef, useState } from "react";
import { apiNdjson, errorText } from "../../../lib/api";
import type { ApiState } from "../../../lib/useApi";
import type {
  LibraryMetadataSummaryResponse,
  MetadataRefreshActivityView,
  MetadataRefreshReport,
} from "../../../lib/types";
import {
  ACTIVE_REFRESH_POLL_MS,
  ELAPSED_TICK_MS,
  IDLE_REFRESH_POLL_MS,
  METADATA_REFRESH_PATH,
  emptyRefreshCounts,
} from "./metadataModel";
import type { RefreshProgressView } from "./metadataModel";
import { asRefreshLine } from "./refreshStream";

export interface MetadataRefreshState {
  busy: boolean;
  error: string | null;
  lastRefresh: MetadataRefreshReport | null;
  refreshProgress: RefreshProgressView | null;
  elapsedMs: number;
  activeRefresh: MetadataRefreshActivityView | null;
  backgroundRefresh: MetadataRefreshActivityView | null;
  refresh: () => Promise<void>;
}

export function useMetadataRefresh(
  summary: ApiState<LibraryMetadataSummaryResponse>,
  onChanged: () => void,
): MetadataRefreshState {
  const [lastRefresh, setLastRefresh] = useState<MetadataRefreshReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshProgress, setRefreshProgress] = useState<RefreshProgressView | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const refreshController = useRef<AbortController | null>(null);
  const [ownActivityId, setOwnActivityId] = useState<string | null>(null);
  const activeRefresh = summary.data?.activeRefresh ?? null;
  const backgroundRefresh =
    !busy && activeRefresh !== null && activeRefresh.id !== ownActivityId ? activeRefresh : null;
  const hasSummary = summary.data !== null;
  const backgroundActive = activeRefresh !== null;

  useEffect(() => {
    if (!hasSummary || busy) return;
    const timer = window.setInterval(
      () => summary.reload(),
      backgroundActive ? ACTIVE_REFRESH_POLL_MS : IDLE_REFRESH_POLL_MS,
    );
    return () => window.clearInterval(timer);
  }, [hasSummary, busy, backgroundActive, summary.reload]);

  const parsedActiveStartedAt =
    backgroundRefresh === null ? null : Date.parse(backgroundRefresh.startedAt);
  const activeStartedAt =
    parsedActiveStartedAt !== null && Number.isFinite(parsedActiveStartedAt)
      ? parsedActiveStartedAt
      : null;
  const displayStartedAt = busy ? refreshProgress?.startedAt ?? null : activeStartedAt;

  useEffect(() => {
    if (displayStartedAt === null) return;
    const tick = (): void => setElapsedMs(Math.max(0, Date.now() - displayStartedAt));
    tick();
    const timer = window.setInterval(tick, ELAPSED_TICK_MS);
    return () => window.clearInterval(timer);
  }, [displayStartedAt]);

  useEffect(() => () => refreshController.current?.abort(), []);

  async function refresh(): Promise<void> {
    setBusy(true);
    setError(null);
    setElapsedMs(0);
    const startedAt = Date.now();
    const baseProgress: RefreshProgressView = {
      id: null,
      phase: "starting",
      done: 0,
      total: 0,
      catalogTotal: 0,
      truncated: false,
      current: null,
      source: null,
      state: null,
      counts: emptyRefreshCounts(),
      writing: null,
      startedAt,
    };
    setRefreshProgress(baseProgress);
    const controller = new AbortController();
    refreshController.current = controller;
    let sawReport = false;
    let streamError: string | null = null;
    try {
      await apiNdjson(
        METADATA_REFRESH_PATH,
        {
          method: "POST",
          body: JSON.stringify({}),
          signal: controller.signal,
        },
        (line) => {
          const event = asRefreshLine(line);
          if (event === null) return;
          if (event.type === "started") {
            if (event.id !== null) setOwnActivityId(event.id);
            setRefreshProgress((current) => {
              const base = current ?? baseProgress;
              return {
                ...base,
                id: event.id ?? base.id,
                total: event.total,
                catalogTotal: event.catalogTotal,
                truncated: event.truncated,
              };
            });
            return;
          }
          if (event.type === "progress") {
            setRefreshProgress((current) => {
              const base = current ?? baseProgress;
              return {
                ...base,
                phase: event.phase,
                done: event.done,
                total: event.total > 0 ? event.total : base.total,
                current: event.current,
                counts: event.counts,
                source: event.source,
                state: event.state,
                writing: null,
              };
            });
            return;
          }
          if (event.type === "write") {
            setRefreshProgress((current) => ({
              ...(current ?? baseProgress),
              writing: event.write,
            }));
            return;
          }
          if (event.type === "error") {
            streamError = event.message;
            setError(event.message);
            setRefreshProgress(null);
            return;
          }
          sawReport = true;
          const report = event.report;
          setRefreshProgress((current) => {
            const base = current ?? baseProgress;
            return {
              ...base,
              phase: "finished",
              done: report.scanned,
              total: Math.max(base.total, report.scanned),
              current: null,
              source: null,
              state: null,
              writing: null,
              counts: {
                local: report.local,
                online: report.online,
                review: report.review,
                missing: report.missing,
                skipped: report.skipped,
                errors: report.errors,
              },
            };
          });
          setElapsedMs(Math.max(0, Date.now() - startedAt));
          setLastRefresh(report);
          onChanged();
        },
      );
      if (!sawReport && streamError === null && !controller.signal.aborted) {
        setError("The metadata refresh stream ended without a report.");
        setRefreshProgress(null);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(errorText(failure));
        setRefreshProgress(null);
      }
    } finally {
      if (refreshController.current === controller) refreshController.current = null;
      setBusy(false);
      summary.reload();
    }
  }

  return {
    busy,
    error,
    lastRefresh,
    refreshProgress,
    elapsedMs,
    activeRefresh,
    backgroundRefresh,
    refresh,
  };
}
