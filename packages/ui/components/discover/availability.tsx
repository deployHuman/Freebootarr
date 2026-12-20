"use client";

import { useState } from "react";
import Link from "next/link";
import { apiJson, errorText } from "../../lib/api";
import { DISCOVER_AVAILABILITY_OUTCOME } from "../../lib/discoverAvailability";
import { sendFeedback } from "../../lib/grab-feedback";
import type {
  DiscoverAvailabilityCandidateView,
  DiscoverAvailabilityItemView,
  DiscoverAvailabilityResponse,
  DiscoverCardView,
  DiscoverFetchResponse,
} from "../../lib/types";
import { Badge, Button, ErrorNote } from "../ui";
import { CandidateRow, candidateKey, isAlready, rejectionLabel, type GrabResult } from "./release-candidates";
import styles from "./discover.module.css";

function releaseDateText(date: string | null): string | null {
  if (date === null || date.trim() === "") return null;
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (full !== null) {
    const parsed = new Date(Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3])));
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
    }
  }
  return date;
}

function rejectionSummary(candidates: readonly DiscoverAvailabilityCandidateView[]): string | null {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    if (candidate.outcome === "approved" || isAlready(candidate)) continue;
    const label = rejectionLabel(candidate);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts.entries()]
    .map(([label, count]) => (count === 1 ? label : `${label} ×${count}`))
    .join(", ");
}

const FETCH_LABELS = {
  approvedAction: "Fetch",
  overrideAction: "Force fetch",
  approvedConfirm:
    "Fetch this release? It will be added to Wanted and import automatically when the download finishes.",
  overrideConfirm:
    "Force fetch this release? This overrides your settings. It will be added to Wanted and import automatically when the download finishes.",
} as const;

