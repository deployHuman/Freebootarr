"use client";

/**
 * The poster catalog.
 *
 * This is a projection, not a second inventory: every card is a subject the
 * server derived from placements, wanted items and policy. The page never
 * writes anything except a policy, and a policy is a verb about a title, not a
 * change to a file. Selection only exists to apply one verb to several titles;
 * there is no destructive action here.
 */

import Link from "next/link";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ApiError, apiJson, errorText } from "../lib/api";
import { formatGroupBytes } from "../lib/bytes";
import { useApi } from "../lib/useApi";
import { useCatalogFeed } from "../lib/useCatalogFeed";
import { Collection, LayoutControl, SelectionBar, TitleDrawer, type Layout, type MediaTile } from "./media-collection/MediaCollection";
import type { MediaScope } from "./media-switcher/MediaSwitcher";
import { FileDetails } from "./library/LibraryFiles";
import styles from "./library/library.module.css";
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
} from "./ui";
import type {
  CatalogStatus,
  CatalogTitleRow,
  CatalogTracking,
  LibraryCatalogDetailResponse,
  LibraryPolicyResponse,
  LibraryRow,
  MediaType,
} from "../lib/types";

type CatalogSort = "recent" | "title" | "year" | "priority" | "size";

const STATUS_FILTERS: readonly { value: "" | CatalogStatus; label: string }[] = [
  { value: "", label: "Any status" },
  { value: "owned", label: "Owned" },
  { value: "partial", label: "Partial" },
  { value: "missing", label: "Missing" },
  { value: "never", label: "Never" },
];

const SORTS: readonly { value: CatalogSort; label: string }[] = [
  { value: "recent", label: "Recently added" },
  { value: "title", label: "Title" },
  { value: "year", label: "Year" },
  { value: "priority", label: "Priority" },
  { value: "size", label: "Size" },
];

type TrackingOption = { readonly value: CatalogTracking; readonly label: string };

const TRACKING_STOP: readonly TrackingOption[] = [
  { value: "never", label: "Never — exclude from discovery, keep the files" },
  { value: "owned", label: "Owned — keep what exists, no pursuit" },
];

// Forward is a TV-series verb: a film or a release group has no future seasons
// and the policy route refuses `future` for them. The non-TV choice that
// pursues a missing copy is `all` — shown as Wanted — which is what the
// library backfill reads.
const TRACKING_BY_MEDIA: Readonly<Record<MediaType, readonly TrackingOption[]>> = {
  tv: [
    ...TRACKING_STOP,
    { value: "future", label: "Forward — from my latest season onward" },
    { value: "all", label: "All — backfill missing episodes and seasons, pursue forward" },
  ],
  movie: [
    ...TRACKING_STOP,
    { value: "all", label: "Wanted — add a missing copy to Wanted" },
  ],
  music: [
    ...TRACKING_STOP,
    { value: "all", label: "Wanted — add a missing release to Wanted" },
  ],
};

// A bulk selection may mix media types, so Forward is offered only when every
// selected title is a TV series.
function bulkTrackingOptions(onlyTv: boolean): readonly TrackingOption[] {
  if (onlyTv) return TRACKING_BY_MEDIA.tv;
  return [
    ...TRACKING_STOP,
    { value: "all", label: "All — backfill missing items and pursue future ones" },
  ];
}

function trackingHelp(media: MediaType): string {
  if (media === "tv") {
    return "Forward pursues aired seasons after the latest season you own or have wanted. All also adds missing whole seasons as season packs and missing episodes inside seasons you already have. The scheduled series-tracking job refreshes tracked TV series.";
  }
  if (media === "music") {
    return "Wanted lets the library backfill add a missing release to Wanted and lets music discovery promote new releases. Owned pursues nothing; Never hides the title from discovery. Nothing runs on a schedule for tracked music.";
  }
  return "Wanted lets the library backfill add a missing movie to Wanted, where acquisition searches for a release. Owned keeps the file and pursues nothing; Never hides the title from discovery. Nothing runs on a schedule for tracked movies.";
}

const STATUS_TONE: Record<CatalogStatus, string> = {
  owned: "approved",
  partial: "deferred",
  wanted: "neutral",
  missing: "rejected",
  never: "planned",
};

const MEDIA_LABEL: Record<MediaType, string> = {
  movie: "Movie",
  tv: "TV",
  music: "Music",
};

function titleTile(row: CatalogTitleRow): MediaTile {
  const labels = [
    MEDIA_LABEL[row.mediaType], row.year, fileLabel(row.fileCount),
    row.wantedCount > 0 ? `${row.wantedCount} wanted` : null,
    row.favourite ? "Favourite" : null,
  ];
  return {
    id: row.catalogKey,
    title: row.name,
    media: row.mediaType,
    image: row.poster === null || row.poster.kind === "none"
      ? null : `/api/artwork/${encodeURIComponent(row.catalogKey)}/poster`,
    description: labels.filter((value) => value !== null).join(" · "),
    badge: { label: row.status[0]?.toUpperCase() + row.status.slice(1), tone: STATUS_TONE[row.status] },
  };
}

