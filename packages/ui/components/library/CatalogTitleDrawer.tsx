"use client";

/**
 * The title drawer: one catalog subject's files and policy, including the
 * season grouping a show is read by.
 */

import Link from "next/link";
import { useState } from "react";
import { formatGroupBytes } from "../../lib/bytes";
import { useApi } from "../../lib/useApi";
import { TitleDrawer, type MediaTile } from "../media-collection/MediaCollection";
import { FileDetails } from "./LibraryFiles";
import styles from "./library.module.css";
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Field,
  KeyValue,
  Loading,
  Table,
  formatDate,
} from "../ui";
import type {
  CatalogTracking,
  LibraryCatalogDetailResponse,
  LibraryRow,
} from "../../lib/types";
import { TRACKING_BY_MEDIA, patchPolicy, policyFailureText, trackingHelp } from "./CatalogPolicy";
import { baseName, fileLabel, titleTile } from "./CatalogTile";

interface EpisodeFile {
  readonly file: LibraryRow;
  readonly episode: number | null;
}

interface SeasonGroup {
  /** Null when neither the row nor its path names a season. */
  readonly season: number | null;
  readonly episodes: readonly EpisodeFile[];
  readonly bytes: number;
}

/**
 * A show is watched by season, never as one 289-row list. The season and
 * episode are already in the row's subject id (`…:s01e02`); a path of
 * `Season 01/` is the fallback for an older row that has no coordinates.
 */
function episodeCoordinates(file: LibraryRow): { season: number | null; episode: number | null } {
  const coordinate = /:s(\d{1,3})e(\d{1,4})$/i.exec(file.subjectId);
  if (coordinate !== null) {
    return { season: Number(coordinate[1]), episode: Number(coordinate[2]) };
  }
  const fromName = /(?:^|[^a-z0-9])s(\d{1,3})[\s._-]*e(\d{1,4})(?![a-z0-9])/i.exec(baseName(file.path));
  const fromPath = /(?:^|[\\/])(?:season|series|s)[\s._-]*(\d{1,3})(?:[\\/]|$)/i.exec(file.path);
  return {
    season:
      fromName !== null
        ? Number(fromName[1])
        : fromPath === null
          ? null
          : Number(fromPath[1]),
    episode: fromName === null ? null : Number(fromName[2]),
  };
}

function groupBySeason(files: readonly LibraryRow[]): SeasonGroup[] {
  const groups = new Map<number | null, EpisodeFile[]>();
  for (const file of files) {
    const { season, episode } = episodeCoordinates(file);
    const list = groups.get(season);
    if (list === undefined) groups.set(season, [{ file, episode }]);
    else list.push({ file, episode });
  }
  return [...groups.entries()]
    .map(([season, episodes]) => ({
      season,
      episodes: [...episodes].sort(
        (left, right) =>
          (left.episode ?? Number.MAX_SAFE_INTEGER) - (right.episode ?? Number.MAX_SAFE_INTEGER) ||
          left.file.path.localeCompare(right.file.path),
      ),
      bytes: episodes.reduce((sum, item) => sum + item.file.sizeBytes, 0),
    }))
    .sort((left, right) =>
      (left.season ?? Number.MAX_SAFE_INTEGER) - (right.season ?? Number.MAX_SAFE_INTEGER),
    );
}

function seasonLabel(season: number | null): string {
  if (season === null) return "No season";
  return season === 0 ? "Specials" : `Season ${season}`;
}

