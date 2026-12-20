"use client";

/**
 * Music enrichment: the MusicBrainz-backed queue that writes embedded MP3/FLAC
 * tags and album.nfo/album.json/cover sidecars. A metadata refresh only fills
 * the catalog and copies artwork; this card is the explicit path for music
 * metadata writes and for reverting one album's enrichment writes.
 */

import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { SCHEDULED_TASKS_HREF } from "../../lib/jobs";
import { invalidateApi, useApi } from "../../lib/useApi";
import {
  Badge,
  Button,
  ErrorNote,
  Table,
  formatDate,
} from "../ui";
import type {
  MusicEnrichBackfillResponse,
  MusicEnrichQueueResponse,
  MusicEnrichQueueRowView,
  MusicEnrichRevertReport,
} from "../../lib/types";
import Link from "next/link";

const ENRICH_PATH = "/api/library/music/enrich";
const REVERT_PATH = `${ENRICH_PATH}/revert`;
const QUEUE_PATH = `${ENRICH_PATH}?order=recent&limit=50`;
const BACKFILL_PAGE_LIMIT = 500;

const STATUS_ORDER = ["pending", "running", "review", "done", "failed", "skipped"] as const;
const STATUS_LABEL: Record<(typeof STATUS_ORDER)[number], string> = {
  pending: "queued",
  running: "running",
  review: "needs attention",
  done: "done",
  failed: "failed",
  skipped: "skipped",
};

