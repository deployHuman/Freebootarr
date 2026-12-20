"use client";

/**
 * The metadata tool.
 *
 * It reports what the cache holds and then refreshes it. Every refresh is a
 * proper run: it saves the catalog metadata, records the run, and—when
 * `library.write_metadata` is on—follows through with NFO and artwork writes.
 * A refresh merges: an empty provider answer marks a row stale and leaves the
 * cached value alone, so this page never needs a destructive verb.
 */

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiJson, apiNdjson, errorText } from "../../lib/api";
import { elapsedText } from "../../lib/duration";
import { asNumberOr, asRecord } from "../../lib/values";
import { SCHEDULED_TASKS_HREF } from "../../lib/jobs";
import { useApi } from "../../lib/useApi";
import { ArtworkCachePanel } from "./ArtworkCachePanel";
import { MusicEnrichmentPanel } from "./MusicEnrichmentPanel";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Loading,
  Stat,
  Table,
  pretty,
} from "../ui";
import type {
  CatalogMetadataState,
  LibraryMetadataSummaryResponse,
  MetadataRefreshActivityView,
  MetadataRefreshReport,
  MetadataWriteReportView,
  MetadataWriteUndoResponse,
} from "../../lib/types";

const STATES: readonly CatalogMetadataState[] = [
  "local",
  "online",
  "partial",
  "stale",
  "missing",
  "review",
];

const METADATA_PATH = "/api/library/metadata";
const METADATA_REFRESH_PATH = `${METADATA_PATH}/refresh`;
const METADATA_WRITE_PATH = `${METADATA_PATH}/write`;
const SETTINGS_METADATA_HREF = "/settings?scope=shared&category=metadata";
const metadataWriteUndoPath = (runId: string): string =>
  `${METADATA_WRITE_PATH}/${encodeURIComponent(runId)}/undo`;

const ACTIVE_REFRESH_POLL_MS = 1_000;
const IDLE_REFRESH_POLL_MS = 5_000;
const ELAPSED_TICK_MS = 500;

const TITLE_WORDS = { one: "title", many: "titles" } as const;
const FILE_WORDS = { one: "file", many: "files" } as const;
const RECORD_WORDS = { one: "catalog record", many: "catalog records" } as const;
const REFRESH_STATUS = { lookingUp: "Looking up", checked: "Checked" } as const;
const PROGRESS_LABELS = {
  request: "Metadata refresh progress",
  active: "Active metadata refresh progress",
} as const;
const ACTIVE_REFRESH_ORIGIN = {
  job: "Background job",
  request: "Refresh in another tab",
} as const;
const WRITE_PHASE_LABEL = "Writing NFO and artwork";
const WRITE_SWITCH_OFF =
  "NFO and artwork files were not written because library.write_metadata is off. The catalog data above is saved and ready when the switch is turned on.";

interface RefreshSubject {
  catalogKey: string;
  mediaType: string;
  name: string;
}

interface RefreshCounts {
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
}

interface RefreshWriteProgress {
  scanned: number;
  written: number;
  skipped: number;
  refused: number;
  failed: number;
  pages: number;
}

interface WriteCounts {
  written: number;
  skipped: number;
  refused: number;
  failed: number;
}

interface RefreshProgressView {
  id: string | null;
  phase: "starting" | "start" | "done" | "finished";
  done: number;
  total: number;
  catalogTotal: number;
  truncated: boolean;
  current: RefreshSubject | null;
  source: string | null;
  state: string | null;
  counts: RefreshCounts;
  writing: RefreshWriteProgress | null;
  startedAt: number;
}

type RefreshStreamLine =
  | {
      type: "started";
      id: string | null;
      total: number;
      catalogTotal: number;
      truncated: boolean;
    }
  | {
      type: "progress";
      phase: "start" | "done";
      done: number;
      total: number;
      current: RefreshSubject;
      counts: RefreshCounts;
      source: string | null;
      state: string | null;
    }
  | { type: "write"; write: RefreshWriteProgress }
  | { type: "report"; report: MetadataRefreshReport }
  | { type: "error"; message: string };

