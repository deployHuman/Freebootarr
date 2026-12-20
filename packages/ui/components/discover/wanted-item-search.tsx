"use client";

import Link from "next/link";
import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { sizeLabel } from "../../lib/bytes";
import { sendFeedback } from "../../lib/grab-feedback";
import type {
  WantedAcquireCandidatePreview,
  WantedAcquireReportView,
  WantedCandidateGrabResponse,
} from "../../lib/types";
import { Badge, Button, ErrorNote, Loading } from "../ui";
import styles from "./discover.module.css";
import type { WantedItem } from "./wanted-types";

function candidateKey(candidate: WantedAcquireCandidatePreview): string {
  return `${candidate.indexerId}:${candidate.guid}`;
}

function siteLabel(candidate: WantedAcquireCandidatePreview): string {
  return candidate.indexerName ?? candidate.indexerId;
}

/** A short human verdict for a rejected release, with the full sentence kept as a tooltip. */
function rejectionLabel(candidate: WantedAcquireCandidatePreview): string {
  const message = (candidate.reason ?? "").toLowerCase();
  if (candidate.gate === "quality_unknown" || message.includes("quality could not be determined")) {
    return "Quality unknown";
  }
  if (message.includes("quality profile floor")) return "Below quality floor";
  if (message.includes("quality ceiling")) return "Above quality ceiling";
  if (candidate.gate === "seeders_below_min" || message.includes("seeders")) {
    return "Too few seeders";
  }
  if (message.includes("release year")) return "Wrong year";
  if (message.includes("category family")) return "Wrong category";
  if (message.includes("does not match")) return "Title mismatch";
  if (candidate.gate === "already_imported" || message.includes("already_imported")) {
    return "Already imported";
  }
  if (message.includes("already_grabbed")) return "Already grabbed";
  if (candidate.gate === "blocklisted" || message.includes("blocklisted")) return "Blocklisted";
  if (message.includes("attempts_exhausted")) return "Failed attempts exhausted";
  const gate = candidate.gate ?? "";
  if (gate === "") return "Rejected";
  const words = gate.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function qualityLabel(candidate: WantedAcquireCandidatePreview): string | null {
  const rating = candidate.rating;
  if (rating === null || rating.rank < 0 || rating.label.toLowerCase() === "unknown") return null;
  return rating.label;
}

function grabbedLabel(state: string): string {
  switch (state) {
    case "finished":
      return "Already downloaded";
    case "cleaned":
      return "Already imported";
    case "downloading":
    case "stalled":
    case "paused":
    case "sent":
    case "queued":
      return "Already downloading";
    default:
      return "Already grabbed";
  }
}

function isAlready(candidate: WantedAcquireCandidatePreview): boolean {
  return (candidate.grabbed ?? null) !== null || candidate.inClient === true;
}

interface GrabResult {
  key: string;
  label: string;
  tone: string;
  message: string | null;
  grabId: string | null;
}

function WantedCandidateRow({
  candidate,
  confirming,
  grabBusy,
  result,
  onAsk,
  onCancel,
  onConfirm,
}: {
  candidate: WantedAcquireCandidatePreview;
  confirming: boolean;
  grabBusy: boolean;
  result: GrabResult | null;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const approved = candidate.outcome === "approved";
  const grabbed = candidate.grabbed ?? null;
  const already = grabbed !== null || candidate.inClient === true;
  const verdict = already
    ? grabbed !== null
      ? grabbedLabel(grabbed.state)
      : "Already in download client"
    : approved
      ? "Matches settings"
      : rejectionLabel(candidate);
  const badgeTitle =
    grabbed !== null
      ? `Grab ${grabbed.grabId} (${grabbed.state})`
      : candidate.reason ?? undefined;
  const downloadsHref = grabbed !== null
    ? `/downloads?q=${encodeURIComponent(grabbed.grabId)}`
    : `/downloads?view=clients&q=${encodeURIComponent(candidate.title)}`;
  return (
    <li className={styles.wantedCandidate}>
      <div className={styles.wantedCandidateMain}>
        <strong>{candidate.title}</strong>
        <span className="small faint">
          {[
            qualityLabel(candidate),
            sizeLabel(candidate.sizeBytes),
            candidate.seeders === null ? null : `${candidate.seeders} ${candidate.seeders === 1 ? "seeder" : "seeders"}`,
            siteLabel(candidate),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <div className={styles.wantedCandidateAction}>
        {already ? (
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <span title={badgeTitle}>
              <Badge tone="neutral">{verdict}</Badge>
            </span>
            <Link href={downloadsHref}>View in Downloads</Link>
          </div>
        ) : confirming ? (
          <div className={styles.wantedCandidateConfirm}>
            <p className="small muted">
              {approved
                ? "Grab this release? It will import automatically when the download finishes."
                : `Grab anyway? This overrides your settings (${verdict}). An approved manual override is recorded and the download will import automatically.`}
            </p>
            <div className="row" style={{ gap: 6 }}>
              <Button small variant="primary" onClick={onConfirm} disabled={grabBusy}>
                {grabBusy ? "Grabbing…" : approved ? "Confirm grab" : "Confirm override & grab"}
              </Button>
              <Button small onClick={onCancel} disabled={grabBusy}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <span title={badgeTitle}>
              <Badge tone={approved ? "ready" : "deferred"}>{verdict}</Badge>
            </span>
            <Button small onClick={onAsk} disabled={grabBusy}>
              {approved ? "Grab" : "Grab anyway"}
            </Button>
          </div>
        )}
        {result !== null && (
          <div className="stack small" role="status">
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <Badge tone={result.tone}>{result.label}</Badge>
              {result.grabId !== null && (
                <>
                  <span className="mono">{result.grabId}</span>
                  <Link href={`/downloads?q=${encodeURIComponent(result.grabId)}`}>View in Downloads</Link>
                </>
              )}
            </div>
            {result.message !== null && <span>{result.message}</span>}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * The item-scoped manual override: search the sites with the same query,
 * tier order and evaluation the automatic pass uses, then grab a chosen
 * result with an approval decision the importer will accept.
 */
export function WantedItemSearch({
  item,
  onChanged,
}: {
  item: WantedItem;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WantedAcquireReportView | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [grabBusy, setGrabBusy] = useState<string | null>(null);
  const [grabResult, setGrabResult] = useState<GrabResult | null>(null);

  const runSearch = async (): Promise<void> => {
    if (busy || grabBusy !== null) return;
    setBusy(true);
    setError(null);
    setConfirmKey(null);
    try {
      const response = await apiJson<{ report: WantedAcquireReportView }>(
        `/api/wanted/${encodeURIComponent(item.id)}/acquire`,
        "POST",
        { dryRun: true },
      );
      setResult(response.report);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const grab = async (candidate: WantedAcquireCandidatePreview): Promise<void> => {
    const key = candidateKey(candidate);
    if (grabBusy !== null || confirmKey !== key) return;
    setGrabBusy(key);
    setGrabResult(null);
    try {
      const outcome = await apiJson<WantedCandidateGrabResponse>(
        `/api/wanted/${encodeURIComponent(item.id)}/grab`,
        "POST",
        {
          candidate: {
            indexerId: candidate.indexerId,
            guid: candidate.guid,
            title: candidate.title,
          },
          override: candidate.outcome !== "approved",
          confirm: true,
        },
      );
      setConfirmKey(null);
      const feedback =
        outcome.grab === null
          ? { label: "Preview", tone: "neutral", message: null }
          : sendFeedback({
              id: outcome.grab.id,
              state: outcome.grab.state,
              clientItemId: outcome.grab.clientItemId,
              endReason: outcome.grab.endReason,
              endReasonLabel: outcome.grab.endReasonLabel,
              endReasonHint: outcome.grab.endReasonHint,
            });
      const message = outcome.overrideUsed
        ? "Grabbed with a manual override; it will import automatically."
        : feedback.label === "Failed"
          ? feedback.message ?? "The download client refused the grab."
          : feedback.message;
      setGrabResult({
        key,
        label: feedback.label,
        tone: feedback.tone,
        message,
        grabId: outcome.grab?.id ?? null,
      });
      onChanged();
    } catch (failure) {
      setGrabResult({
        key,
        label: "Refused",
        tone: "rejected",
        message: errorText(failure),
        grabId: null,
      });
    } finally {
      setGrabBusy(null);
    }
  };

  const itemReport = result?.items[0] ?? null;

  return (
    <div className={styles.wantedEntrySearch}>
      <Button
        small
        title="Search your sites for this exact title, with the same media type, tiers and quality checks the automatic pass uses"
        onClick={() => {
          if (!open) {
            setOpen(true);
            void runSearch();
          } else {
            setOpen(false);
          }
        }}
        disabled={busy || grabBusy !== null}
      >
        {open ? "Hide site search" : "Find release"}
      </Button>
      {open && (
        <div
          className={styles.wantedEntrySearchPanel}
          role="region"
          aria-label={`Site search for ${item.subjectName}`}
        >
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            <span className="small muted">
              Searching {item.mediaType} sites for “{item.subjectName}”.
            </span>
            <Button small onClick={() => void runSearch()} disabled={busy || grabBusy !== null}>
              {busy ? "Searching…" : "Search again"}
            </Button>
          </div>
          {error !== null && <ErrorNote>{error}</ErrorNote>}
          {busy && <Loading label="Searching your sites" />}
          {!busy && result !== null && !result.wired && (
            <p className="small muted">{result.reason ?? "No configured site can be searched."}</p>
          )}
          {!busy && result !== null && result.wired && itemReport === null && (
            <p className="small muted">The search returned no report for this item.</p>
          )}
          {!busy && itemReport !== null && itemReport.candidates.length === 0 && (
            <p className="small muted">
              {itemReport.reason ?? "No releases were found on your sites."}
            </p>
          )}
          {!busy && itemReport !== null && itemReport.candidates.length > 0 && (() => {
            const alreadyCandidates = itemReport.candidates.filter(isAlready);
            const approvedCandidates = itemReport.candidates.filter(
              (candidate) => !isAlready(candidate) && candidate.outcome === "approved",
            );
            const rejectedCandidates = itemReport.candidates.filter(
              (candidate) => !isAlready(candidate) && candidate.outcome !== "approved",
            );
            const row = (candidate: WantedAcquireCandidatePreview) => {
              const key = candidateKey(candidate);
              return (
                <WantedCandidateRow
                  key={key}
                  candidate={candidate}
                  confirming={confirmKey === key}
                  grabBusy={grabBusy !== null}
                  result={grabResult?.key === key ? grabResult : null}
                  onAsk={() => {
                    setConfirmKey(key);
                    setGrabResult(null);
                  }}
                  onCancel={() => setConfirmKey(null)}
                  onConfirm={() => void grab(candidate)}
                />
              );
            };
            const total = itemReport.candidates.length;
            const plural = (count: number) => (count === 1 ? "" : "s");
            const summary = [
              approvedCandidates.length > 0
                ? `${approvedCandidates.length} matching your settings`
                : "nothing new matches your settings",
              alreadyCandidates.length > 0
                ? `${alreadyCandidates.length} already grabbed`
                : null,
              rejectedCandidates.length > 0
                ? `${rejectedCandidates.length} rejected`
                : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <>
                <p className="small muted">
                  {total} release{plural(total)} found · {summary}
                </p>
                {approvedCandidates.length > 0 && (
                  <ul className={styles.wantedCandidates} aria-label="Matching releases">
                    {approvedCandidates.map(row)}
                  </ul>
                )}
                {alreadyCandidates.length > 0 && (
                  <ul className={styles.wantedCandidates} aria-label="Already grabbed releases">
                    {alreadyCandidates.map(row)}
                  </ul>
                )}
                {rejectedCandidates.length > 0 && (
                  <details
                    className={styles.wantedRejected}
                    open={approvedCandidates.length === 0 && alreadyCandidates.length === 0}
                  >
                    <summary>
                      {approvedCandidates.length === 0 && alreadyCandidates.length === 0
                        ? `Review ${rejectedCandidates.length} rejected release${plural(rejectedCandidates.length)}`
                        : `${rejectedCandidates.length} rejected release${plural(rejectedCandidates.length)} — review or override`}
                    </summary>
                    <ul className={styles.wantedCandidates} aria-label="Rejected releases">
                      {rejectedCandidates.map(row)}
                    </ul>
                  </details>
                )}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