function fileLabel(count: number): string {
  return `${count} file${count === 1 ? "" : "s"}`;
}

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? filePath;
}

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

function policyFailureText(failure: unknown): string {
  if (failure instanceof ApiError && failure.status === 404) {
    return "This server does not serve the catalog policy route yet, so nothing was saved. The change can be retried once that route is deployed.";
  }
  return errorText(failure);
}

function patchPolicy(
  catalogKey: string,
  body: { tracking: CatalogTracking; favourite: boolean },
): Promise<LibraryPolicyResponse> {
  return apiJson<LibraryPolicyResponse>(
    `/api/library/policy/${encodeURIComponent(catalogKey)}`,
    "PATCH",
    body,
  );
}

function CatalogTitleDrawer({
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

export function LibraryCollection({ media, onResetMedia, selected, setSelected, revision, onScan, onReview }: {
  media: MediaScope;
  onResetMedia: () => void;
  selected: ReadonlySet<string>;
  setSelected: Dispatch<SetStateAction<ReadonlySet<string>>>;
  revision: number;
  onScan: () => void;
  onReview: (key: string) => void;
}) {
  const [status, setStatus] = useState<"" | CatalogStatus>("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<CatalogSort>("recent");
  const [layout, setLayout] = useState<Layout>("grid");
  const [showFilters, setShowFilters] = useState(false);
  const [includeUnowned, setIncludeUnowned] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [openTile, setOpenTile] = useState<MediaTile | null>(null);
  const [bulkTracking, setBulkTracking] = useState<CatalogTracking>("owned");
  const [bulkFavourite, setBulkFavourite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);

  // The feed appends batches; the offset and batch size are its business.
  const params = new URLSearchParams({ sort });
  if (!includeUnowned) params.set("withFiles", "true");
  if (media !== "all") params.set("mediaType", media);
  if (status !== "") params.set("status", status);
  if (query.trim() !== "") params.set("q", query.trim());

  const feed = useCatalogFeed(`/api/library/catalog?${params.toString()}`);
  const rows = feed.titles;
  const selectedRows = rows.filter((row) => selected.has(row.catalogKey));
  const bulkOptions = bulkTrackingOptions(
    selectedRows.length > 0 && selectedRows.every((row) => row.mediaType === "tv"),
  );
  const bulkTrackingValue: CatalogTracking = bulkOptions.some(
    (entry) => entry.value === bulkTracking,
  )
    ? bulkTracking
    : "owned";
  const filtersActive = media !== "all" || status !== "" || query.trim() !== "" || includeUnowned;
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const lastRevision = useRef(revision);
  useEffect(() => {
    if (lastRevision.current !== revision) {
      lastRevision.current = revision;
      feed.refresh();
    }
  }, [revision, feed.refresh]);

  // A new query empties the wall; a tick on the old wall must not ride along
  // into a bulk apply against different titles.
  function resetSelection(): void {
    setSelected(new Set());
  }

  // Lazy loading: the same control a keyboard user reaches is the sentinel a
  // scroll reaches, so there is one path, not a click handler and an observer.
  useEffect(() => {
    const node = moreRef.current;
    if (
      node === null ||
      feed.busy ||
      feed.moreBusy ||
      feed.exhausted ||
      feed.moreError !== null ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) feed.loadMore();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [feed.loadMore, feed.busy, feed.moreBusy, feed.exhausted, feed.moreError]);

  function clearFilters(): void {
    onResetMedia();
    setStatus("");
    setQuery("");
    setIncludeUnowned(false);
    resetSelection();
  }

  function toggleSelected(catalogKey: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(catalogKey)) next.delete(catalogKey);
      else next.add(catalogKey);
      return next;
    });
  }

  function toggleSelecting(): void {
    if (selecting) resetSelection();
    setSelecting(!selecting);
    setBulkMessage(null);
    setBulkError(null);
  }

  async function applyBulk(): Promise<void> {
    if (selected.size === 0) return;
    setBusy(true);
    setBulkError(null);
    setBulkMessage(null);
    const keys = [...selected];
    // Each title is its own policy row and its own request, so one refusal does
    // not roll back the rest. The failures are named, not folded into a count.
    const outcomes = await Promise.all(
      keys.map(async (key) => {
        try {
          await patchPolicy(key, { tracking: bulkTrackingValue, favourite: bulkFavourite });
          return null;
        } catch (failure) {
          return `${key}: ${policyFailureText(failure)}`;
        }
      }),
    );
    const failures = outcomes.filter((outcome): outcome is string => outcome !== null);
    const saved = keys.length - failures.length;
    setBusy(false);
    if (saved > 0) {
      setBulkMessage(
        `Applied tracking ${bulkTrackingValue}${bulkFavourite ? " and favourite" : ""} to ${saved} title${saved === 1 ? "" : "s"}.`,
      );
      // A refused title stays ticked, so the retry is the same list minus the
      // rows that already saved.
      const savedKeys = new Set(keys.filter((_, index) => outcomes[index] === null));
      setSelected((current) => new Set([...current].filter((key) => !savedKeys.has(key))));
      feed.refresh();
    }
    if (failures.length > 0) {
      setBulkError(
        `${failures.length} title${failures.length === 1 ? "" : "s"} could not be updated. ${failures[0] ?? ""}`,
      );
    }
  }

  const emptyLibrary = rows.length === 0 && !filtersActive;

  return (
    <div className={styles.workspace}>
      {feed.error !== null && <ErrorNote>{feed.error}</ErrorNote>}

      <div className={`toolbar ${styles.toolbar}`}>
        <input className={`input ${styles.search}`} type="search" value={query}
          aria-label="Search your library" placeholder="Search your library"
          onChange={(event) => { setQuery(event.target.value); resetSelection(); }} />
        <Button small ariaExpanded={showFilters} onClick={() => setShowFilters(!showFilters)}>Filters</Button>
        <LayoutControl layout={layout} onChange={setLayout} />
        <Button small onClick={toggleSelecting} disabled={busy}>{selecting ? "Done selecting" : "Select"}</Button>
      </div>
      {showFilters && (
        <div className={`toolbar ${styles.toolbar}`}>
            <Field label="Status">
              <select className="select" value={status} onChange={(event) => {
                setStatus(STATUS_FILTERS.find((option) => option.value === event.target.value)?.value ?? "");
                resetSelection();
              }}>
                {STATUS_FILTERS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
              </select>
            </Field>
            <Field label="Sort">
              <select
                className="select"
                value={sort}
                onChange={(event) => {
                  setSort(SORTS.find((option) => option.value === event.target.value)?.value ?? "recent");
                  resetSelection();
                }}
              >
                {SORTS.map((entry) => (
                  <option key={entry.value} value={entry.value}>{entry.label}</option>
                ))}
              </select>
            </Field>
            <label className={`small ${styles.checkLabel}`}>
              <input type="checkbox" checked={includeUnowned} onChange={(event) => {
                setIncludeUnowned(event.target.checked);
                resetSelection();
              }} />
              Include titles without local files
            </label>
        </div>
      )}

      {!feed.loaded ? (
        feed.busy ? (
          <Loading label="reading the catalog" />
        ) : (
          <Empty title="The catalog could not be read">
            The server did not answer. Check that it is running and that the catalog route is
            deployed, then reload this page.
          </Empty>
        )
      ) : emptyLibrary ? (
        <Empty title="No local titles yet">
          <p style={{ marginBottom: 12 }}>
            A scan finds what is already on disk; an import adds what arrives. Either one fills
            this catalog.
          </p>
          <Button small variant="primary" onClick={onScan}>Scan your library</Button>
        </Empty>
      ) : rows.length === 0 ? (
        <Empty title="Nothing matches">
          <p style={{ marginBottom: 12 }}>
            No title matches these filters. Widen the status, change the media type or clear the
            search.
          </p>
          <Button small onClick={clearFilters}>Clear filters</Button>
        </Empty>
      ) : (
        <>
          <Collection label="Library titles" tiles={rows.map(titleTile)} layout={layout} onOpen={setOpenTile}
            select={selecting ? (tile) => ({
              checked: selected.has(tile.id), disabled: busy, onToggle: () => toggleSelected(tile.id),
            }) : undefined} />

          <div className={styles.more}>
            {feed.moreError !== null ? (
              <>
                <ErrorNote>{feed.moreError}</ErrorNote>
                <Button small onClick={() => feed.loadMore()}>Try again</Button>
              </>
            ) : feed.exhausted ? (
              <span className="small faint">End of the list.</span>
            ) : (
              <button
                ref={moreRef}
                type="button"
                className="button small"
                disabled={feed.moreBusy}
                onClick={() => feed.loadMore()}
              >
                {feed.moreBusy ? "Loading more…" : "Load more"}
              </button>
            )}
          </div>
        </>
      )}

      {selecting && (
        <SelectionBar sticky label="Bulk policy">
          <strong>{selected.size} selected</strong>
          <label className="small">
            Tracking{" "}
            <select
              className="select"
              value={bulkTrackingValue}
              onChange={(event) => setBulkTracking(event.target.value as CatalogTracking)}
            >
              {bulkOptions.map((entry) => (
                <option key={entry.value} value={entry.value}>{entry.label}</option>
              ))}
            </select>
          </label>
          <label className="small">
            <input
              type="checkbox"
              checked={bulkFavourite}
              onChange={(event) => setBulkFavourite(event.target.checked)}
            />{" "}
            Favourite
          </label>
          <Button small onClick={() => void applyBulk()} disabled={busy || selected.size === 0}>
            {busy ? "Applying…" : "Apply to selected"}
          </Button>
          <Button small variant="ghost" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
            Clear
          </Button>
          {bulkMessage !== null && <span className="small" role="status">{bulkMessage}</span>}
          {bulkError !== null && <span className="small" role="alert" style={{ color: "var(--red)" }}>{bulkError}</span>}
        </SelectionBar>
      )}

      {openTile !== null && (
        <CatalogTitleDrawer
          tile={openTile}
          onClose={() => setOpenTile(null)}
          onChanged={feed.refresh}
          onReview={(key) => { setOpenTile(null); onReview(key); }}
        />
      )}
    </div>
  );
}
