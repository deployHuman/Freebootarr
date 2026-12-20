"use client";

import Link from "next/link";
import { sizeLabel } from "../../lib/bytes";
import type { WantedAcquireCandidatePreview } from "../../lib/types";
import { Badge, Button } from "../ui";
import styles from "./discover.module.css";

export function candidateKey(candidate: WantedAcquireCandidatePreview): string {
  return `${candidate.indexerId}:${candidate.guid}`;
}

function siteLabel(candidate: WantedAcquireCandidatePreview): string {
  return candidate.indexerName ?? candidate.indexerId;
}

/** A short human verdict for a rejected release, with the full sentence kept as a tooltip. */
export function rejectionLabel(candidate: WantedAcquireCandidatePreview): string {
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

export function isAlready(candidate: WantedAcquireCandidatePreview): boolean {
  return (candidate.grabbed ?? null) !== null || candidate.inClient === true;
}

export interface GrabResult {
  key: string;
  label: string;
  tone: string;
  message: string | null;
  grabId: string | null;
}

export interface CandidateRowLabels {
  /** Action word for a release that matches the settings. */
  approvedAction?: string;
  /** Action word for a release that needed an override. */
  overrideAction?: string;
  approvedConfirm?: string;
  overrideConfirm?: string;
}

export function CandidateRow({
  candidate,
  confirming,
  grabBusy,
  result,
  onAsk,
  onCancel,
  onConfirm,
  labels,
}: {
  candidate: WantedAcquireCandidatePreview;
  confirming: boolean;
  grabBusy: boolean;
  result: GrabResult | null;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  labels?: CandidateRowLabels;
}) {
  const approvedAction = labels?.approvedAction ?? "Grab";
  const overrideAction = labels?.overrideAction ?? "Grab anyway";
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
                ? labels?.approvedConfirm ??
                  "Grab this release? It will import automatically when the download finishes."
                : labels?.overrideConfirm ??
                  `Grab anyway? This overrides your settings (${verdict}). An approved manual override is recorded and the download will import automatically.`}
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
              {approved ? approvedAction : overrideAction}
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

