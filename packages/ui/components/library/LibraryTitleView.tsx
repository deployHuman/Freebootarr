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
import { FILE_ORIGIN_LABEL, METADATA_STATE_LABEL } from "../../lib/libraryLabels";
import type {
  CatalogTracking,
  LibraryCatalogDetailResponse,
  LibraryRow,
  LibraryTitleMetadataView,
} from "../../lib/types";
import { Badge, Button, Empty, ErrorNote, Field, KeyValue, Loading, formatDate } from "../ui";
import { FileDetails } from "./LibraryFiles";
import styles from "./library.module.css";
import {
  TitleBackBar,
  TitleDetailLayout,
  TitleSection,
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

function episodeLabel(season: number | null, episode: number | null): string | null {
  if (episode === null) return null;
  return `S${String(season ?? 0).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

function FileRow({
  file, episode, onOpen,
}: {
  file: LibraryRow;
  episode?: string | null;
  onOpen: () => void;
}) {
  const name = baseName(file.path);
  return (
    <li className={styles.titleFileRow}>
      {episode !== null && episode !== undefined && (
        <span className={styles.titleFileEpisode}>{episode}</span>
      )}
      <button
        type="button"
        className={styles.titleFileMain}
        onClick={onOpen}
        aria-label={name}
        title={file.path}
      >
        <span className={styles.titleFileName}>{name}</span>
        <span className={styles.titleFilePath}>{file.path}</span>
      </button>
      <div className={styles.titleFileMeta}>
        <Badge tone={file.quality === null ? "neutral" : "ready"}>
          {file.quality === null ? "Unrated" : file.quality.label}
        </Badge>
        <Badge tone={file.origin === "adopted" ? "approved" : "neutral"}>
          {FILE_ORIGIN_LABEL[file.origin]}
        </Badge>
      </div>
    </li>
  );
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
        `Policy saved: tracking ${result.policy.tracking}${result.policy.favourite ? ", favourite" : ""}.`,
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
      {title.metadataState === "review" && <Badge tone="deferred">Needs review</Badge>}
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
      <TitleSection title="Library policy">
        <div className={styles.titlePanel}>
          <div className={styles.titlePolicyGrid}>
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
            <label className={styles.titleFavouriteOption}>
              <input
                type="checkbox"
                aria-label="Favourite"
                checked={favouriteValue}
                onChange={(event) => setFavourite(event.target.checked)}
              />
              <span className={styles.titleFavouriteText}>
                <strong>Favourite</strong>
                <span className="small muted">Wins ties between equal releases; quality checks still apply.</span>
              </span>
            </label>
            <div className={styles.titlePolicyAction}>
              <Button variant="primary" onClick={() => void save()} disabled={busy}>
                {busy ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </div>
          {message !== null && <p className={styles.titleInlineStatus} role="status">{message}</p>}
          {error !== null && <ErrorNote>{error}</ErrorNote>}
          <p className={styles.titlePanelHelp}>{trackingHelp(mediaType)}</p>
        </div>
      </TitleSection>

      {mediaType === "music" && (
        <TitleSection title="Music enrichment">
          <div className={styles.titlePanel}>
            {musicEnrichment === null ? (
              <p className={styles.titlePanelHelp}>Not queued for music enrichment yet.</p>
            ) : (
              <>
                <div className={styles.titleEnrichmentRow}>
                  <Badge tone={MUSIC_ENRICHMENT_STATUS_TONE[musicEnrichment.status]}>
                    {MUSIC_ENRICHMENT_STATUS_LABEL[musicEnrichment.status]}
                  </Badge>
                  {musicEnrichment.releaseMbid !== null && (
                    <span className="mono small">{musicEnrichment.releaseMbid}</span>
                  )}
                  <span className="small faint">Updated {formatDate(musicEnrichment.updatedAt)}</span>
                </div>
                {musicEnrichment.lastError !== null && (
                  <p className={styles.titlePanelHelp}>{musicEnrichment.lastError}</p>
                )}
              </>
            )}
            <div className={styles.titleLinks}>
              <Link href="/library/?panel=metadata">Open Music enrichment</Link>
              {" · "}
              <Link href="/library/?panel=music-enrichment">Needs attention</Link>
            </div>
          </div>
        </TitleSection>
      )}

      <TitleSection
        title={fileId === null ? "Files" : "File details"}
        action={fileId !== null ? (
          <Button small variant="ghost" onClick={() => setFileId(null)}>Back to title</Button>
        ) : data.files.length > 0 ? (
          <Badge tone="neutral">
            {data.files.length} {data.files.length === 1 ? "file" : "files"}
          </Badge>
        ) : undefined}
      >
        {fileId !== null ? (
          <div className={styles.titlePanel}>
            <FileDetails key={fileId} id={fileId} />
          </div>
        ) : data.files.length === 0 ? (
          <div className={styles.titlePanel}>
            <p className={styles.titlePanelHelp}>No local files yet.</p>
          </div>
        ) : mediaType === "tv" ? (
          <div className={styles.titleSeasonList}>
            {seasonGroups.map((group) => (
              <details
                key={group.season ?? "none"}
                className={styles.titleSeasonGroup}
                open={seasonGroups.length === 1}
              >
                <summary className={styles.titleSeasonSummary}>
                  <span className={styles.titleSeasonName}>{seasonLabel(group.season)}</span>
                  <span className={styles.titleSeasonMeta}>
                    {fileLabel(group.episodes.length)} · {formatGroupBytes(group.bytes)}
                  </span>
                </summary>
                <ul className={styles.titleFileList}>
                  {group.episodes.map(({ file, episode }) => (
                    <FileRow
                      key={file.id}
                      file={file}
                      episode={episodeLabel(group.season, episode)}
                      onOpen={() => setFileId(file.id)}
                    />
                  ))}
                </ul>
              </details>
            ))}
          </div>
        ) : (
          <ul className={styles.titleFileList}>
            {data.files.map((file) => (
              <FileRow key={file.id} file={file} onOpen={() => setFileId(file.id)} />
            ))}
          </ul>
        )}
      </TitleSection>

      <details className={styles.titleDetailsPanel}>
        <summary>Library details</summary>
        <KeyValue items={[
          ["Catalog key", title.catalogKey],
          ["Metadata", METADATA_STATE_LABEL[title.metadataState]],
          ["Quality", title.qualityLabels.join(", ") || "—"],
          ["Local files", String(data.files.length)],
        ]} />
      </details>
    </TitleDetailLayout>
  );
}