export function AvailabilityPanel({
  card,
  seasonMode,
  bestQuality,
  onFetched,
}: {
  card: Pick<DiscoverCardView, "mediaType" | "providerId" | "catalogKey">;
  seasonMode: "latest" | "all";
  bestQuality: boolean;
  onFetched: (catalogKey: string) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<DiscoverAvailabilityResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [grabBusy, setGrabBusy] = useState<string | null>(null);
  const [grabResult, setGrabResult] = useState<GrabResult | null>(null);

  const check = async (searchAnyway = false): Promise<void> => {
    if (checking || grabBusy !== null) return;
    setChecking(true);
    setError(null);
    setConfirmKey(null);
    try {
      const response = await apiJson<DiscoverAvailabilityResponse>(
        "/api/discover/availability",
        "POST",
        {
          media: card.mediaType,
          tmdbId: card.providerId,
          ...(card.mediaType === "tv" ? { mode: seasonMode } : {}),
          ...(bestQuality ? { quality: "best" } : {}),
          ...(searchAnyway ? { searchAnyway: true } : {}),
        },
      );
      setResult(response);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setChecking(false);
    }
  };

  const fetchCandidate = async (
    candidate: DiscoverAvailabilityCandidateView,
    season: number | null,
  ): Promise<void> => {
    const key = candidateKey(candidate);
    if (grabBusy !== null || confirmKey !== key) return;
    setGrabBusy(key);
    setGrabResult(null);
    try {
      const outcome = await apiJson<DiscoverFetchResponse>("/api/discover/fetch", "POST", {
        media: card.mediaType,
        tmdbId: card.providerId,
        candidate: {
          indexerId: candidate.indexerId,
          guid: candidate.guid,
          title: candidate.title,
        },
        override: candidate.outcome !== "approved",
        confirm: true,
        dryRun: false,
        ...(season === null ? {} : { season }),
        ...(card.mediaType === "tv" ? { mode: seasonMode } : {}),
        ...(bestQuality ? { quality: "best" } : {}),
      });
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
      setGrabResult({
        key,
        label: feedback.label,
        tone: feedback.tone,
        message: outcome.overrideUsed
          ? "Forced fetch recorded as a manual override; it will import automatically."
          : feedback.message,
        grabId: outcome.grab?.id ?? null,
      });
      onFetched(card.catalogKey);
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

  const renderItem = (item: DiscoverAvailabilityItemView) => {
    const approved = item.candidates.filter(
      (candidate) => !isAlready(candidate) && candidate.outcome === "approved",
    );
    const already = item.candidates.filter(isAlready);
    const rejected = item.candidates.filter(
      (candidate) => !isAlready(candidate) && candidate.outcome !== "approved",
    );
    const row = (candidate: DiscoverAvailabilityCandidateView) => {
      const key = candidateKey(candidate);
      return (
        <CandidateRow
          key={key}
          candidate={candidate}
          confirming={confirmKey === key}
          grabBusy={grabBusy !== null}
          result={grabResult?.key === key ? grabResult : null}
          labels={FETCH_LABELS}
          onAsk={() => {
            setConfirmKey(key);
            setGrabResult(null);
          }}
          onCancel={() => setConfirmKey(null)}
          onConfirm={() => void fetchCandidate(candidate, item.season)}
        />
      );
    };
    const reasons = rejectionSummary(rejected);
    const countLabel = item.outcome === "available"
      ? `Found ${item.considered} release${item.considered === 1 ? "" : "s"} on your sites — ${item.approved} match your settings.`
      : item.outcome === "below-quality"
        ? `Found ${item.considered} release${item.considered === 1 ? "" : "s"}, but none match your settings${reasons === null ? "" : ` (${reasons})`}.`
        : item.note ?? "Nothing was found on your sites.";
    return (
      <div className={styles.availabilityItem} key={`${item.season ?? "movie"}:${item.subjectId}`}>
        {item.season !== null && <h4>Season {item.season}</h4>}
        <div className={styles.availabilityLine}>
          <Badge
            tone={
              item.outcome === DISCOVER_AVAILABILITY_OUTCOME.available
                ? "ready"
                : item.outcome === DISCOVER_AVAILABILITY_OUTCOME["below-quality"]
                  ? "deferred"
                  : "neutral"
            }
          >
            {item.outcome === DISCOVER_AVAILABILITY_OUTCOME.available
              ? "Available"
              : item.outcome === DISCOVER_AVAILABILITY_OUTCOME["below-quality"]
                ? "Below your target quality"
                : "No releases found"}
          </Badge>
          <span className="small">{countLabel}</span>
        </div>
        {approved.length > 0 && (
          <ul className={styles.wantedCandidates} aria-label="Matching releases">
            {approved.map(row)}
          </ul>
        )}
        {already.length > 0 && (
          <ul className={styles.wantedCandidates} aria-label="Already grabbed releases">
            {already.map(row)}
          </ul>
        )}
        {rejected.length > 0 && (
          <details
            className={styles.wantedRejected}
            open={approved.length === 0 && already.length === 0}
          >
            <summary>
              {approved.length === 0 && already.length === 0
                ? `Review ${rejected.length} rejected release${rejected.length === 1 ? "" : "s"}`
                : `${rejected.length} rejected release${rejected.length === 1 ? "" : "s"} — force fetch or review`}
            </summary>
            <ul className={styles.wantedCandidates} aria-label="Rejected releases">
              {rejected.map(row)}
            </ul>
          </details>
        )}
      </div>
    );
  };

  const dateLabel = releaseDateText(result?.releaseDate ?? null);
  const notReleased = result?.outcome === DISCOVER_AVAILABILITY_OUTCOME["not-released"];
  const items = result?.items ?? [];

  return (
    <section className={styles.availability} aria-label="Availability">
      <h3>Availability</h3>
      {result === null ? (
        <div className={styles.availabilityLine}>
          <Button small variant="primary" onClick={() => void check()} disabled={checking || grabBusy !== null}>
            {checking ? "Checking your sites…" : "Check availability"}
          </Button>
          <span className="small muted">
            Searches your configured sites for this title. Nothing is searched until you press the button.
          </span>
        </div>
      ) : (
        <div className="stack">
          <div className={styles.availabilityLine}>
            {notReleased ? (
              <>
                <Badge tone="planned">Not released yet</Badge>
                <span className="small">
                  {dateLabel === null ? "Release date unknown" : `Expected ${dateLabel}`} — nothing to fetch yet.
                </span>
              </>
            ) : (
              <span className="small muted">
                {result.title}
                {dateLabel === null ? "" : ` · released ${dateLabel}`}
              </span>
            )}
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {notReleased && (
                <Button small onClick={() => void check(true)} disabled={checking || grabBusy !== null}>
                  {checking ? "Searching…" : "Search sites anyway"}
                </Button>
              )}
              <Button small variant="ghost" onClick={() => void check()} disabled={checking || grabBusy !== null}>
                {checking ? "Checking…" : "Check again"}
              </Button>
            </div>
          </div>
          {checking && <p className="small muted" role="status">Searching your sites…</p>}
          {error !== null && <ErrorNote>{error}</ErrorNote>}
          {!checking && !notReleased && items.length === 0 && (
            <p className="small muted" role="status">
              {result.note ?? "No releases were found on your sites."}
            </p>
          )}
          {!checking && items.map(renderItem)}
          {grabResult !== null && grabResult.grabId !== null && (
            <p className="small" role="status">
              <Link href={`/downloads?q=${encodeURIComponent(grabResult.grabId)}`}>View in Downloads</Link>
            </p>
          )}
        </div>
      )}
      {result === null && error !== null && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}