function emptyRefreshCounts(): RefreshCounts {
  return { local: 0, online: 0, review: 0, missing: 0, skipped: 0, errors: 0 };
}

function countOf(value: unknown): number {
  return asNumberOr(value, 0);
}

function subjectOf(value: unknown): RefreshSubject | null {
  const record = asRecord(value);
  if (
    record === null ||
    typeof record.catalogKey !== "string" ||
    typeof record.mediaType !== "string" ||
    typeof record.name !== "string"
  ) {
    return null;
  }
  return {
    catalogKey: record.catalogKey,
    mediaType: record.mediaType,
    name: record.name,
  };
}

function countsOf(value: unknown): RefreshCounts {
  const record = asRecord(value);
  return {
    local: countOf(record?.local),
    online: countOf(record?.online),
    review: countOf(record?.review),
    missing: countOf(record?.missing),
    skipped: countOf(record?.skipped),
    errors: countOf(record?.errors),
  };
}

function writeProgressOf(value: unknown): RefreshWriteProgress | null {
  const record = asRecord(value);
  if (record === null) return null;
  return {
    scanned: countOf(record.scanned),
    written: countOf(record.written),
    skipped: countOf(record.skipped),
    refused: countOf(record.refused),
    failed: countOf(record.failed),
    pages: countOf(record.pages),
  };
}

function asRefreshLine(value: unknown): RefreshStreamLine | null {
  const record = asRecord(value);
  if (record === null || typeof record.type !== "string") return null;
  if (record.type === "started") {
    return {
      type: "started",
      id: typeof record.id === "string" ? record.id : null,
      total: countOf(record.total),
      catalogTotal: countOf(record.catalogTotal),
      truncated: record.truncated === true,
    };
  }
  if (record.type === "progress") {
    const current = subjectOf(record.current);
    if (current === null || (record.phase !== "start" && record.phase !== "done")) return null;
    return {
      type: "progress",
      phase: record.phase,
      done: countOf(record.done),
      total: countOf(record.total),
      current,
      counts: countsOf(record.counts),
      source: typeof record.source === "string" ? record.source : null,
      state: typeof record.state === "string" ? record.state : null,
    };
  }
  if (record.type === "write") {
    const write = writeProgressOf(record.write);
    return write === null ? null : { type: "write", write };
  }
  if (record.type === "report") {
    const report = asRecord(record.report);
    if (report === null || !Array.isArray(report.items)) return null;
    return { type: "report", report: record.report as MetadataRefreshReport };
  }
  if (record.type === "error") {
    return {
      type: "error",
      message:
        typeof record.message === "string" && record.message.length > 0
          ? record.message
          : "The metadata refresh failed.",
    };
  }
  return null;
}

function mediaKindLabel(mediaType: string): string {
  if (mediaType === "movie") return "movie";
  if (mediaType === "tv") return "TV series";
  if (mediaType === "music") return "music release";
  return mediaType;
}

function outcomeText(source: string | null, state: string | null): string | null {
  if (source === "local") return OUTCOME_LABELS.local;
  if (source === "online") return OUTCOME_LABELS.online;
  if (source === "review") return OUTCOME_LABELS.review;
  if (source === "missing") return OUTCOME_LABELS.missing;
  if (source === "skipped") return OUTCOME_LABELS.skipped;
  if (source === "error") return "error";
  return state;
}

type RefreshOutcomeKey = keyof RefreshCounts;


const OUTCOME_LABELS: Record<RefreshOutcomeKey, string> = {
  local: "local metadata",
  online: "online match",
  review: "needs review",
  missing: "no match",
  skipped: "already up to date",
  errors: "errors",
};

const OUTCOME_SENTENCE: Record<RefreshOutcomeKey, string> = {
  skipped: "already up to date",
  local: "used local metadata",
  online: "matched online",
  review: "need review",
  missing: "had no match",
  errors: "errored",
};

const OUTCOME_ORDER: readonly RefreshOutcomeKey[] = [
  "skipped",
  "local",
  "online",
  "review",
  "missing",
  "errors",
];

const WRITE_CHIP_ORDER: readonly (keyof WriteCounts)[] = [
  "written",
  "skipped",
  "refused",
  "failed",
];

