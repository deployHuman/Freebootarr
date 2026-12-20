"use client";

/**
 * Needs attention → Music enrichment.
 *
 * The queue row is the durable feedback for an enrichment attempt: a review
 * result names why matching stopped, while a partial write lists the files or
 * sidecars that were refused. Showing it beside metadata matches and
 * unidentified files keeps every "a person needs to look" state in one place.
 */

import Link from "next/link";
import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import { asNumberOr, asRecordOrEmpty } from "../../lib/values";
import { Badge, Button, Empty, ErrorNote, Loading, Table, formatDate } from "../ui";
import type {
  MusicEnrichBackfillResponse,
  MusicEnrichQueueResponse,
  MusicEnrichQueueRowView,
} from "../../lib/types";

const ATTENTION_PATH = "/api/library/music/enrich?attention=true&order=recent&limit=100";

interface CandidateView {
  readonly releaseId: string;
  readonly title: string;
  readonly artist: string;
  readonly date: string | null;
  readonly trackCount: number;
  readonly score: number;
}

interface FileView {
  readonly path: string;
  readonly matched: boolean;
}

interface DetailView {
  readonly reason: string | null;
  readonly release: string | null;
  readonly counts: {
    readonly files: number;
    readonly matched: number;
    readonly tagsWritten: number;
    readonly tagsSkipped: number;
    readonly tagsRefused: number;
    readonly tagsFailed: number;
    readonly artifactsWritten: number;
    readonly artifactsRefused: number;
  } | null;
  readonly candidates: readonly CandidateView[];
  readonly unmatched: readonly FileView[];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function detailOf(row: MusicEnrichQueueRowView): DetailView {
  const detail = asRecordOrEmpty(row.detail);
  const countsRecord = asRecordOrEmpty(detail.counts);
  const counts =
    Object.keys(countsRecord).length === 0
      ? null
      : {
          files: asNumberOr(countsRecord.files, 0),
          matched: asNumberOr(countsRecord.matched, 0),
          tagsWritten: asNumberOr(countsRecord.tagsWritten, 0),
          tagsSkipped: asNumberOr(countsRecord.tagsSkipped, 0),
          tagsRefused: asNumberOr(countsRecord.tagsRefused, 0),
          tagsFailed: asNumberOr(countsRecord.tagsFailed, 0),
          artifactsWritten: asNumberOr(countsRecord.artifactsWritten, 0),
          artifactsRefused: asNumberOr(countsRecord.artifactsRefused, 0),
        };
  const releaseRecord = asRecordOrEmpty(detail.release);
  const releaseTitle = text(releaseRecord.title);
  const releaseArtist = text(releaseRecord.artist);
  const release =
    releaseTitle === null
      ? null
      : releaseArtist === null
        ? releaseTitle
        : `${releaseArtist} — ${releaseTitle}`;
  const candidates = (Array.isArray(detail.candidates) ? detail.candidates : [])
    .map((entry): CandidateView | null => {
      const item = asRecordOrEmpty(entry);
      const releaseId = text(item.releaseId);
      const title = text(item.title);
      if (releaseId === null || title === null) return null;
      return {
        releaseId,
        title,
        artist: text(item.artist) ?? "Unknown artist",
        date: text(item.date),
        trackCount: asNumberOr(item.trackCount, 0),
        score: asNumberOr(item.score, 0),
      };
    })
    .filter((entry): entry is CandidateView => entry !== null);
  const unmatched = (Array.isArray(detail.files) ? detail.files : [])
    .map((entry): FileView | null => {
      const item = asRecordOrEmpty(entry);
      const path = text(item.path);
      if (path === null) return null;
      return { path, matched: item.matched !== null && item.matched !== undefined };
    })
    .filter((entry): entry is FileView => entry !== null && !entry.matched);
  return {
    reason: text(detail.reason),
    release,
    counts,
    candidates,
    unmatched,
  };
}

function statusLabel(status: MusicEnrichQueueRowView["status"]): string {
  if (status === "review") return "needs attention";
  if (status === "failed") return "failed";
  return status;
}

function statusTone(status: MusicEnrichQueueRowView["status"]): "rejected" | "deferred" {
  return status === "failed" ? "rejected" : "deferred";
}

export function MusicEnrichmentAttention() {
  const queue = useApi<MusicEnrichQueueResponse>(ATTENTION_PATH);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = queue.data?.rows ?? [];

  async function queueAgain(row: MusicEnrichQueueRowView): Promise<void> {
    if (busyKey !== null) return;
    setBusyKey(row.catalogKey);
    setError(null);
    setMessage(null);
    try {
      await apiJson<MusicEnrichBackfillResponse>("/api/library/music/enrich", "POST", {
        mode: "backfill",
        dryRun: false,
        confirm: true,
        requeue: true,
        catalogKeys: [row.catalogKey],
      });
      setMessage(`Queued ${row.catalogKey} for another enrichment attempt.`);
      queue.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="stack">
      {queue.error !== null && <ErrorNote>{queue.error}</ErrorNote>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {message !== null && (
        <p className="small" role="status" style={{ margin: 0 }}>
          {message}
        </p>
      )}
      <div className="toolbar">
        <span className="small muted">
          Albums whose enrichment stopped for review or left files/sidecars unwritten.
        </span>
        <Button small variant="ghost" onClick={() => queue.reload()} disabled={queue.loading}>
          {queue.loading ? "Refreshing…" : "Refresh"}
        </Button>
        <Link className="small muted" href="/library/?panel=metadata">
          Music enrichment tools
        </Link>
      </div>
      {queue.loading && queue.data === null ? (
        <Loading label="Loading music enrichment attention" />
      ) : queue.data !== null && rows.length === 0 ? (
        <Empty title="Nothing needs attention">
          Music enrichment has no albums waiting for review or with refused writes.
        </Empty>
      ) : (
        <div className="stack">
          {rows.map((row) => {
            const detail = detailOf(row);
            const counts = detail.counts;
            return (
              <div className="card" role="status" key={row.catalogKey}>
                <div className="card-body stack">
                  <div className="toolbar">
                    <strong className="mono small">{row.catalogKey}</strong>
                    <Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>
                    {detail.release !== null && (
                      <span className="small muted">{detail.release}</span>
                    )}
                    <span className="small faint">updated {formatDate(row.updatedAt)}</span>
                    <span className="spacer" />
                    <Button
                      small
                      variant="ghost"
                      disabled={busyKey !== null}
                      onClick={() => void queueAgain(row)}
                    >
                      {busyKey === row.catalogKey ? "Queueing…" : "Queue again"}
                    </Button>
                  </div>
                  <p className="small" style={{ margin: 0 }}>
                    {row.lastError ?? detail.reason ?? "No reason was recorded."}
                  </p>
                  {counts !== null && (
                    <div className="small muted">
                      {counts.matched} of {counts.files} files matched · tags: {counts.tagsWritten} written,{" "}
                      {counts.tagsSkipped} skipped, {counts.tagsRefused} refused, {counts.tagsFailed} failed ·{" "}
                      sidecars: {counts.artifactsWritten} written, {counts.artifactsRefused} refused
                    </div>
                  )}
                  {row.runId !== null && (
                    <div className="small faint">
                      A revert preview is available in Music enrichment tools for this run.
                    </div>
                  )}
                  {detail.unmatched.length > 0 && (
                    <details>
                      <summary className="small">
                        Unmatched files ({detail.unmatched.length})
                      </summary>
                      <ul className="small mono">
                        {detail.unmatched.map((file) => (
                          <li key={file.path}>{file.path}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {detail.candidates.length > 0 && (
                    <details>
                      <summary className="small">
                        Candidate releases ({detail.candidates.length})
                      </summary>
                      <Table label="MusicBrainz candidate releases">
                        <thead>
                          <tr>
                            <th>Release</th>
                            <th>Title</th>
                            <th>Artist</th>
                            <th>Date</th>
                            <th>Tracks</th>
                            <th>Score</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.candidates.map((candidate) => (
                            <tr key={candidate.releaseId}>
                              <td className="mono small">{candidate.releaseId}</td>
                              <td className="small">{candidate.title}</td>
                              <td className="small">{candidate.artist}</td>
                              <td className="small">{candidate.date ?? "—"}</td>
                              <td className="mono small">{candidate.trackCount}</td>
                              <td className="mono small">{candidate.score}</td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </details>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
