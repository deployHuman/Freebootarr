"use client";

import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import type {
  LibraryCatalogDetailResponse,
  LibraryMetadataCandidateView,
  LibraryReviewResponse,
  LibraryReviewSearchResponse,
} from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { Collection, DetailDrawer, MediaArtwork, type MediaTile } from "../media-collection/MediaCollection";
import { Button, Card, Empty, ErrorNote, KeyValue, Loading } from "../ui";
import styles from "./library.module.css";

const PAGE_SIZE = 50;

function reviewUrl(offset: number, catalogKey?: string): string {
  const params = new URLSearchParams({ state: "pending", limit: String(PAGE_SIZE) });
  if (offset > 0) params.set("offset", String(offset));
  if (catalogKey !== undefined) params.set("catalogKey", catalogKey);
  return `/api/library/review?${params}`;
}

function tmdbPoster(path: string | null): string | null {
  return path !== null && path.startsWith("/") && !path.includes("..")
    ? `https://image.tmdb.org/t/p/w342${path}`
    : null;
}

function initialsOf(name: string): string {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((word) => word.charAt(0)).join("");
  return initials.length === 0 ? "?" : initials.toUpperCase();
}

function evidenceValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value) && value.length === 0) return "—";
  if (typeof value === "object" && Object.keys(value).length === 0) return "—";
  return JSON.stringify(value);
}

type Decision = "accept" | "reject" | "never" | "search";
const OUTCOMES = { accept: "Matched to", reject: "Rejected", never: "Blocked" } as const;
const MEDIA = { movie: "Movie", tv: "TV series", music: "Music" } as const;
const METADATA_STATES = {
  local: "Local metadata",
  online: "Online metadata",
  partial: "Partial metadata",
  stale: "Stale metadata",
  missing: "No metadata",
  review: "Awaiting review",
} as const;

