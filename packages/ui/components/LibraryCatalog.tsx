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

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useCatalogFeed } from "../lib/useCatalogFeed";
import { Collection, LayoutControl, SelectionBar, type Layout, type MediaTile } from "./media-collection/MediaCollection";
import type { MediaScope } from "./media-switcher/MediaSwitcher";
import styles from "./library/library.module.css";
import { Button, Empty, ErrorNote, Field, Loading } from "./ui";
import type { CatalogStatus, CatalogTitleRow, CatalogTracking } from "../lib/types";
import {
  bulkTrackingOptions,
  patchPolicy,
  policyFailureText,
  trackingName,
  type PolicyPatch,
} from "./library/CatalogPolicy";
import { titleOverlay, titleTile } from "./library/CatalogTile";
import { CatalogTitleDrawer } from "./library/CatalogTitleDrawer";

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
  const [acting, setActing] = useState<string | null>(null);
  const [tileNotice, setTileNotice] = useState<string | null>(null);
  const [tileError, setTileError] = useState<string | null>(null);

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

  async function applyPolicy(row: CatalogTitleRow, update: PolicyPatch): Promise<void> {
    if (acting !== null) return;
    setActing(row.catalogKey);
    setTileNotice(null);
    setTileError(null);
    try {
      const result = await patchPolicy(row.catalogKey, update);
      const saved = result.policy;
      setTileNotice(
        update.tracking !== undefined && update.favourite !== undefined
          ? `${row.name}: saved tracking ${trackingName(row.mediaType, saved.tracking)}${saved.favourite ? ", favourite" : ""}.`
          : update.favourite !== undefined
            ? `${row.name} ${saved.favourite ? "is now a favourite" : "is no longer a favourite"}.`
            : `${row.name}: tracking set to ${trackingName(row.mediaType, saved.tracking)}.`,
      );
      feed.refresh();
    } catch (failure) {
      setTileError(`${row.name}: ${policyFailureText(failure)}`);
    } finally {
      setActing(null);
    }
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
  const rowByKey = new Map(rows.map((row) => [row.catalogKey, row]));
  const overlay = selecting ? undefined : (tile: MediaTile) => {
    const row = rowByKey.get(tile.id);
    return row === undefined ? undefined : titleOverlay(row, {
      busy: acting === row.catalogKey,
      onTrack: (target, tracking) => void applyPolicy(target, { tracking }),
      onFavourite: (target) => void applyPolicy(target, { favourite: !target.favourite }),
      onFixMatch: (target) => onReview(target.catalogKey),
    });
  };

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

      {tileNotice !== null && <p className="small" role="status">{tileNotice}</p>}
      {tileError !== null && <ErrorNote>{tileError}</ErrorNote>}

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
            overlay={overlay}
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