function capitalize(text: string): string {
  return text.length === 0 ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function countText(count: number, words: { one: string; many: string }): string {
  return `${count} ${count === 1 ? words.one : words.many}`;
}

function titlesWord(count: number): string {
  return count === 1 ? TITLE_WORDS.one : TITLE_WORDS.many;
}

function countsOfReport(report: MetadataRefreshReport): RefreshCounts {
  return {
    local: report.local,
    online: report.online,
    review: report.review,
    missing: report.missing,
    skipped: report.skipped,
    errors: report.errors,
  };
}

function outcomeEntries(counts: RefreshCounts): { key: RefreshOutcomeKey; value: number }[] {
  return OUTCOME_ORDER.filter((key) => counts[key] > 0).map((key) => ({
    key,
    value: counts[key],
  }));
}

function RefreshOutcomeChips({ counts }: { counts: RefreshCounts }) {
  const entries = outcomeEntries(counts);
  if (entries.length === 0) return null;
  return (
    <div className="chip-row">
      {entries.map(({ key, value }) => (
        <span className="chip" key={key}>
          {OUTCOME_LABELS[key]} · {value}
        </span>
      ))}
    </div>
  );
}

function WriteCountsChips({ write }: { write: WriteCounts }) {
  return (
    <div className="chip-row">
      {WRITE_CHIP_ORDER.map((key) =>
        write[key] > 0 ? (
          <span className="chip" key={key}>
            {key} · {write[key]}
          </span>
        ) : null,
      )}
    </div>
  );
}

function outcomeSentence(report: MetadataRefreshReport): string {
  if (report.scanned === 0) return "No titles were checked.";
  const parts = OUTCOME_ORDER.filter((key) => report[key] > 0).map(
    (key) => `${report[key]} ${OUTCOME_SENTENCE[key]}`,
  );
  return `Checked ${countText(report.scanned, TITLE_WORDS)}: ${parts.join(", ") || "nothing to change"}.`;
}

function progressNumbers(done: number, total: number) {
  const normalizedTotal = Math.max(0, total);
  const normalizedDone = normalizedTotal > 0 ? Math.min(done, normalizedTotal) : done;
  const percent =
    normalizedTotal > 0 ? Math.round((normalizedDone / normalizedTotal) * 100) : 0;
  return { total: normalizedTotal, done: normalizedDone, percent };
}

function RefreshProgressBar({
  label,
  done,
  total,
}: {
  label: string;
  done: number;
  total: number;
}) {
  return (
    <progress
      className="scan-progress-bar"
      aria-label={label}
      value={total > 0 ? done : undefined}
      max={Math.max(1, total)}
    />
  );
}

function RefreshSubjectLine({
  current,
  checked,
  outcome,
}: {
  current: RefreshSubject;
  checked: boolean;
  outcome: string | null;
}) {
  return (
    <p className="small muted" data-metadata-current style={{ margin: 0 }}>
      {checked ? REFRESH_STATUS.checked : REFRESH_STATUS.lookingUp}{" "}
      <strong>{current.name}</strong> ({mediaKindLabel(current.mediaType)})
      {checked ? (outcome === null ? "" : ` — ${outcome}`) : "…"}
    </p>
  );
}

function RefreshProgressPanel({
  progress,
  elapsedMs,
}: {
  progress: RefreshProgressView;
  elapsedMs: number;
}) {
  const { total, done, percent } = progressNumbers(progress.done, progress.total);
  const writing = progress.phase === "finished" ? null : progress.writing;
  const headline =
    progress.phase === "finished"
      ? `Refresh finished: ${done} / ${total} ${titlesWord(total)} · ${elapsedText(elapsedMs)}`
      : writing !== null
        ? `${WRITE_PHASE_LABEL}: ${countText(writing.scanned, FILE_WORDS)} checked · ${elapsedText(elapsedMs)}`
        : progress.phase === "starting"
          ? `Starting refresh… · ${elapsedText(elapsedMs)}`
          : `Refreshing: ${done} / ${total} ${titlesWord(total)} · ${elapsedText(elapsedMs)}${total > 0 ? ` · ${percent}%` : ""}`;
  if (progress.phase === "finished") {
    return (
      <div className="scan-progress" data-metadata-progress>
        <div className="scan-progress-line">
          <span className="small">{headline}</span>
        </div>
      </div>
    );
  }
  const outcome = outcomeText(progress.source, progress.state);
  return (
    <div className="scan-progress" data-metadata-progress>
      <div className="scan-progress-line">
        <span className="small">{headline}</span>
        {progress.truncated && (
          <span className="small faint">
            {progress.total} of {progress.catalogTotal} {TITLE_WORDS.many} in this pass
          </span>
        )}
      </div>
      {writing === null ? (
        <>
          <RefreshProgressBar label={PROGRESS_LABELS.request} done={done} total={total} />
          {progress.current !== null && (
            <RefreshSubjectLine
              current={progress.current}
              checked={progress.phase !== "start"}
              outcome={outcome}
            />
          )}
          {progress.current === null && progress.phase === "starting" && (
            <p className="small muted" style={{ margin: 0 }}>
              Gathering titles and starting the sweep…
            </p>
          )}
          <RefreshOutcomeChips counts={progress.counts} />
        </>
      ) : (
        <WriteCountsChips write={writing} />
      )}
    </div>
  );
}

function ActiveRefreshPanel({
  active,
  elapsedMs,
}: {
  active: MetadataRefreshActivityView;
  elapsedMs: number;
}) {
  const { total, done, percent } = progressNumbers(active.done, active.total);
  const origin =
    active.source === "job" ? ACTIVE_REFRESH_ORIGIN.job : ACTIVE_REFRESH_ORIGIN.request;
  const headline =
    active.phase === "write"
      ? `${WRITE_PHASE_LABEL}: ${countText(active.done, FILE_WORDS)} checked · ${elapsedText(elapsedMs)}`
      : `${origin}: ${done}${total > 0 ? ` / ${total}` : ""} ${titlesWord(total > 0 ? total : done)} · ${elapsedText(elapsedMs)}${total > 0 ? ` · ${percent}%` : ""}`;
  const outcome =
    active.outcome === null ? null : outcomeText(active.outcome.source, active.outcome.state);
  const write = active.phase === "write" ? active.write : null;
  return (
    <div className="scan-progress" data-metadata-active-refresh>
      <div className="scan-progress-line">
        <span className="small">{headline}</span>
      </div>
      {active.phase === "refresh" && (
        <RefreshProgressBar label={PROGRESS_LABELS.active} done={done} total={total} />
      )}
      {active.current !== null && (
        <RefreshSubjectLine
          current={active.current}
          checked={active.outcome !== null}
          outcome={outcome}
        />
      )}
      {active.phase === "refresh" && <RefreshOutcomeChips counts={active.counts} />}
      {write !== null && <WriteCountsChips write={write} />}
    </div>
  );
}

function ReportView({ report }: { report: MetadataRefreshReport }) {
  const write = report.write ?? null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="toolbar">
        <Badge tone="approved">saved</Badge>
        <span className="small muted">
          {countText(report.written, RECORD_WORDS)} saved to the catalog
        </span>
      </div>
      <p className="small" style={{ margin: 0 }}>
        {outcomeSentence(report)}
      </p>
      <RefreshOutcomeChips counts={countsOfReport(report)} />
      <div className="small faint">
        {capitalize(OUTCOME_LABELS.skipped)} means complete cached metadata was kept. Local
        metadata comes from NFO and sidecar files; online matches come from the configured
        provider. {capitalize(OUTCOME_LABELS.review)} waits for your decision.
      </div>
      {write !== null &&
        (write.enabled ? (
          <div className="stack" style={{ gap: 4 }}>
            <span className="small">
              NFO and artwork files: {write.written} written, {write.skipped} skipped,{" "}
              {write.refused} refused, {write.failed} failed across{" "}
              {countText(write.pages, { one: "write page", many: "write pages" })}.
            </span>
            <WriteCountsChips write={write} />
            {!write.complete && (
              <span className="small muted">
                Library file writing stopped early; the next write continues from{" "}
                {write.nextOffset ?? 0}.
              </span>
            )}
          </div>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            {WRITE_SWITCH_OFF}{" "}
            <Link href={SETTINGS_METADATA_HREF}>Settings → Metadata &amp; artwork</Link>
          </p>
        ))}
      {report.complete === false && (
        <p className="small muted" style={{ margin: 0 }}>
          This run stopped before the end of the library at title {report.nextOffset ?? 0}; run it
          again to continue from there.
        </p>
      )}
      <details>
        <summary className="small">Full report</summary>
        <pre className="code" style={{ margin: 0 }}>{pretty(report)}</pre>
      </details>
    </div>
  );
}

