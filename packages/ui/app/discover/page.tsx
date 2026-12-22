"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Shell } from "../../components/Shell";
import { AcquisitionOffNotice, QualityGateBar } from "../../components/MediaQualityBar";
import { Browse } from "../../components/discover/Browse";
import { LayoutControl, type Layout } from "../../components/media-collection/MediaCollection";
import { MEDIA_TAB_ORDER, MediaSwitcher, MediaSwitcherBar, type MediaScope } from "../../components/media-switcher/MediaSwitcher";
import styles from "../../components/discover/discover.module.css";
import { Wanted } from "../../components/discover/Wanted";
import { DiscoverTitleView } from "../../components/title/DiscoverTitleView";
import { MusicTitleView } from "../../components/title/MusicTitleView";
import { Button, Empty, ErrorNote, Field, Loading, ViewSwitcher } from "../../components/ui";
import { MEDIA_LABELS, mediaRowOf, refreshDiscovery } from "../../lib/media-quality";
import type { MediaResponse } from "../../lib/types";
import { useSharedApi } from "../../lib/useApi";

type View = "browse" | "wanted";
interface Location {
  view: View;
  media: MediaScope;
  mediaExplicit: boolean;
  genre: number | null;
  layout: Layout | null;
  focus: string | null;
  detail: string | null;
}

const INITIAL: Location = {
  view: "browse",
  media: "movie",
  mediaExplicit: false,
  genre: null,
  layout: null,
  focus: null,
  detail: null,
};

function readLocation(): Location {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view") === "wanted" ? "wanted" : "browse";
  const requested = params.get("media");
  const chosen = MEDIA_TAB_ORDER.find((entry) => entry === requested);
  const media = chosen ?? (view === "wanted" ? "all" : "movie");
  const genre = params.get("genre");
  const layout = params.get("layout");
  return {
    view,
    media,
    mediaExplicit: chosen !== undefined,
    genre: view === "browse" && genre !== null && /^[1-9]\d{0,8}$/.test(genre) ? Number(genre) : null,
    layout: layout === "list" || layout === "grid" ? layout : null,
    focus: view === "wanted" ? params.get("title") || null : null,
    detail: view === "browse" ? params.get("detail") || null : null,
  };
}

