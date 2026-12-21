"use client";

import { useEffect, useRef, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { sendFeedback } from "../../lib/grab-feedback";
import type {
  WantedAcquireCandidatePreview,
  WantedAcquireReportView,
  WantedCandidateGrabResponse,
} from "../../lib/types";
import { Button, ErrorNote, Loading } from "../ui";
import styles from "./discover.module.css";
import {
  CandidateRow as WantedCandidateRow,
  candidateKey,
  isAlready,
  type GrabResult,
} from "./release-candidates";
import type { WantedItem } from "./wanted-types";

/**
 * The item-scoped manual override: search the sites with the same query,
 * tier order and evaluation the automatic pass uses, then grab a chosen
 * result with an approval decision the importer will accept.
 */
export function WantedItemSearch({
  item,
  onChanged,
  autoStart = false,
}: {
  item: WantedItem;
  onChanged: () => void;
  /** Open the panel and run the scoped search once, for a direct-download flow. */
  autoStart?: boolean | undefined;
}) {
  const [open, setOpen] = useState(autoStart);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WantedAcquireReportView | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [grabBusy, setGrabBusy] = useState<string | null>(null);
  const [grabResult, setGrabResult] = useState<GrabResult | null>(null);
  const started = useRef(false);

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

  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    void runSearch();
  }, [autoStart]);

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
