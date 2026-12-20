"use client";

/**
 * Live and finished refresh progress views: the bar, the current title and the
 * outcome chips, for a refresh running in this tab or in the background.
 */

import { elapsedText } from "../../../lib/duration";
import type { MetadataRefreshActivityView } from "../../../lib/types";
import {
  ACTIVE_REFRESH_ORIGIN,
  FILE_WORDS,
  OUTCOME_LABELS,
  PROGRESS_LABELS,
  REFRESH_STATUS,
  TITLE_WORDS,
  WRITE_CHIP_ORDER,
  WRITE_PHASE_LABEL,
  countText,
  mediaKindLabel,
  outcomeEntries,
  outcomeText,
  progressNumbers,
  titlesWord,
} from "./metadataModel";
import type {
  RefreshCounts,
  RefreshProgressView,
  RefreshSubject,
  WriteCounts,
} from "./metadataModel";

export function RefreshOutcomeChips({ counts }: { counts: RefreshCounts }) {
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

export function WriteCountsChips({ write }: { write: WriteCounts }) {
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

export function RefreshProgressPanel({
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

export function ActiveRefreshPanel({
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