export default function DiscoverPage() {
  const settings = useSharedApi<MediaResponse>("/api/media", { ttlMs: 60_000 });
  const [location, setLocation] = useState(INITIAL);
  const [mounted, setMounted] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("default");
  const [selecting, setSelecting] = useState(false);
  const { view, genre } = location;
  const browse = view === "browse";

  useEffect(() => {
    const sync = () => {
      setLocation(readLocation());
      setQuery("");
      setSelecting(false);
    };
    sync();
    setMounted(true);
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  const scopes: MediaScope[] = browse
    ? MEDIA_TAB_ORDER.filter((media) => settings.data?.enabled?.includes(media) ?? true)
    : ["all", ...MEDIA_TAB_ORDER.filter((media) => (settings.data?.enabled?.includes(media) ?? true)
      || (mediaRowOf(settings.data, media)?.wanted ?? 0) > 0)];
  const requestedDisabled =
    location.mediaExplicit &&
    location.media !== "all" &&
    settings.data?.enabled !== undefined &&
    !settings.data.enabled.includes(location.media) &&
    !scopes.includes(location.media);
  const active = requestedDisabled
    ? null
    : scopes.includes(location.media)
      ? location.media
      : (scopes[0] ?? null);
  const requestedMediaLabel =
    location.media === "all" ? "All media" : MEDIA_LABELS[location.media];
  const mediaRow = active === "all" || active === null ? undefined : mediaRowOf(settings.data, active);
  const wantedCount = active === "all"
    ? settings.data?.media?.reduce((total, row) => total + row.wanted, 0)
    : mediaRow?.wanted;
  const layout = location.layout ?? (browse ? "grid" : "list");

  const update = (next: Location, replace = false) => {
    const params = new URLSearchParams();
    if (next.view === "wanted") params.set("view", "wanted");
    params.set("media", next.media);
    if (next.genre !== null) params.set("genre", String(next.genre));
    if (next.layout !== null) params.set("layout", next.layout);
    if (next.focus !== null) params.set("title", next.focus);
    if (next.detail !== null) params.set("detail", next.detail);
    const href = `/discover?${params}`;
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
    setLocation({ ...next, mediaExplicit: true });
  };
  const chooseView = (value: View, focus: string | null = null) => {
    if (view === value && location.detail === null) return;
    setSelecting(false);
    setQuery("");
    setSort("default");
    const media = active === null || (active === "all" && value === "browse")
      ? MEDIA_TAB_ORDER.find((type) => settings.data?.enabled?.includes(type) ?? true) ?? "movie"
      : active;
    update({
      view: value, media, mediaExplicit: active === null ? false : location.mediaExplicit,
      genre: null, layout: null, focus, detail: null,
    });
  };
  const chooseMedia = (media: MediaScope) => {
    if (active === media) return;
    setSelecting(false);
    setQuery("");
    update({ ...location, media, genre: null, focus: null, detail: null });
  };
  const searchLabel = view === "wanted" ? "Search loaded Wanted items"
    : active === "movie" ? "Search movies" : active === "tv" ? "Search TV" : "Search music recommendations";

  return (
    <Shell title="Discover" subtitle="Find what’s next. Manage what you want."
      actions={<Button small onClick={refreshDiscovery}>Refresh</Button>}>
      <div className={styles.workspace}>
        {location.detail === null && (
          <MediaSwitcherBar>
            <ViewSwitcher label="Discover views">
              <button type="button" className={`tab${browse ? " active" : ""}`} aria-pressed={browse}
                onClick={() => chooseView("browse")}>Browse</button>
              <button type="button" className={`tab${browse ? "" : " active"}`} aria-pressed={!browse}
                onClick={() => chooseView("wanted")}>
                Wanted{wantedCount === undefined ? "" : ` · ${wantedCount}`}
              </button>
            </ViewSwitcher>
            <MediaSwitcher label="Discover media" scopes={scopes} active={active} onChange={chooseMedia} />
          </MediaSwitcherBar>
        )}
        {settings.error !== null && <ErrorNote>{settings.error}</ErrorNote>}
        {!mounted || (settings.loading && settings.data === null) ? (
          <Loading label="Loading Discover" />
        ) : requestedDisabled ? (
          <Empty title={`${requestedMediaLabel} is not enabled`}>
            Enable this media type in <Link href="/setup">Setup</Link> or Settings → Music / Movies / TV → Library & quality before
            discovering it.
          </Empty>
        ) : active === null ? (
          <Empty title="No media types are enabled">Enable a media type in Settings, or open Wanted to view saved items.</Empty>
        ) : location.detail !== null && active !== "all" ? (
          location.detail.startsWith("music:") ? (
            <MusicTitleView
              key={location.detail}
              catalogKey={location.detail}
              onBack={() => update({ ...location, media: active, detail: null }, false)}
            />
          ) : (
            <DiscoverTitleView
              key={location.detail}
              catalogKey={location.detail}
              onBack={() => update({ ...location, media: active, detail: null }, false)}
              onWanted={(key) => chooseView("wanted", key)}
              onOpenTitle={(key) => update({ ...location, media: active, detail: key }, false)}
            />
          )
        ) : (
          <>
            <div className={styles.toolbar}>
              <input className={`input ${styles.search}`} type="search" aria-label={searchLabel}
                placeholder={`${searchLabel}…`} value={query} onChange={(event) => setQuery(event.target.value)} />
              <Field label="Sort">
                <select className="select" value={sort} onChange={(event) => setSort(event.target.value)}>
                  <option value="default">{browse ? "Recommended" : "Recently updated"}</option>
                  <option value="title">Title A–Z</option>
                </select>
              </Field>
              <LayoutControl layout={layout} onChange={(next) => update({ ...location, media: active, layout: next }, true)} />
              <button type="button" className={`button small ${selecting ? "primary" : "ghost"}`}
                aria-pressed={selecting} onClick={() => setSelecting(!selecting)}>
                {selecting ? "Done selecting" : "Select"}
              </button>
            </div>
            {active !== "all" && <>
              <QualityGateBar mediaType={active} quality={mediaRow?.quality} />
              <AcquisitionOffNotice mediaType={active} acquire={mediaRow?.acquire} />
            </>}
            {view === "wanted" ? (
              <Wanted key={`${active}:${location.focus ?? ""}`} media={active} layout={layout}
                selecting={selecting} query={query} sort={sort} focus={location.focus} onClearFocus={() => {
                  setSelecting(false);
                  setQuery("");
                  update({ ...location, media: active, focus: null, detail: null });
                }} />
            ) : active !== "all" && (
              <Browse key={active} media={active} layout={layout} selecting={selecting} query={query} sort={sort}
                genre={genre} onGenre={(next) => update({ ...location, media: active, genre: next, detail: null }, true)}
                acquisitionOff={mediaRow?.acquire === false}
                onWanted={(focus) => chooseView("wanted", focus)}
                onOpen={(key) => update({ ...location, media: active, detail: key }, false)} />
            )}
          </>
        )}
      </div>
    </Shell>
  );
}