function statusTone(status: string): "approved" | "rejected" | "deferred" | "neutral" {
  if (status === "done") return "approved";
  if (status === "failed") return "rejected";
  if (status === "review" || status === "pending" || status === "running") return "deferred";
  return "neutral";
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function RevertPlan({
  plan,
  busy,
  onApply,
  onCancel,
}: {
  plan: MusicEnrichRevertReport;
  busy: boolean;
  onApply: () => void;
  onCancel: () => void;
}) {
  const canRevert = plan.dryRun && plan.counts.planned > 0;
  return (
    <div className="card" role="status">
      <div className="card-body stack">
        <div className="toolbar">
          <strong className="small">Revert {plan.catalogKey}</strong>
          <Badge tone={plan.dryRun ? "deferred" : "approved"}>
            {plan.dryRun ? "revert preview" : "reverted"}
          </Badge>
          <span className="small muted">
            {plural(plan.counts.planned, "step")} planned · {plural(plan.counts.reverted, "step")} reverted ·{" "}
            {plural(plan.counts.refused, "step")} refused · {plural(plan.counts.failed, "step")} failed
          </span>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Tag files are restored from their byte-identical backups and album sidecars are undone only
          while their bytes still match what enrichment wrote.
        </p>
        {plan.steps.length === 0 ? (
          <div className="small faint">Nothing in this run needs reverting.</div>
        ) : (
          <Table label="Music enrichment revert steps">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Path</th>
                <th>Outcome</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {plan.steps.map((step, index) => (
                <tr key={`${step.kind}:${step.path}:${index}`}>
                  <td className="mono small">{step.kind}</td>
                  <td className="mono small">{step.path}</td>
                  <td>
                    <Badge
                      tone={
                        step.outcome === "refused" || step.outcome === "failed"
                          ? "rejected"
                          : step.outcome === "reverted"
                            ? "approved"
                            : "deferred"
                      }
                    >
                      {step.outcome}
                    </Badge>
                  </td>
                  <td className="small muted">{step.reason ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className="toolbar">
          {canRevert && (
            <Button small variant="primary" onClick={onApply} disabled={busy}>
              {busy ? "Reverting…" : "Revert now"}
            </Button>
          )}
          <Button small variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}

export function MusicEnrichmentPanel({ onChanged }: { onChanged: () => void }) {
  const queue = useApi<MusicEnrichQueueResponse>(QUEUE_PATH);
  const [busy, setBusy] = useState<"preview" | "queue" | "revert" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<MusicEnrichBackfillResponse | null>(null);
  const [revertPlan, setRevertPlan] = useState<MusicEnrichRevertReport | null>(null);

  async function previewQueue(): Promise<void> {
    if (busy !== null) return;
    setBusy("preview");
    setError(null);
    setMessage(null);
    try {
      const result = await apiJson<MusicEnrichBackfillResponse>(ENRICH_PATH, "POST", {
        mode: "backfill",
        dryRun: true,
        limit: BACKFILL_PAGE_LIMIT,
        offset: 0,
      });
      setPreview(result);
      setMessage(
        result.matched === 0
          ? "No music albums with files are available to queue."
          : result.eligible === 0
            ? `All ${plural(result.matched, "album")} with files are already tracked; nothing new to queue.`
            : `Found ${plural(result.matched, "album")} with files; ${plural(result.eligible, "album")} still need queueing. The first ${plural(result.scanned, "album")} are checked.`,
      );
    } catch (failure) {
      setPreview(null);
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function queueAll(): Promise<void> {
    if (busy !== null) return;
    setBusy("queue");
    setError(null);
    let offset = 0;
    let queued = 0;
    let matched = preview?.matched ?? 0;
    try {
      for (let page = 0; page < 100; page += 1) {
        const result = await apiJson<MusicEnrichBackfillResponse>(ENRICH_PATH, "POST", {
          mode: "backfill",
          dryRun: false,
          confirm: true,
          limit: BACKFILL_PAGE_LIMIT,
          offset,
        });
        queued += result.queued;
        matched = result.matched;
        if (result.complete || result.nextOffset === null) break;
        offset = result.nextOffset;
      }
      setPreview(null);
      setMessage(
        queued === 0
          ? `No untracked albums were queued (${plural(matched, "album")} with files are already tracked).`
          : `Queued ${plural(queued, "album")} for music enrichment (${plural(matched, "album")} with files). ` +
              "The music-enrich job processes queued albums in the background; see Settings → Scheduled tasks for its next run.",
      );
      queue.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function previewRevert(row: MusicEnrichQueueRowView): Promise<void> {
    if (busy !== null || row.runId === null) return;
    setBusy("revert");
    setError(null);
    setMessage(null);
    try {
      const plan = await apiJson<MusicEnrichRevertReport>(REVERT_PATH, "POST", {
        catalogKey: row.catalogKey,
        runId: row.runId,
        dryRun: true,
      });
      setRevertPlan(plan);
    } catch (failure) {
      setRevertPlan(null);
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function applyRevert(): Promise<void> {
    if (busy !== null || revertPlan === null) return;
    setBusy("revert");
    setError(null);
    try {
      const result = await apiJson<MusicEnrichRevertReport>(REVERT_PATH, "POST", {
        catalogKey: revertPlan.catalogKey,
        runId: revertPlan.runId,
        dryRun: false,
      });
      setRevertPlan(null);
      setMessage(
        `Reverted ${plural(result.counts.reverted, "step")} for ${result.catalogKey}` +
          (result.counts.refused > 0 ? `; ${plural(result.counts.refused, "step")} refused` : "") +
          (result.counts.failed > 0 ? `; ${plural(result.counts.failed, "step")} failed` : "") +
          ".",
      );
      invalidateApi("/api/recovery");
      queue.reload();
      onChanged();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  const data = queue.data;
  const counts = data?.counts;
  const rows = data?.rows ?? [];
  const tracked = counts === undefined ? 0 : STATUS_ORDER.reduce((sum, status) => sum + counts[status], 0);

  return (
    <div className="stack">
      {queue.error !== null && <ErrorNote>{queue.error}</ErrorNote>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {message !== null && (
        <p className="small" role="status" style={{ margin: 0 }}>
          {message}
        </p>
      )}

      <p className="small muted" style={{ margin: 0 }}>
        MusicBrainz resolution writes embedded MP3/FLAC tags plus album.nfo, album.json and cover
        art according to your music settings. When both write switches are off, queued albums settle
        as skipped and files stay untouched. Reverting an album restores tag backups and removes or
        restores its enrichment sidecars.
      </p>

      {data === null ? (
        queue.loading ? (
          <div className="small faint">Reading the music enrichment queue…</div>
        ) : (
          <div className="small faint">The music enrichment queue could not be read.</div>
        )
      ) : (
        <>
          <div className="chip-row">
            <span className="chip">albums with files · {data.albums}</span>
            <span className="chip">not queued · {data.untracked}</span>
            {STATUS_ORDER.map((status) =>
              counts !== undefined && counts[status] > 0 ? (
                <span className="chip" key={status}>
                  {STATUS_LABEL[status]} · {counts[status]}
                </span>
              ) : null,
            )}
            <Badge tone={data.writeTags ? "approved" : "deferred"}>
              music.write_tags {data.writeTags ? "on" : "off"}
            </Badge>
            <Badge tone={data.writeMetadata ? "approved" : "deferred"}>
              library.write_metadata {data.writeMetadata ? "on" : "off"}
            </Badge>
          </div>

          {!data.writeTags && (
            <p className="small muted" style={{ margin: 0 }}>
              Embedded tags are refused until <code>music.write_tags</code> is on under Settings →
              Music.
            </p>
          )}

          <div className="toolbar">
            <Button small onClick={() => void previewQueue()} disabled={busy !== null}>
              {busy === "preview" ? "Checking…" : "Preview queue"}
            </Button>
            <Button
              small
              variant="ghost"
              onClick={() => queue.reload()}
              disabled={queue.loading || busy !== null}
            >
              Refresh
            </Button>
            {preview !== null && preview.eligible > 0 && (
              <Button
                small
                variant="primary"
                onClick={() => void queueAll()}
                disabled={busy !== null}
              >
                {busy === "queue" ? "Queueing…" : `Queue all ${plural(preview.eligible, "album")}`}
              </Button>
            )}
            {preview !== null && (
              <Button
                small
                variant="ghost"
                onClick={() => setPreview(null)}
                disabled={busy !== null}
              >
                Cancel
              </Button>
            )}
            <Link className="small muted" href={SCHEDULED_TASKS_HREF}>
              Scheduled tasks
            </Link>
          </div>

          {revertPlan !== null && (
            <RevertPlan
              plan={revertPlan}
              busy={busy === "revert"}
              onApply={() => void applyRevert()}
              onCancel={() => setRevertPlan(null)}
            />
          )}

          {rows.length === 0 ? (
            <div className="small faint">
              No albums are queued yet. Preview and queue all albums with files to enrich the
              existing library.
            </div>
          ) : (
            <>
              <Table label="Music enrichment queue">
                <thead>
                  <tr>
                    <th>Album</th>
                    <th>Status</th>
                    <th>Attempts</th>
                    <th>Release</th>
                    <th>Last error</th>
                    <th>Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.catalogKey}>
                      <td className="mono small">{row.catalogKey}</td>
                      <td>
                        <Badge tone={statusTone(row.status)}>{STATUS_LABEL[row.status]}</Badge>
                      </td>
                      <td className="mono small">{row.attempts}</td>
                      <td className="mono small">{row.releaseMbid ?? "—"}</td>
                      <td className="small muted">{row.lastError ?? "—"}</td>
                      <td className="small nowrap">{formatDate(row.updatedAt)}</td>
                      <td>
                        {row.runId !== null && row.status !== "pending" && row.status !== "running" ? (
                          <Button
                            small
                            variant="ghost"
                            onClick={() => void previewRevert(row)}
                            disabled={busy !== null}
                          >
                            Preview revert
                          </Button>
                        ) : (
                          <span className="small faint">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <div className="small faint">
                Showing the latest {rows.length} of {plural(tracked, "queued album")}.
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