function WriteReportView({
  report,
  applied,
}: {
  report: MetadataWriteReportView;
  applied: boolean;
}) {
  const counts = Object.entries({
    planned: report.planned,
    written: report.written,
    skipped: report.skipped,
    refused: report.refused,
    failed: report.failed,
  }).filter(([, value]) => value > 0);
  const shown = report.items.filter((item) => item.action !== "skip" || item.outcome === "skipped");
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="toolbar">
        <Badge tone={applied ? "approved" : "deferred"}>{applied ? "applied" : "preview only"}</Badge>
        <span className="small muted">
          {report.scanned} titles · {report.writeMetadata ? "writing enabled" : "writing switch off"}
        </span>
      </div>
      {counts.length > 0 && (
        <div className="chip-row">
          {counts.map(([name, value]) => (
            <span className="chip" key={name}>{name} · {String(value)}</span>
          ))}
        </div>
      )}
      {!report.complete && (
        <p className="small muted" style={{ margin: 0 }}>
          The run stopped at its limit. Run it again from {report.nextOffset ?? 0}.
        </p>
      )}
      {shown.length > 0 && (
        <Table label="Metadata writes">
          <thead>
            <tr>
              <th>Title</th>
              <th>Kind</th>
              <th>Target</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 25).map((item, index) => (
              <tr key={`${item.catalogKey}:${item.kind}:${item.targetPath}:${index}`}>
                <td className="small">{item.name}</td>
                <td className="mono small">{item.kind}</td>
                <td className="mono small">{item.targetPath || "—"}</td>
                <td className="small">
                  {item.outcome}
                  {item.code === null ? "" : ` (${item.code})`}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

export function LibraryMetadata({ onChanged, onReview }: { onChanged: () => void; onReview: () => void }) {
  const summary = useApi<LibraryMetadataSummaryResponse>(METADATA_PATH);
  const [lastRefresh, setLastRefresh] = useState<MetadataRefreshReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshProgress, setRefreshProgress] = useState<RefreshProgressView | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const refreshController = useRef<AbortController | null>(null);
  const [writePreview, setWritePreview] = useState<MetadataWriteReportView | null>(null);
  const [writeApplied, setWriteApplied] = useState<MetadataWriteReportView | null>(null);
  const [writeBusy, setWriteBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [undoPreview, setUndoPreview] = useState<MetadataWriteUndoResponse | null>(null);
  const [undoApplied, setUndoApplied] = useState<MetadataWriteUndoResponse | null>(null);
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

  async function writeMetadata(dryRun: boolean): Promise<void> {
    setWriteBusy(true);
    setWriteError(null);
    try {
      const report = await apiJson<MetadataWriteReportView>(
        METADATA_WRITE_PATH,
        "POST",
        dryRun ? { dryRun: true } : { dryRun: false, confirm: true },
      );
      if (dryRun) {
        setWritePreview(report);
        setWriteApplied(null);
        setUndoPreview(null);
        setUndoApplied(null);
      } else {
        setWriteApplied(report);
        setWritePreview(null);
        setUndoPreview(null);
        setUndoApplied(null);
      }
    } catch (failure) {
      setWriteError(errorText(failure));
    } finally {
      setWriteBusy(false);
    }
  }

  async function undoWrite(runId: string, dryRun: boolean): Promise<void> {
    setWriteBusy(true);
    setWriteError(null);
    try {
      const report = await apiJson<MetadataWriteUndoResponse>(
        metadataWriteUndoPath(runId),
        "POST",
        { dryRun },
      );
      if (dryRun) {
        setUndoPreview(report);
        setUndoApplied(null);
      } else {
        setUndoApplied(report);
        setUndoPreview(null);
      }
    } catch (failure) {
      setWriteError(errorText(failure));
    } finally {
      setWriteBusy(false);
    }
  }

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

  const data = summary.data;
  const counts = data?.counts;
  const pending = data?.pendingCandidates ?? 0;

  return (
    <>

      {summary.error !== null && <ErrorNote>{summary.error}</ErrorNote>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {writeError !== null && <ErrorNote>{writeError}</ErrorNote>}

      {data === null ? (
        summary.loading ? (
          <Loading label="reading the metadata summary" />
        ) : (
          <Empty title="The metadata summary could not be read">
            The server did not answer. Check that it is running and that the metadata routes are
            deployed, then reload this page.
          </Empty>
        )
      ) : (
        <details>
          <summary>Provider health and metadata coverage</summary>
          <Card title="Metadata states" subtitle="One row per subject, cached or waiting">
            <div className="chip-row">
              {STATES.map((state) => (
                <span className="chip" key={state}>
                  {state} · {counts?.[state] ?? 0}
                </span>
              ))}
            </div>
            <div className="small faint" style={{ marginTop: 10 }}>
              <strong style={{ color: "var(--muted)" }}>stale</strong> means a provider outage or
              an empty answer; the old value is kept. <strong style={{ color: "var(--muted)" }}>review</strong>{" "}
              means a conflict or a fuzzy match is waiting for a person.
            </div>
          </Card>

          <div className="grid grid-2">
            <Stat
              label="Missing artwork"
              value={data.missingArtwork}
              tone="amber"
              hint="no poster reference; the card shows initials"
            />
            <Stat label="Pending candidates" value={pending} tone="blue" hint="waiting for a decision" />
          </div>

          <Card
            title="Providers"
            subtitle="Whether the online fallback can answer right now"
            actions={pending > 0 ? <Button small onClick={onReview}>Review matches</Button> : undefined}
          >
            {data.providers.length === 0 ? (
              <Empty title="No metadata provider is configured">
                Local NFO and sidecar art still fill the catalog. Add TMDB in Settings to fill the
                gaps online.
              </Empty>
            ) : (
              <Table label="Metadata providers">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Available</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {data.providers.map((provider) => (
                    <tr key={provider.id}>
                      <td className="mono small">{provider.id}</td>
                      <td>
                        <Badge tone={provider.available ? "approved" : "rejected"}>
                          {provider.available ? "available" : "unavailable"}
                        </Badge>
                      </td>
                      <td className="small muted">{provider.reason ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </details>
      )}

      <Card
        title="Refresh metadata"
        subtitle="Saves catalog metadata, review matches, and NFO/artwork when library writes are on"
        actions={
          <Button small onClick={() => void refresh()} disabled={busy || activeRefresh !== null}>
            {busy ? "Refreshing…" : "Refresh metadata"}
          </Button>
        }
      >
        <p className="small faint" style={{ marginTop: 0 }}>
          Refresh checks every title, saves updated catalog metadata and queues review matches.
          When <Link href={SETTINGS_METADATA_HREF}>Settings → Metadata &amp; artwork</Link> has
          library metadata writes on, the same run then writes NFO and artwork files; with the
          switch off the catalog is still updated and your library files are left untouched. For
          music, this sweep saves catalog metadata and copies cached cover art; embedded MP3/FLAC
          tags and album.nfo/album.json are written by <strong>Music enrichment</strong> below
          using MusicBrainz. This follows the browser request and stops if you leave the page. For
          an unattended sweep, use{" "}
          <Link href={SCHEDULED_TASKS_HREF}>Settings → Scheduled tasks</Link> and leave the{" "}
          <strong>Metadata refresh</strong> job on its schedule.
        </p>
        {backgroundRefresh !== null && (
          <>
            <p className="small muted" style={{ marginTop: 0 }}>
              A metadata refresh is already running. Wait for it to finish before starting another.
            </p>
            <ActiveRefreshPanel active={backgroundRefresh} elapsedMs={elapsedMs} />
          </>
        )}
        {refreshProgress !== null && (
          <RefreshProgressPanel progress={refreshProgress} elapsedMs={elapsedMs} />
        )}
        {lastRefresh === null && refreshProgress === null && backgroundRefresh === null && (
          <div className="small faint">
            No refresh has run in this tab yet. The latest completed run is also listed under{" "}
            <Link href={SCHEDULED_TASKS_HREF}>Settings → Scheduled tasks</Link>.
          </div>
        )}
        {lastRefresh !== null && (
          <>
            <div className="divider" />
            <div className="field-label" style={{ marginBottom: 6 }}>Latest result</div>
            <ReportView report={lastRefresh} />
          </>
        )}
      </Card>

      <Card
        title="Music enrichment"
        subtitle="MusicBrainz matching, embedded MP3/FLAC tags and album sidecars"
      >
        <MusicEnrichmentPanel onChanged={onChanged} />
      </Card>

      <Card
        title="Write NFO and artwork"
        subtitle="Preview first; writes stay off until the library metadata switch is enabled"
        actions={
          <>
            <Button small onClick={() => void writeMetadata(true)} disabled={writeBusy}>
              {writeBusy ? "Working…" : "Preview write"}
            </Button>
            {writePreview !== null && (
              <Button small variant="primary" onClick={() => void writeMetadata(false)} disabled={writeBusy}>
                Apply write
              </Button>
            )}
          </>
        }
      >
        <p className="small muted">Writes Kodi/TMM-style NFO files and Jellyfin-named poster, fanart, clearlogo and optional banner/landscape artwork beside your media. Run Refresh metadata first so titles have actor, genre and artwork facts; titles without rich details are refused instead of replacing an NFO with a skeleton. Preview reads cached artwork only and Apply fetches missing provider images. Existing files are backed up before replacement and local sidecar art is kept.</p>
        {writePreview === null && writeApplied === null && (
          <div className="small faint">No write has been previewed in this tab yet.</div>
        )}
        {writePreview !== null && (
          <>
            <div className="field-label" style={{ marginBottom: 6 }}>Preview</div>
            <WriteReportView report={writePreview} applied={false} />
          </>
        )}
        {writeApplied !== null && (
          <>
            <div className="divider" />
            <div className="field-label" style={{ marginBottom: 6 }}>Applied</div>
            <WriteReportView report={writeApplied} applied />
            {writeApplied.runId !== null && (
              <div className="toolbar" style={{ marginTop: 10 }}>
                <Button
                  small
                  onClick={() => void undoWrite(writeApplied.runId as string, true)}
                  disabled={writeBusy}
                >
                  Preview undo
                </Button>
                {undoPreview !== null && (
                  <Button
                    small
                    variant="primary"
                    onClick={() => void undoWrite(writeApplied.runId as string, false)}
                    disabled={writeBusy}
                  >
                    Apply undo
                  </Button>
                )}
              </div>
            )}
            {undoPreview !== null && (
              <div className="small muted" style={{ marginTop: 8 }}>
                Undo preview: {undoPreview.counts.undone} planned, {undoPreview.counts.refused} refused.
              </div>
            )}
            {undoApplied !== null && (
              <div className="small" style={{ marginTop: 8, color: "var(--green)" }}>
                Undone: {undoApplied.counts.undone} files, {undoApplied.counts.refused} refused.
              </div>
            )}
          </>
        )}
      </Card>

      <Card
        title="Local artwork cache"
        subtitle="Provider images kept outside your media folders for fast, offline posters"
      >
        <p className="small muted" style={{ marginTop: 0 }}>
          This cache stores provider images on disk separately from your media library. Pages load
          posters from here, and NFO/artwork writes copy them into media folders instead of
          downloading them again. Enable it and set its limits under{" "}
          <Link href={SETTINGS_METADATA_HREF}>Settings → Metadata &amp; artwork</Link>.
        </p>
        <ArtworkCachePanel />
      </Card>
    </>
  );
}