function MatchReview({ catalogKey, fallbackTitle, onChanged }: {
  catalogKey: string;
  fallbackTitle?: string;
  onChanged: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const review = useApi<LibraryReviewResponse>(reviewUrl(offset, catalogKey));
  const detail = useApi<LibraryCatalogDetailResponse>(
    `/api/library/catalog/${encodeURIComponent(catalogKey)}`,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(candidate: LibraryMetadataCandidateView, decision: Decision) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const path = `/api/library/review/${candidate.id}/${decision}`;
      if (decision === "search") {
        const result = await apiJson<LibraryReviewSearchResponse>(path, "POST", {});
        setMessage(`Found ${result.found} matches for “${result.query}”; ${result.written} new.` +
          (result.warnings.length > 0 ? ` ${result.warnings.join(" ")}` : ""));
      } else {
        await apiJson(path, "POST", {});
        setMessage(`${OUTCOMES[decision]} “${candidate.name}”.`);
        if (decision === "accept") detail.reload();
      }
      if (offset === 0) review.reload();
      else setOffset(0);
      onChanged();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const candidates = review.data?.candidates ?? [];
  const first = candidates[0];
  const search = candidates.find((candidate) => candidate.mediaType !== "music");
  const title = detail.data?.title ?? null;
  const displayName = title?.name ?? first?.subjectName ?? fallbackTitle ?? "Library title";
  const mediaType = title?.mediaType ?? first?.mediaType ?? "tv";
  const evidenceYear =
    first !== undefined && typeof first.evidence.year === "number" ? first.evidence.year : null;
  const summaryTile: MediaTile = {
    id: catalogKey,
    title: displayName,
    media: mediaType,
    image: tmdbPoster(first?.posterPath ?? null) ??
      (title !== null && title.poster !== null && title.poster.kind !== "none"
        ? `/api/artwork/${encodeURIComponent(catalogKey)}/poster`
        : null),
    description: [
      title?.year ?? evidenceYear,
      MEDIA[mediaType],
      title === null ? null : METADATA_STATES[title.metadataState],
    ].filter((entry) => entry !== null).join(" · "),
  };
  return (
    <div className={styles.workspace}>
      {review.error !== null && <ErrorNote>{review.error}</ErrorNote>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {message !== null && <div role="status">{message}</div>}
      {review.loading && review.data === null ? <Loading label="Loading matches" /> :
        review.data !== null && first === undefined && <Empty title="No pending matches for this title" />}
      {(first !== undefined || title !== null) && (
        <div className={styles.reviewSummary}>
          <MediaArtwork tile={summaryTile} />
          <div className={styles.reviewSummaryText}>
            <strong>Library title: {displayName}</strong>
            <span className="small muted">
              {summaryTile.description !== "" ? `${summaryTile.description}. ` : ""}
              No match has been confirmed from these suggestions.
            </span>
            {title?.overview !== null && title?.overview !== undefined && title.overview !== "" && (
              <p className="small muted">{title.overview}</p>
            )}
          </div>
          {search && (
            <Button small disabled={busy || review.loading} onClick={() => void act(search, "search")}>
              Search again
            </Button>
          )}
        </div>
      )}
      {candidates.map((candidate) => {
        const poster = tmdbPoster(candidate.posterPath);
        const originalTitle =
          candidate.originalTitle !== null && candidate.originalTitle !== candidate.name
            ? candidate.originalTitle
            : null;
        const subtitle = [
          candidate.year,
          MEDIA[candidate.mediaType],
          candidate.provider,
          candidate.source === "local" ? "From local metadata" : null,
          candidate.score === null ? null : `score ${candidate.score.toFixed(2)}`,
        ].filter((entry) => entry !== null).join(" · ");
        return (
          <Card key={candidate.id} title={candidate.name} subtitle={subtitle}
            actions={<Button small variant="primary" disabled={busy || review.loading}
              onClick={() => void act(candidate, "accept")}>Use this match</Button>}>
            <div className={styles.candidateBody}>
              {poster !== null ? (
                <img className={styles.candidatePoster} src={poster} alt="" loading="lazy"
                  referrerPolicy="no-referrer" />
              ) : (
                <span className={`${styles.candidatePoster} ${styles.candidatePosterEmpty}`} aria-hidden="true">
                  {initialsOf(candidate.name)}
                </span>
              )}
              <div className={styles.candidateText}>
                {originalTitle !== null && (
                  <p className="small muted">Original title: {originalTitle}</p>
                )}
                {candidate.overview !== null && candidate.overview !== "" && (
                  <p className="small muted">{candidate.overview}</p>
                )}
                <details>
                  <summary>Other actions and match evidence</summary>
                  <div className="toolbar">
                    <Button small disabled={busy || review.loading}
                      onClick={() => void act(candidate, "reject")}>Not a match</Button>
                    <Button small disabled={busy || review.loading}
                      onClick={() => void act(candidate, "never")}>Never suggest this match</Button>
                  </div>
                  <KeyValue items={[
                    ["Provider ID", candidate.providerId],
                    ...Object.entries(candidate.evidence).map(([name, value]): [string, string] => [
                      name, evidenceValue(value),
                    ]),
                  ]} />
                </details>
              </div>
            </div>
          </Card>
        );
      })}
      {review.data && (offset > 0 || review.data.page.returned === review.data.page.limit) && (
        <div className="toolbar">
          <Button small disabled={offset === 0 || review.loading || busy}
            onClick={() => setOffset(Math.max(0, offset - (review.data?.page.limit ?? PAGE_SIZE)))}>Previous matches</Button>
          <Button small disabled={review.data.page.returned < review.data.page.limit || review.loading || busy}
            onClick={() => setOffset(offset + (review.data?.page.limit ?? PAGE_SIZE))}>Next matches</Button>
        </div>
      )}
    </div>
  );
}

export function LibraryReview({ focus, onChanged, onClear, onMetadata }: {
  focus: string | null;
  onChanged: () => void;
  onClear: () => void;
  onMetadata: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [earlier, setEarlier] = useState<LibraryMetadataCandidateView[]>([]);
  const [open, setOpen] = useState<MediaTile | null>(null);
  const review = useApi<LibraryReviewResponse>(focus === null ? reviewUrl(offset) : null);
  const tiles = new Map<string, MediaTile>();
  const current = review.data?.candidates ?? [];
  for (const candidate of [...earlier, ...current]) {
    const poster = tmdbPoster(candidate.posterPath);
    const existing = tiles.get(candidate.catalogKey);
    if (existing !== undefined) {
      if (existing.image === null && poster !== null) existing.image = poster;
      continue;
    }
    tiles.set(candidate.catalogKey, {
      id: candidate.catalogKey, title: candidate.subjectName, media: candidate.mediaType, image: poster,
      description: [candidate.year, MEDIA[candidate.mediaType], "Check suggested matches"]
        .filter((entry) => entry !== null).join(" · "),
    });
  }

  function refresh() {
    setEarlier([]);
    if (offset === 0) review.reload();
    else setOffset(0);
    onChanged();
  }

  if (focus !== null) {
    return <>
      <Button small onClick={onClear}>All metadata matches</Button>
      <MatchReview key={focus} catalogKey={focus} onChanged={onChanged} />
    </>;
  }

  return (
    <div className={styles.workspace}>
      {review.error !== null && <ErrorNote>{review.error}</ErrorNote>}
      {tiles.size > 0 && <Collection label="Titles to review" tiles={[...tiles.values()]} layout="list" onOpen={setOpen} />}
      {review.loading && <Loading label="Loading metadata matches" />}
      {review.data !== null && tiles.size === 0 && (
        <Empty title="No metadata matches to review">
          <Button small onClick={onMetadata}>Refresh title information</Button>
        </Empty>
      )}
      {review.data !== null && review.data.page.returned === review.data.page.limit && (
        <div>
          <Button small disabled={review.loading} onClick={() => {
            setEarlier([...earlier, ...current]);
            setOffset(offset + (review.data?.page.limit ?? PAGE_SIZE));
          }}>Load more titles</Button>
        </div>
      )}
      {offset > 0 && review.error !== null && <Button small onClick={review.reload}>Retry loading titles</Button>}
      {open && <DetailDrawer title={open.title} onClose={() => setOpen(null)}>
        <MatchReview catalogKey={open.id} fallbackTitle={open.title} onChanged={refresh} />
      </DetailDrawer>}
    </div>
  );
}
