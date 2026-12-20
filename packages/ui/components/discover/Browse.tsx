"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, apiJson, errorText } from "../../lib/api";
import type { DiscoverBrowseResponse, DiscoverCardView, DiscoverSearchResponse, MediaType, MusicRecommendation, MusicRecommendationFeed } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { refreshDiscovery } from "../../lib/media-quality";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { ActionMenu, Badge, Button, Empty, ErrorNote, Field, Loading, WarningNote, formatRelative, type ActionMenuItem } from "../ui";
import { Collection, SelectionBar, TitleDrawer, coverImage, type Layout, type MediaTile } from "../media-collection/MediaCollection";
import styles from "./discover.module.css";
import { ScreenDetails } from "./TitleDetails";
import { STATUS_LABEL, STATUS_TONE } from "./wanted-model";
import type { WantedRunReport } from "./wanted-types";

type BrowseTile = MediaTile & (
  | { kind: "screen"; card: DiscoverCardView }
  | { kind: "music"; pick: MusicRecommendation }
);

function screenTile(card: DiscoverCardView): BrowseTile {
  return {
    id: card.catalogKey,
    title: card.title,
    media: card.mediaType,
    image: card.posterPath ? `https://image.tmdb.org/t/p/w342${card.posterPath}` : null,
    description: [card.year, ...card.genres.slice(0, 2), card.wantedStatus?.summary]
      .filter(Boolean)
      .join(" · "),
    badge: card.state === "wanted" ? { label: "Wanted", tone: "approved" } : undefined,
    kind: "screen",
    card,
  };
}

