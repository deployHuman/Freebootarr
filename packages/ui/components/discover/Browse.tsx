"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, apiJson, errorText } from "../../lib/api";
import type { MediaType } from "../../lib/types";
import { refreshDiscovery } from "../../lib/media-quality";
import { Badge, Button, Empty, ErrorNote, Field, Loading, WarningNote, formatRelative, type ActionMenuItem } from "../ui";
import { Collection, SelectionBar, TileActions, type Layout, type TileOverlay } from "../media-collection/MediaCollection";
import styles from "./discover.module.css";
import { useBrowseFeed, screenTile, musicTile, type BrowseTile } from "./BrowseFeed";
import { BrowseDetailDrawer } from "./BrowseDetails";
import type { WantedRunReport } from "./wanted-types";

export function Browse({
  media, layout, selecting, query, sort, genre, onGenre, acquisitionOff, onWanted,
}: {
  media: MediaType;
  layout: Layout;
  selecting: boolean;
  query: string;
  sort: string;
  genre: number | null;
  onGenre: (genre: number | null) => void;
  acquisitionOff: boolean;
  onWanted: (catalogKey: string) => void;
}) {
  const [detail, setDetail] = useState<BrowseTile | null>(null);
  const [modes, setModes] = useState<Record<string, "latest" | "all">>({});
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [futureOnly, setFutureOnly] = useState<Set<string>>(new Set());
  const [bestQuality, setBestQuality] = useState<Set<string>>(new Set());
  const [imdbIds, setImdbIds] = useState<Record<string, string | null>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runErrors, setRunErrors] = useState<readonly { source: string; message: string }[]>([]);

  const {
    shelfId, setShelfId, term, shelves, music, shelfList, shelf, genreName,
    currentFeed, isSearching, defaultMode, provider, moreRef, loadMore,
  } = useBrowseFeed({ media, query, genre });
  const musicTiles = (music.data?.cards ?? [])
    .filter((pick) => pick.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .map(musicTile);
  const baseTiles = media === "music"
    ? musicTiles
    : isSearching ? [] : currentFeed.cards.map(screenTile);
  const tiles = sort === "title" ? [...baseTiles].sort((a, b) => a.title.localeCompare(b.title)) : baseTiles;
  const eligible = tiles.filter((tile) => tile.badge === undefined && !saved.has(tile.id) && !futureOnly.has(tile.id));
  const selectedTiles = eligible.filter((tile) => selected.has(tile.id));

  useEffect(() => {
    setSelected(new Set());
  }, [selecting, shelfId, genre, query, term]);

  const toggle = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const want = async (group: readonly BrowseTile[], quality?: "best", modeOverride?: "latest" | "all") => {
    if (busy || group.length === 0) return;
    if (group.length > 1 && !window.confirm(
      `Add ${group.length} titles to Wanted?${media === "tv" ? " Each show uses its selected season option or your saved default." : ""}${quality === "best" ? " Best quality will be requested." : ""}`,
    )) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    const succeeded = new Set<string>();
    const tracking = new Set<string>();
    const failed: string[] = [];
    let allSeasons = false;
    for (const tile of group) {
      try {
        if (tile.kind === "music") {
          const result = await apiJson<{ item: { state: string } }>("/api/wanted", "POST", {
            domainId: "music.release",
            subjectId: tile.pick.subjectId,
            subjectName: tile.pick.title,
            reason: ["Added from music recommendations.", tile.pick.explanation].filter(Boolean).join(" "),
            ...(quality === "best" ? { quality } : {}),
          });
          if (result.item.state === "ignored" || result.item.state === "imported") {
            throw new Error(`Already ${result.item.state}; manage this entry in Wanted.`);
          }
        } else {
          const mode = modeOverride ?? modes[tile.id] ?? defaultMode;
          const result = await apiJson<{ seasons: readonly number[] }>("/api/discover/want", "POST", {
            media: tile.card.mediaType,
            tmdbId: tile.card.providerId,
            ...(tile.card.mediaType === "tv" ? { mode } : {}),
            ...(quality === "best" ? { quality } : {}),
          });
          if (tile.card.mediaType === "tv" && mode === "all") allSeasons = true;
          if (tile.card.mediaType === "tv" && result.seasons.length === 0) tracking.add(tile.id);
        }
        succeeded.add(tile.id);
      } catch (failure) {
        failed.push(`${tile.title}: ${errorText(failure)}`);
      }
    }
    if (succeeded.size > 0) {
      setSaved((previous) => new Set([...previous, ...[...succeeded].filter((id) => !tracking.has(id))]));
      if (tracking.size > 0) setFutureOnly((previous) => new Set([...previous, ...tracking]));
      setSelected((previous) => new Set([...previous].filter((id) => !succeeded.has(id))));
      setBestQuality((previous) => {
        if (previous.size === 0) return previous;
        const next = new Set(previous);
        for (const id of succeeded) next.delete(id);
        return next;
      });
      setNotice(
        (group.length === 1
          ? tracking.size === 1 ? `Tracking future seasons of ${group[0]?.title}. None have aired yet.` : `Wanted ${group[0]?.title}.`
          : `Added ${succeeded.size - tracking.size} of ${group.length} titles to Wanted.` +
            (tracking.size > 0 ? ` Tracking future seasons for ${tracking.size} more.` : "")) +
        (allSeasons ? " All aired seasons requested." : "") +
        (acquisitionOff ? " Auto-download is off; these are saved for later." : "") +
        (quality === "best" ? " Best quality requested." : ""),
      );
      refreshDiscovery();
    }
    if (failed.length > 0) setError(failed.join(" · "));
    setBusy(false);
  };

  const dismiss = async (tile: Extract<BrowseTile, { kind: "screen" }>) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await apiJson("/api/discover/dismiss", "POST", {
        media: tile.card.mediaType,
        tmdbId: tile.card.providerId,
      });
      setDetail(null);
      setNotice(`Dismissed ${tile.title}.`);
      refreshDiscovery();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const runMusic = async () => {
    setRunning(true);
    setNotice(null);
    setError(null);
    setRunErrors([]);
    try {
      const { report } = await apiJson<{ report: WantedRunReport }>("/api/wanted/run", "POST", {
        domainId: "music.release", promote: false,
      });
      setRunErrors(report.errors);
      setNotice(report.note ?? `Checked ${report.considered} releases. Nothing was added to Wanted.`);
      refreshDiscovery();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setRunning(false);
    }
  };

  const loadImdb = async (tile: Extract<BrowseTile, { kind: "screen" }>): Promise<void> => {
    if (imdbIds[tile.id] !== undefined) return;
    try {
      const details = await api<{ imdbId: string | null }>(
        `/api/discover/details?${new URLSearchParams({ catalogKey: tile.card.catalogKey })}`,
      );
      setImdbIds((current) => ({ ...current, [tile.id]: details.imdbId ?? null }));
    } catch {
      setImdbIds((current) => ({ ...current, [tile.id]: null }));
    }
  };

  const menuItems = (tile: BrowseTile, fromDetail: boolean): ActionMenuItem[] => {
    const items: ActionMenuItem[] =
      tile.media === "tv"
        ? [
            {
              id: "want-all",
              label: "Want everything",
              disabled: busy,
              onSelect: () => void want([tile], undefined, "all"),
            },
            {
              id: "want-best",
              label: "Want — best quality",
              disabled: busy,
              onSelect: () => void want([tile], "best"),
            },
            {
              id: "want-all-best",
              label: "Want everything — best quality",
              disabled: busy,
              onSelect: () => void want([tile], "best", "all"),
            },
          ]
        : [
            {
              id: "want-best",
              label: "Want — best quality",
              disabled: busy,
              onSelect: () => void want([tile], "best"),
            },
          ];
    if (tile.kind === "screen") {
      if (!fromDetail) {
        items.push({
          id: "not-interested",
          label: "Not interested",
          danger: true,
          disabled: busy,
          onSelect: () => void dismiss(tile),
        });
      }
      const imdbId = imdbIds[tile.id];
      if (imdbId !== undefined && imdbId !== null) {
        items.push({
          id: "imdb",
          label: "Open in IMDb",
          href: `https://www.imdb.com/title/${imdbId}/`,
        });
      }
    }
    return items;
  };

  const isWanted = (tile: BrowseTile) => tile.badge !== undefined || saved.has(tile.id);
  const tileOverlay = (tile: BrowseTile, fromDetail = false): TileOverlay | undefined => {
    if (futureOnly.has(tile.id)) return undefined;
    if (isWanted(tile)) {
      return {
        primary: {
          id: "view-wanted",
          icon: "check",
          text: "View Wanted",
          label: `View ${tile.title} in Wanted`,
          title: "Open this title in Wanted",
          onClick: () => onWanted(tile.id),
        },
      };
    }
    const items = menuItems(tile, fromDetail);
    return {
      primary: {
        id: "want",
        icon: "plus",
        text: "Want",
        label: `Want ${tile.title}`,
        title: tile.media === "tv"
          ? `Want — ${(modes[tile.id] ?? defaultMode) === "all" ? "all aired seasons" : "latest season + future"}`
          : "Add to Wanted",
        disabled: busy,
        onClick: () => void want([tile], bestQuality.has(tile.id) ? "best" : undefined),
      },
      menu: items.length === 0 ? undefined : {
        label: `More actions for ${tile.title}`,
        items,
        onOpen: tile.kind === "screen" ? () => void loadImdb(tile) : undefined,
      },
    };
  };
  const displayTiles = tiles.map((tile) => futureOnly.has(tile.id) && tile.badge === undefined
    ? { ...tile, badge: { label: "Tracking future seasons", tone: "neutral" } }
    : tile);
  const detailTile = detail === null ? null : tiles.find((tile) => tile.id === detail.id) ?? detail;
  const screenError = currentFeed.error;
  const loadingNow = media === "music"
    ? music.loading && music.data === null
    : (shelves.loading && shelves.data === null) ||
      (isSearching ? true : currentFeed.loading && currentFeed.cards.length === 0);
  const heading = media === "music"
    ? "For you"
    : term !== ""
      ? `Search results for “${term}”`
      : genre !== null
        ? `Popular in ${genreName ?? "this genre"}`
        : shelf?.label ?? "Find something new";
  const headingDescription = media === "music"
    ? null
    : term !== "" || genre !== null ? null : shelf?.description ?? null;

  const onModeChange = (id: string, mode: "latest" | "all"): void => {
    setModes((current) => ({ ...current, [id]: mode }));
  };

  const onBestQualityChange = (id: string, checked: boolean): void => {
    setBestQuality((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const onAdded = (tile: BrowseTile): void => {
    setSaved((previous) => new Set([...previous, tile.id]));
    setNotice(`Added ${tile.title} to Wanted.`);
    refreshDiscovery();
  };

  return (
    <div className="stack">
      {media === "music" ? (
        <div className={styles.sectionHeading}>
          <div>
            <h2>For you</h2>
            <p className="small muted">
              {music.data?.generatedAt ? `Recommendations refreshed ${formatRelative(music.data.generatedAt)}.` : "Find releases based on your music taste."}
            </p>
          </div>
          <div className="toolbar">
            <Link href="/taste">Edit taste</Link>
            <Button small variant="primary" onClick={() => void runMusic()} disabled={running || busy}>
              {running ? "Finding releases…" : "Find releases"}
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.sectionHeading}>
          <div>
            <h2>{heading}</h2>
            {headingDescription !== null && headingDescription !== "" && (
              <p className="small muted">{headingDescription}</p>
            )}
          </div>
          <div className="toolbar">
            {query.trim() === "" && term === "" && genre === null && shelfList.length > 0 && (
              <Field label="Shelf">
                <select className="select" value={shelf?.id ?? ""} onChange={(event) => setShelfId(event.target.value)}>
                  {shelfList.map((entry) => <option value={entry.id} key={entry.id}>{entry.label}</option>)}
                </select>
              </Field>
            )}
            {(shelves.data?.genres?.length ?? 0) > 0 && (
              <Field label="Genre">
                <select className="select" value={genre ?? ""} onChange={(event) => onGenre(event.target.value === "" ? null : Number(event.target.value))}>
                  <option value="">All genres</option>
                  {shelves.data?.genres.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
                </select>
              </Field>
            )}
            {genre !== null && (
              <span className="chip">
                Genre: {genreName ?? `#${genre}`}{" "}
                <button
                  type="button"
                  className={styles.chipClear}
                  aria-label="Clear genre filter"
                  onClick={() => onGenre(null)}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        </div>
      )}
      {notice !== null && <p className="small" role="status">{notice}</p>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {runErrors.map(({ source: name, message }) => <WarningNote key={`${name}:${message}`}>{name}: {message}</WarningNote>)}
      {media === "music" && music.error !== null && <ErrorNote>{music.error}</ErrorNote>}
      {media !== "music" && screenError !== null && <ErrorNote>{screenError}</ErrorNote>}
      {media !== "music" && shelves.error !== null && screenError === null && <ErrorNote>{shelves.error}</ErrorNote>}
      {media !== "music" && term === "" && genre === null && shelf?.error && (
        <WarningNote>
          {shelf.stale && <Badge tone="deferred">stale</Badge>} {shelf.error}
          {shelf.stale && " Showing the last good results."}
        </WarningNote>
      )}
      {selecting && eligible.length > 0 && (
        <SelectionBar>
          <Button small onClick={() => setSelected(selectedTiles.length === eligible.length
            ? new Set() : new Set(eligible.map((tile) => tile.id)))} disabled={busy}>
            {selectedTiles.length === eligible.length ? "Clear selection" : "Select shown"}
          </Button>
          {selectedTiles.length > 0 && <>
            <span className="small">{selectedTiles.length} selected</span>
            <Button small variant="primary" onClick={() => void want(selectedTiles)} disabled={busy}>Want selected</Button>
          </>}
        </SelectionBar>
      )}
      {provider?.available === false ? (
        <Empty title={term === "" ? "Discover needs TMDB" : "Search needs TMDB"}>
          {provider.reason}{" "}
          <Link href="/settings?scope=shared&category=providers&tab=metadata">Online lookups</Link>
        </Empty>
      ) : loadingNow ? (
        <Loading label={term === "" ? "Loading discovery" : "Searching TMDB"} />
      ) : tiles.length === 0 && ((media === "music" ? music.error : screenError) === null) ? (
        <Empty title={query.trim() !== "" ? "No matches" : media === "music" ? "No recommendations yet" : "Nothing new to show"}>
          {query.trim() !== "" ? "Try a different title or filter."
            : media === "music" ? "Find releases to refresh this list without adding anything to Wanted."
              : "Try another shelf, genre, or title search."}
        </Empty>
      ) : (
        <Collection label={media === "music" ? "Music recommendations" : term === "" ? heading : "Search results"}
          tiles={displayTiles} layout={layout} onOpen={setDetail}
          select={!selecting ? undefined : (tile) => isWanted(tile) || futureOnly.has(tile.id) ? null : ({
            checked: selected.has(tile.id), disabled: busy, onToggle: () => toggle(tile.id),
          })}
          overlay={selecting ? undefined : (tile) => tileOverlay(tile)} />
      )}
      {media !== "music" && !loadingNow && !isSearching && currentFeed.cards.length > 0 && (
        <div className={styles.more}>
          {currentFeed.moreError !== null ? (
            <>
              <ErrorNote>{currentFeed.moreError}</ErrorNote>
              <Button small onClick={() => loadMore()}>Try again</Button>
            </>
          ) : currentFeed.hasMore ? (
            <button
              ref={moreRef}
              type="button"
              className="button small"
              disabled={currentFeed.loadingMore}
              onClick={() => loadMore()}
            >
              {currentFeed.loadingMore ? "Loading more…" : "Load more"}
            </button>
          ) : (
            <span className="small faint">End of the list.</span>
          )}
        </div>
      )}
      {media !== "music" && <p className="small muted">This product uses the TMDb API but is not endorsed or certified by TMDb.</p>}
      {detailTile !== null && (
        <BrowseDetailDrawer
          tile={detailTile}
          error={error}
          notice={notice}
          busy={busy}
          defaultMode={defaultMode}
          modes={modes}
          onModeChange={onModeChange}
          bestQuality={bestQuality}
          onBestQualityChange={onBestQualityChange}
          isWanted={isWanted}
          actions={(tile) => {
            const overlay = tileOverlay(tile, true);
            return overlay === undefined
              ? <Badge tone="neutral">Tracking future seasons</Badge>
              : <TileActions overlay={overlay} />;
          }}
          onDismiss={(tile) => {
            void dismiss(tile);
          }}
          onClose={() => setDetail(null)}
          onAdded={onAdded}
        />
      )}
    </div>
  );
}