export function CatalogTitleDrawer({
  tile,
  onClose,
  onChanged,
  onReview,
}: {
  tile: MediaTile;
  onClose: () => void;
  onChanged: () => void;
  onReview: (key: string) => void;
}) {
  const detail = useApi<LibraryCatalogDetailResponse>(
    `/api/library/catalog/${encodeURIComponent(tile.id)}`,
  );
  const title = detail.data?.title ?? null;
  const musicEnrichment = detail.data?.musicEnrichment ?? null;
  const seasonGroups = groupBySeason(detail.data?.files ?? []);
  const [tracking, setTracking] = useState<CatalogTracking | null>(null);
  const [favourite, setFavourite] = useState<boolean | null>(null);
  const [fileId, setFileId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mediaType = detail.data?.title.mediaType ?? tile.media;

  // The form falls back to the server's values until a person edits it, so a
  // click can never race the effect that would have seeded a local copy. A
  // non-TV row that still says future (pre-migration) shows as Wanted/all.
  const storedTracking = title?.tracking ?? "owned";
  const trackingValue: CatalogTracking =
    tracking ?? (mediaType !== "tv" && storedTracking === "future" ? "all" : storedTracking);
  const favouriteValue = favourite ?? title?.favourite ?? false;

  async function save(): Promise<void> {
    if (title === null) return;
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

  return (
    <TitleDrawer tile={title === null ? tile : titleTile(title)} onClose={onClose}>
        {detail.error !== null && <ErrorNote>{detail.error}</ErrorNote>}

        {fileId !== null ? (
          <>
            <Button small onClick={() => setFileId(null)}>Back to title</Button>
            <FileDetails key={fileId} id={fileId} />
          </>
        ) : detail.data === null ? (
          detail.loading ? (
            <Loading label="loading the title" />
          ) : (
            <Empty title="This title could not be read">
              The catalog route did not answer. Check that the server is running and that the
              catalog is deployed, then open the card again.
            </Empty>
          )
        ) : (
          <>
            {detail.data.title.overview !== null && detail.data.title.overview.length > 0 && (
              <p className="small muted">{detail.data.title.overview}</p>
            )}
            {(detail.data.title.wantedCount > 0 || detail.data.title.metadataState === "review" ||
              detail.data.candidates.some((candidate) => candidate.state === "pending")) && (
              <div className="toolbar">
                {detail.data.title.wantedCount > 0 && (
                  <Link className="button small" href={`/discover?${new URLSearchParams({
                    view: "wanted", media: detail.data.title.mediaType, title: detail.data.title.catalogKey,
                  })}`}>View in Wanted</Link>
                )}
                {(detail.data.title.metadataState === "review" ||
                  detail.data.candidates.some((candidate) => candidate.state === "pending")) && (
                  <Button small onClick={() => onReview(tile.id)}>Fix match</Button>
                )}
              </div>
            )}

            {detail.data.title.mediaType === "music" && (
              <section aria-label="Music enrichment">
                <div className="field-label" style={{ marginBottom: 6 }}>Music enrichment</div>
                {musicEnrichment === null ? (
                  <div className="small muted">Not queued for music enrichment yet.</div>
                ) : (
                  <>
                    <div className="toolbar">
                      <Badge
                        tone={
                          musicEnrichment.status === "done"
                            ? "approved"
                            : musicEnrichment.status === "failed"
                              ? "rejected"
                              : musicEnrichment.status === "skipped"
                                ? "neutral"
                                : "deferred"
                        }
                      >
                        {musicEnrichment.status === "review" ? "needs attention" : musicEnrichment.status}
                      </Badge>
                      {musicEnrichment.releaseMbid !== null && (
                        <span className="mono small">{musicEnrichment.releaseMbid}</span>
                      )}
                      <span className="small faint">
                        updated {formatDate(musicEnrichment.updatedAt)}
                      </span>
                    </div>
                    {musicEnrichment.lastError !== null && (
                      <div className="small muted" style={{ marginTop: 4 }}>
                        {musicEnrichment.lastError}
                      </div>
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
              {error !== null && <ErrorNote>{error}</ErrorNote>}
              <div className="small faint" style={{ marginTop: 6 }}>
                {trackingHelp(mediaType)}
              </div>
              <div className="small faint" style={{ marginTop: 6 }}>
                Favourite raises priority; it does not bypass a validator or the score floor. A
                metadata refresh never changes a policy — only a person or an explicit migration
                does.
              </div>
            </section>

            <section aria-label="Files">
              <div className="field-label" style={{ marginBottom: 6 }}>
                Files ({detail.data.files.length})
              </div>
              {detail.data.files.length === 0 ? (
                <div className="small muted">
                  No local files yet.
                </div>
              ) : detail.data.title.mediaType === "tv" ? (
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
                                <Button small variant="ghost" onClick={() => setFileId(file.id)}>{baseName(file.path)}</Button>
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
                    {detail.data.files.map((file) => (
                      <tr key={file.id}>
                        <td className="mono small" title={file.path}>
                          <Button small variant="ghost" onClick={() => setFileId(file.id)}>{baseName(file.path)}</Button>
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
                ["Catalog ID", tile.id],
                ["Metadata", detail.data.title.metadataState],
                ["Quality", detail.data.title.qualityLabels.join(", ") || "—"],
              ]} />
            </details>
          </>
        )}
    </TitleDrawer>
  );
}
