"use client";

/**
 * The full-size Library title view: cached metadata, policy, files and music
 * enrichment for one catalog subject.
 */

import Link from "next/link";
import { useState } from "react";
import { formatGroupBytes } from "../../lib/bytes";
import {
  MUSIC_ENRICHMENT_STATUS_LABEL,
  MUSIC_ENRICHMENT_STATUS_TONE,
} from "../../lib/musicEnrichmentStatus";
import { useApi } from "../../lib/useApi";
import type {
  CatalogTracking,
  LibraryCatalogDetailResponse,
  LibraryTitleMetadataView,
} from "../../lib/types";
import { Badge, Button, Empty, ErrorNote, Field, KeyValue, Loading, Table, formatDate } from "../ui";
import { FileDetails } from "./LibraryFiles";
import styles from "./library.module.css";
import {
  TitleBackBar,
  TitleDetailLayout,
  type TitleArtworkOption,
} from "../title/TitleDetailLayout";
import { ratingText, screenFacts } from "../title/titleFacts";
import {
  TRACKING_BY_MEDIA,
  patchPolicy,
  policyFailureText,
  trackingHelp,
} from "./CatalogPolicy";
import { STATUS_TONE, baseName, fileLabel, wantedHref } from "./CatalogTile";
import { groupBySeason, seasonLabel } from "./titleFilesModel";

function artworkUrls(
  catalogKey: string,
  title: LibraryCatalogDetailResponse["title"],
  metadata: LibraryTitleMetadataView | null | undefined,
) {
  const base = `/api/artwork/${encodeURIComponent(catalogKey)}`;
  const posterUrl = title.poster !== null && title.poster.kind !== "none" ? `${base}/poster` : null;
  const backdrops: TitleArtworkOption[] = [];
  if (title.backdrop !== null && title.backdrop.kind !== "none") {
    backdrops.push({ id: "backdrop-primary", kind: "backdrop", label: "backdrop 1", url: `${base}/backdrop` });
  }
  const refs = metadata?.artworkRefs ?? [];
  const counts = new Map<string, number>();
  let logoUrl: string | null = null;
  const gallery: TitleArtworkOption[] = [];
  for (const ref of refs) {
    const index = counts.get(ref.kind) ?? 0;
    counts.set(ref.kind, index + 1);
    if (ref.kind === "poster") {
      if (index === 0 && posterUrl !== null) continue;
      gallery.push({
        id: `poster-${index}`,
        kind: "poster",
        label: `Poster ${index + 1}`,
        url: `${base}/poster/${index}`,
      });
      continue;
    }
    if (ref.kind === "backdrop") {
      if (index === 0 && title.backdrop !== null) continue;
      backdrops.push({
        id: `backdrop-${index}`,
        kind: "backdrop",
        label: `backdrop ${backdrops.length + 1}`,
        url: `${base}/backdrop/${index}`,
      });
      continue;
    }
    const url = `${base}/${ref.kind}/${index}`;
    if (ref.kind === "logo" && logoUrl === null) logoUrl = url;
    gallery.push({
      id: `${ref.kind}-${index}`,
      kind: ref.kind === "logo" || ref.kind === "banner" || ref.kind === "clearart" ? "logo" : "poster",
      label: `${ref.kind} ${index + 1}`,
      url,
    });
  }
  const allGallery: TitleArtworkOption[] = [
    ...backdrops,
    ...(posterUrl === null ? [] : [{ id: "poster-primary", kind: "poster" as const, label: "Poster", url: posterUrl }]),
    ...gallery,
  ];
  return { posterUrl, backdrops, gallery: allGallery, logoUrl };
}

