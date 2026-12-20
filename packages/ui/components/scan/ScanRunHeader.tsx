"use client";

import { Badge, Button, formatDate, pretty } from "../ui";
import type { LibraryScanImportResponse, LibraryScanView } from "../../lib/types";
import { scanStateTone, scanSummary } from "./scan-model";

/**
 * The open run's state row, the last import's tally and any warnings the walk
 * recorded.
 */
export function ScanRunHeader({
  run,
  attention,
  busy,
  running,
  done,
  unmatchedTotal,
  importResult,
  onReview,
  onImportAllMatched,
}: {
  run: LibraryScanView;
  attention: boolean;
  busy: boolean;
  running: boolean;
  done: boolean;
  unmatchedTotal: number;
  importResult: LibraryScanImportResponse | null;
  onReview?: (() => void) | undefined;
  onImportAllMatched: () => void;
}) {
  return (
    <>
      <div className="toolbar scan-status" style={{ marginBottom: 10 }}>
        <Badge tone={scanStateTone(run.state)}>{run.state}</Badge>
        <span className="small muted">started {formatDate(run.startedAt)}</span>
        <span className="small muted">{scanSummary(run)}</span>
        {run.fingerprint && <Badge tone="neutral">fingerprint</Badge>}
        {run.reason !== null && <span className="small muted">{run.reason}</span>}
        <span className="spacer" />
        {!attention && done && unmatchedTotal > 0 && onReview && (
          <Button small onClick={onReview}>Review {unmatchedTotal} unidentified files</Button>
        )}
        {!attention && !running && (run.counts.byAction.adopt ?? 0) > 0 && (
          <Button small disabled={busy} onClick={() => onImportAllMatched()}>
            {busy ? "Importing…" : `Import all ${run.counts.byAction.adopt ?? 0} matched files`}
          </Button>
        )}
      </div>

      {importResult !== null && (
        <div className="small" style={{ marginBottom: 8 }}>
          Imported {importResult.imported} file{importResult.imported === 1 ? "" : "s"} (
          {importResult.alreadyOwned} already owned, {importResult.refused} refused). Local
          artwork refreshed for {importResult.refreshed.local} title
          {importResult.refreshed.local === 1 ? "" : "s"}.
        </div>
      )}
      {run.warnings.length > 0 && (
        <details style={{ marginBottom: 10 }}>
          <summary className="small">Warnings ({run.warnings.length})</summary>
          <pre className="code" style={{ margin: 0 }}>
            {pretty(run.warnings)}
          </pre>
        </details>
      )}
    </>
  );
}