function musicTile(pick: MusicRecommendation): BrowseTile {
  return {
    id: pick.catalogKey,
    title: pick.title,
    media: "music",
    image: coverImage(pick.coverId),
    description: "From your discovery sources",
    kind: "music",
    pick,
  };
}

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
  const [shelfId, setShelfId] = useState("");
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
  const term = useDebouncedValue(query.trim(), 300);
  const mediaQuery = `media=${media}${genre === null ? "" : `&genre=${genre}`}`;
  const shelves = useApi<DiscoverBrowseResponse>(media === "music" ? null : `/api/discover?${mediaQuery}`);
  const search = useApi<DiscoverSearchResponse>(
    media === "music" || term === "" ? null : `/api/discover/search?${mediaQuery}&q=${encodeURIComponent(term)}`,
  );
  const music = useApi<MusicRecommendationFeed>(media === "music" ? "/api/discover/music" : null);
  const shelfList = shelves.data?.shelves ?? [];
  const shelf = shelfList.find((entry) => entry.id === shelfId) ?? shelfList[0];
  const source = media === "music" ? music : term === "" ? shelves : search;
  const provider = term !== "" ? search.data?.provider : shelves.data?.provider;
  const isSearching = media !== "music" && query.trim() !== term;
  const baseTiles = media === "music"
    ? (music.data?.cards ?? []).filter((pick) => pick.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(musicTile)
    : isSearching ? [] : (term === "" ? shelf?.cards ?? [] : search.data?.cards ?? []).map(screenTile);
  const tiles = sort === "title" ? [...baseTiles].sort((a, b) => a.title.localeCompare(b.title)) : baseTiles;
  const eligible = tiles.filter((tile) => tile.badge === undefined && !saved.has(tile.id) && !futureOnly.has(tile.id));
  const selectedTiles = eligible.filter((tile) => selected.has(tile.id));
  const defaultMode = shelves.data?.tvWantDefault ?? "latest";

  useEffect(() => {
    setSelected(new Set());
  }, [selecting, shelfId, genre, query]);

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
  const action = (tile: BrowseTile, fromDetail = false) => isWanted(tile)
    ? <Button small ariaLabel={`View ${tile.title} in Wanted`} onClick={() => onWanted(tile.id)}>View Wanted</Button>
    : futureOnly.has(tile.id) ? <Badge tone="neutral">Tracking future seasons</Badge>
    : <div style={{ display: "flex", gap: "4px", alignItems: "center", flexWrap: "wrap" }}>
        <Button small variant="primary" ariaLabel={`Want ${tile.title}`} disabled={busy}
          onClick={() => void want([tile], bestQuality.has(tile.id) ? "best" : undefined)}>Want</Button>
        <ActionMenu
          label={`More actions for ${tile.title}`}
          items={menuItems(tile, fromDetail)}
          onOpen={tile.kind === "screen" ? () => void loadImdb(tile) : undefined}
        />
      </div>;
  const detailTile = detail === null ? null : tiles.find((tile) => tile.id === detail.id) ?? detail;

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
            <h2>{term === "" ? shelf?.label ?? "Find something new" : `Search results for “${term}”`}</h2>
            {term === "" && shelf?.description && <p className="small muted">{shelf.description}</p>}
          </div>
          <div className="toolbar">
            {query.trim() === "" && shelfList.length > 0 && (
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
          </div>
        </div>
      )}
      {notice !== null && <p className="small" role="status">{notice}</p>}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {runErrors.map(({ source: name, message }) => <WarningNote key={`${name}:${message}`}>{name}: {message}</WarningNote>)}
      {source.error !== null && <ErrorNote>{source.error}</ErrorNote>}
      {media !== "music" && term === "" && shelf?.error && (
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
      ) : isSearching || (source.loading && source.data === null) ? (
        <Loading label={term === "" ? "Loading discovery" : "Searching TMDB"} />
      ) : tiles.length === 0 && source.error === null ? (
        <Empty title={query.trim() !== "" ? "No matches" : media === "music" ? "No recommendations yet" : "Nothing new to show"}>
          {query.trim() !== "" ? "Try a different title or filter."
            : media === "music" ? "Find releases to refresh this list without adding anything to Wanted."
              : "Try another shelf, genre, or title search."}
        </Empty>
      ) : (
        <Collection label={media === "music" ? "Music recommendations" : term === "" ? shelf?.label ?? "Browse" : "Search results"}
          tiles={tiles} layout={layout} onOpen={setDetail}
          select={!selecting ? undefined : (tile) => isWanted(tile) || futureOnly.has(tile.id) ? null : ({
            checked: selected.has(tile.id), disabled: busy, onToggle: () => toggle(tile.id),
          })}
          action={selecting ? undefined : (tile) => action(tile)} />
      )}
      {media !== "music" && <p className="small muted">This product uses the TMDb API but is not endorsed or certified by TMDb.</p>}
      {detailTile !== null && (
        <TitleDrawer tile={detailTile} onClose={() => setDetail(null)}>
          {error !== null && <ErrorNote>{error}</ErrorNote>}
          {notice !== null && <p role="status">{notice}</p>}
          {detailTile.kind === "screen" ? <>
            <ScreenDetails catalogKey={detailTile.card.catalogKey} fallback={detailTile.card} />
            {detailTile.card.wantedStatus !== undefined && (
              <div className="small" role="status" aria-label="Wanted status">
                <Badge tone={STATUS_TONE[detailTile.card.wantedStatus.phase]}>
                  {STATUS_LABEL[detailTile.card.wantedStatus.phase]}
                </Badge>{" "}
                {detailTile.card.wantedStatus.summary}
              </div>
            )}
            {detailTile.media === "tv" && !isWanted(detailTile) && (
              <Field label="Seasons to want">
                <select className="select" aria-label={`Season mode for ${detailTile.title}`}
                  value={modes[detailTile.id] ?? defaultMode} disabled={busy}
                  onChange={(event) => {
                    const value = event.target.value === "all" ? "all" : "latest";
                    setModes((current) => ({ ...current, [detailTile.id]: value }));
                  }}>
                  <option value="latest">Latest aired season + future</option>
                  <option value="all">Want everything — all aired seasons</option>
                </select>
              </Field>
            )}
          </> : <>
            {detailTile.pick.explanation && <div><h3>Why this was recommended</h3><p>{detailTile.pick.explanation}</p></div>}
            {detailTile.pick.score !== null && <p className="small muted">Discovery score: {detailTile.pick.score.toFixed(2)}</p>}
          </>}
          {detailTile.kind === "screen" && !isWanted(detailTile) && (
            <label className="small" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
              <input
                type="checkbox"
                checked={bestQuality.has(detailTile.id)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setBestQuality((previous) => {
                    const next = new Set(previous);
                    if (checked) next.add(detailTile.id);
                    else next.delete(detailTile.id);
                    return next;
                  });
                }}
              />
              Fetch best quality
            </label>
          )}
          <div className="toolbar">
            {action(detailTile, true)}
            {detailTile.kind === "screen" && !isWanted(detailTile) && (
              <Button small variant="ghost" onClick={() => void dismiss(detailTile)} disabled={busy}>Not interested</Button>
            )}
          </div>
        </TitleDrawer>
      )}
    </div>
  );
}