export function LibraryTitleView({
  catalogKey, onBack, onReview, onChanged,
}: {
  catalogKey: string;
  onBack: () => void;
  onReview: (key: string) => void;
  onChanged: () => void;
}) {
  const detail = useApi<LibraryCatalogDetailResponse>(
    `/api/library/catalog/${encodeURIComponent(catalogKey)}`,
  );
  const [tracking, setTracking] = useState<CatalogTracking | null>(null);
  const [favourite, setFavourite] = useState<boolean | null>(null);
  const [fileId, setFileId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (detail.data === null) {
    return (
      <TitleBackBar onBack={onBack} label="Back to Library">
        {detail.error !== null && <ErrorNote>{detail.error}</ErrorNote>}
        {detail.loading ? <Loading label="loading the title" /> : (
          <Empty title="This title could not be read">
            The catalog route did not answer. Check that the server is running and that the catalog is
            deployed, then open the card again.
          </Empty>
        )}
      </TitleBackBar>
    );
  }

  const data = detail.data;
  const title = data.title;
  const metadata = data.metadata ?? null;
  const musicEnrichment = data.musicEnrichment ?? null;
  const seasonGroups = groupBySeason(data.files);
  const mediaType = title.mediaType;

  const storedTracking = title.tracking ?? "owned";
  const trackingValue: CatalogTracking =
    tracking ?? (mediaType !== "tv" && storedTracking === "future" ? "all" : storedTracking);
  const favouriteValue = favourite ?? title.favourite ?? false;
  const { posterUrl, backdrops, gallery, logoUrl } = artworkUrls(catalogKey, title, metadata);
  const facts = screenFacts(
    {
      mediaType,
      title: title.name,
      originalTitle: metadata?.originalTitle ?? null,
      directors: metadata?.directors ?? [],
      writers: metadata?.writers ?? [],
      creators: metadata?.creators ?? [],
      studios: metadata?.studios ?? [],
      countries: metadata?.countries ?? [],
      releaseDate: metadata?.releaseDate ?? null,
      endDate: metadata?.endDate ?? null,
      status: metadata?.status ?? null,
      keywords: metadata?.keywords ?? [],
      homepage: metadata?.homepage ?? null,
      imdbId: metadata?.imdbId ?? null,
      tmdbId: metadata?.tmdbId ?? null,
      tvdbId: metadata?.tvdbId ?? null,
    },
    {
      afterStatus: [{ label: "Rating", value: ratingText(metadata?.rating) }],
      ...(metadata?.imdbId == null ? {} : { imdbLabel: metadata.imdbId }),
      tail: [{ label: "Metadata", value: metadata?.state ?? title.metadataState }],
    },
  );

  async function save(): Promise<void> {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await patchPolicy(title.catalogKey, {
        tracking: trackingValue,
        favourite: favouriteValue,
      });
      setMessage(
        `Saved: tracking ${result.policy.tracking}${result.policy.favourite ? ", favourite" : ""}.`,
      );
      onChanged();
      detail.reload();
    } catch (failure) {
      setError(policyFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  const actions = (
    <>
      {title.wantedCount > 0 && (
        <Link className="button small" href={wantedHref(title)}>View in Wanted</Link>
      )}
      {(title.metadataState === "review" ||
        data.candidates.some((candidate) => candidate.state === "pending")) && (
        <Button small onClick={() => onReview(title.catalogKey)}>Fix match</Button>
      )}
    </>
  );

  const status = (
    <>
      <Badge tone={STATUS_TONE[title.status]}>
        {title.status[0]?.toUpperCase() + title.status.slice(1)}
      </Badge>
      {title.wantedCount > 0 && <span className="small">{title.wantedCount} wanted</span>}
      {title.favourite && <Badge tone="ready">Favourite</Badge>}
      <span className="small muted">Metadata: {title.metadataState}</span>
    </>
  );

  return (
    <TitleDetailLayout
      media={mediaType}
      title={title.name}
      year={title.year}
      certification={metadata?.certification ?? null}
      runtimeMinutes={metadata?.runtimeMinutes ?? null}
      rating={metadata?.rating == null ? null : `${metadata.rating.value} / 10`}
      tagline={metadata?.tagline ?? null}
      genres={metadata?.genres ?? []}
      overview={title.overview}
      posterUrl={posterUrl}
      backdrops={backdrops}
      logoUrl={logoUrl}
      facts={facts}
      cast={metadata?.cast ?? []}
      seasons={metadata?.seasons ?? []}
      collection={metadata?.collection ?? null}
      gallery={gallery}
      actions={actions}
      status={status}
      onBack={onBack}
      backLabel="Back to Library"
    >
      {error !== null && <ErrorNote>{error}</ErrorNote>}

      <section aria-label="Policy">
        <div className="field-label" style={{ marginBottom: 6 }}>Policy</div>
        <div className="toolbar">
          <Field label="Tracking">
            <select
              className="select"
              value={trackingValue}
              onChange={(event) => setTracking(event.target.value as CatalogTracking)}
            >
              {TRACKING_BY_MEDIA[mediaType].map((entry) => (
                <option key={entry.value} value={entry.value}>{entry.label}</option>
              ))}
            </select>
          </Field>
          <label className={`small ${styles.checkLabel}`}>
            <input
              type="checkbox"
              checked={favouriteValue}
              onChange={(event) => setFavourite(event.target.checked)}
            />{" "}
            Favourite
          </label>
          <Button small onClick={() => void save()} disabled={busy}>
            {busy ? "Saving…" : "Save policy"}
          </Button>
        </div>
        {message !== null && <div className="small" role="status" style={{ marginTop: 6 }}>{message}</div>}
        <div className="small faint" style={{ marginTop: 6 }}>{trackingHelp(mediaType)}</div>
        <div className="small faint" style={{ marginTop: 6 }}>
          Favourite raises priority; it does not bypass a validator or the score floor. A
          metadata refresh never changes a policy — only a person or an explicit migration
          does.
        </div>
      </section>

      {mediaType === "music" && (
        <section aria-label="Music enrichment">
          <div className="field-label" style={{ marginBottom: 6 }}>Music enrichment</div>
          {musicEnrichment === null ? (
            <div className="small muted">Not queued for music enrichment yet.</div>
          ) : (
            <>
              <div className="toolbar">
                <Badge tone={MUSIC_ENRICHMENT_STATUS_TONE[musicEnrichment.status]}>
                  {MUSIC_ENRICHMENT_STATUS_LABEL[musicEnrichment.status]}
                </Badge>
                {musicEnrichment.releaseMbid !== null && (
                  <span className="mono small">{musicEnrichment.releaseMbid}</span>
                )}
                <span className="small faint">updated {formatDate(musicEnrichment.updatedAt)}</span>
              </div>
              {musicEnrichment.lastError !== null && (
                <div className="small muted" style={{ marginTop: 4 }}>{musicEnrichment.lastError}</div>
              )}
            </>
          )}
          <div className="small faint" style={{ marginTop: 6 }}>
            <Link href="/library/?panel=metadata">Open Music enrichment</Link>
            {" · "}
            <Link href="/library/?panel=music-enrichment">Needs attention</Link>
          </div>
        </section>
      )}

      <section aria-label="Files">
        <div className="field-label" style={{ marginBottom: 6 }}>
          {fileId === null ? `Files (${data.files.length})` : "File"}
        </div>
        {fileId !== null ? (
          <>
            <Button small onClick={() => setFileId(null)}>Back to title</Button>
            <FileDetails key={fileId} id={fileId} />
          </>
        ) : data.files.length === 0 ? (
          <div className="small muted">No local files yet.</div>
        ) : mediaType === "tv" ? (
          <div className="stack" style={{ gap: 10 }}>
            {seasonGroups.map((group) => (
              <details
                key={group.season ?? "none"}
                className={styles.fileGroup}
                open={seasonGroups.length === 1}
              >
                <summary>
                  <span>{seasonLabel(group.season)}</span>
                  <span className="faint small">
                    {fileLabel(group.episodes.length)} · {formatGroupBytes(group.bytes)}
                  </span>
                </summary>
                <Table label={`${seasonLabel(group.season)} files`}>
                  <thead>
                    <tr>
                      <th>Episode</th>
                      <th>File</th>
                      <th>Quality</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.episodes.map(({ file, episode }) => (
                      <tr key={file.id}>
                        <td className="mono small">
                          {episode === null
                            ? "—"
                            : `S${String(group.season ?? 0).padStart(2, "0")}E${String(episode).padStart(2, "0")}`}
                        </td>
                        <td className="mono small" title={file.path}>
                          <Button small variant="ghost" onClick={() => setFileId(file.id)}>
                            {baseName(file.path)}
                          </Button>
                        </td>
                        <td className="small">
                          {file.quality === null ? "—" : file.quality.label}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </details>
            ))}
          </div>
        ) : (
          <Table label="Files for this title">
            <thead>
              <tr>
                <th>Path</th>
                <th>Quality</th>
                <th>Origin</th>
              </tr>
            </thead>
            <tbody>
              {data.files.map((file) => (
                <tr key={file.id}>
                  <td className="mono small" title={file.path}>
                    <Button small variant="ghost" onClick={() => setFileId(file.id)}>
                      {baseName(file.path)}
                    </Button>
                  </td>
                  <td className="small">
                    {file.quality === null
                      ? "—"
                      : `${file.quality.label} (rank ${file.quality.rank})`}
                  </td>
                  <td>
                    <Badge tone={file.origin === "adopted" ? "approved" : "neutral"}>
                      {file.origin}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      <details className={styles.fileGroup}>
        <summary>Technical details</summary>
        <KeyValue items={[
          ["Catalog ID", title.catalogKey],
          ["Metadata", title.metadataState],
          ["Quality", title.qualityLabels.join(", ") || "—"],
          ["Files", `${data.files.length}`],
        ]} />
      </details>
    </TitleDetailLayout>
  );
}
