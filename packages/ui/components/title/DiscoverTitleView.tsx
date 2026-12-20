"use client";

/** The full-size Discover title view: rich TMDB facts, availability and actions. */

import { useEffect, useState } from "react";
import { errorText } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import { refreshDiscovery } from "../../lib/media-quality";
import { dismissDiscoverTitle, wantDiscoverTitle, type TvWantMode } from "../../lib/discover-actions";
import { DISCOVER_CARD_STATE } from "../../lib/discoverStates";
import { libraryTitleHref, tmdbImageUrl } from "../../lib/title-links";
import type { DiscoverCardView, DiscoverTitleDetails } from "../../lib/types";
import { AvailabilityPanel } from "../discover/availability";
import { STATUS_LABEL, STATUS_TONE } from "../discover/wanted-model";
import { Badge, Button, Empty, ErrorNote, Field, Loading, WarningNote } from "../ui";
import {
  TitleBackBar,
  TitleDetailLayout,
  TitleImage,
  type TitleArtworkOption,
} from "./TitleDetailLayout";
import { initialsOf, ratingsText, screenFacts } from "./titleFacts";
import styles from "./title.module.css";

function primaryRating(details: DiscoverTitleDetails): string | null {
  const primary = details.ratings.find((entry) => entry.source === "IMDb") ?? details.ratings[0];
  if (primary === undefined) return null;
  return primary.source === "Rotten Tomatoes" ? `${primary.value}%` : `${primary.value} / ${primary.scale}`;
}

function RecommendationCard({
  card, onOpenTitle,
}: {
  card: DiscoverCardView;
  onOpenTitle: (catalogKey: string) => void;
}) {
  const poster = tmdbImageUrl(card.posterPath, "w342");
  const initials = initialsOf(card.title);
  return (
    <li className={styles.recItem}>
      <button type="button" className={styles.recCard} onClick={() => onOpenTitle(card.catalogKey)}>
        <span className={styles.recPoster}>
          <TitleImage
            src={poster}
            alt=""
            fallback={<span aria-hidden="true">{initials || "?"}</span>}
          />
        </span>
        <strong>{card.title}</strong>
        <span className="small muted">
          {[
            card.year,
            card.state === DISCOVER_CARD_STATE.wanted
              ? "Wanted"
              : card.state === DISCOVER_CARD_STATE.owned ? "In library" : null,
          ]
            .filter((value) => value !== null && value !== undefined)
            .join(" · ")}
        </span>
      </button>
    </li>
  );
}

export function DiscoverTitleView({
  catalogKey, onBack, onWanted, onOpenTitle,
}: {
  catalogKey: string;
  onBack: () => void;
  onWanted: (catalogKey: string) => void;
  onOpenTitle: (catalogKey: string) => void;
}) {
  const details = useApi<DiscoverTitleDetails>(
    `/api/discover/details?${new URLSearchParams({ catalogKey })}`,
  );
  const [actionState, setActionState] = useState<DiscoverTitleDetails["state"] | null>(null);
  const [futureOnly, setFutureOnly] = useState(false);
  const [mode, setMode] = useState<TvWantMode>("latest");
  const [bestQuality, setBestQuality] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setActionState(null);
    setFutureOnly(false);
    setMode("latest");
    setBestQuality(false);
    setBusy(false);
    setNotice(null);
    setError(null);
  }, [catalogKey]);

  if (details.data === null) {
    return (
      <TitleBackBar onBack={onBack} label="Back to Discover">
        {details.loading ? <Loading label="Loading title details" /> : (
          <Empty title="This title could not be read">
            {details.error ?? "The details route did not answer. Try again when the server is reachable."}
          </Empty>
        )}
      </TitleBackBar>
    );
  }

  const data = details.data;
  const state = actionState ?? data.state;
  const backdrops: TitleArtworkOption[] = (data.backdrops.length > 0
    ? data.backdrops
    : data.backdropPath === null ? [] : [data.backdropPath]
  ).map((path, index) => ({
    id: `backdrop-${index}`,
    kind: "backdrop" as const,
    label: `backdrop ${index + 1}`,
    url: tmdbImageUrl(path, "w1280") ?? "",
  })).filter((entry) => entry.url !== "");
  const gallery: TitleArtworkOption[] = [
    ...backdrops,
    ...data.logos.map((path, index) => ({
      id: `logo-${index}`,
      kind: "logo" as const,
      label: `Logo ${index + 1}`,
      url: tmdbImageUrl(path, "w500") ?? "",
    })).filter((entry) => entry.url !== ""),
    ...(data.posterPath === null ? [] : [{
      id: "poster-0",
      kind: "poster" as const,
      label: "Poster",
      url: tmdbImageUrl(data.posterPath, "w500") ?? "",
    }]).filter((entry) => entry.url !== ""),
  ];
  const posterUrl = tmdbImageUrl(data.posterPath, "w500");
  const logoUrl = tmdbImageUrl(data.logoPath, "w500");
  const wanted = state === DISCOVER_CARD_STATE.wanted && !futureOnly;
  const facts = screenFacts(
    {
      mediaType: data.mediaType,
      title: data.title,
      originalTitle: data.originalTitle,
      directors: data.directors,
      writers: data.writers,
      creators: data.creators,
      studios: data.studios,
      countries: data.countries,
      releaseDate: data.releaseDate,
      endDate: data.endDate,
      status: data.status,
      keywords: data.keywords,
      homepage: data.homepage,
      imdbId: data.imdbId,
      tmdbId: data.tmdbId,
      tvdbId: data.tvdbId,
    },
    {
      afterOriginalTitle: [{ label: "Ratings", value: ratingsText(data.ratings) }],
    },
  );

  const want = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await wantDiscoverTitle(data.mediaType, data.providerId, {
        ...(data.mediaType === "tv" ? { mode } : {}),
        ...(bestQuality ? { quality: "best" } : {}),
      });
      if (data.mediaType === "tv" && result.seasons.length === 0) {
        setFutureOnly(true);
        setActionState(DISCOVER_CARD_STATE.wanted);
        setNotice(`Tracking future seasons of ${data.title}. None have aired yet.`);
      } else {
        setActionState(DISCOVER_CARD_STATE.wanted);
        setNotice(`Wanted ${data.title}.${bestQuality ? " Best quality requested." : ""}`);
      }
      refreshDiscovery();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await dismissDiscoverTitle(data.mediaType, data.providerId);
      setActionState(DISCOVER_CARD_STATE.dismissed);
      setNotice(`Dismissed ${data.title}.`);
      refreshDiscovery();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const actions = (
    <>
      {state === DISCOVER_CARD_STATE.owned && (
        <a className="button small" href={libraryTitleHref(data.catalogKey, data.mediaType)}>Open in Library</a>
      )}
      {wanted && (
        <Button small variant="primary" onClick={() => onWanted(data.catalogKey)}>View Wanted</Button>
      )}
      {state === DISCOVER_CARD_STATE.new && (
        <>
          {data.mediaType === "tv" && (
            <Field label="Seasons to want">
              <select
                className="select"
                aria-label={`Season mode for ${data.title}`}
                value={mode}
                disabled={busy}
                onChange={(event) => setMode(event.target.value === "all" ? "all" : "latest")}
              >
                <option value="latest">Latest aired season + future</option>
                <option value="all">Want everything — all aired seasons</option>
              </select>
            </Field>
          )}
          <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={bestQuality} disabled={busy}
              onChange={(event) => setBestQuality(event.target.checked)} />
            Fetch best quality
          </label>
          <Button small variant="primary" ariaLabel={`Want ${data.title}`} disabled={busy} onClick={() => void want()}>
            Want
          </Button>
          <Button small variant="ghost" disabled={busy} onClick={() => void dismiss()}>Not interested</Button>
        </>
      )}
    </>
  );

  const status = (
    <>
      {data.wantedStatus !== undefined && (
        <>
          <Badge tone={STATUS_TONE[data.wantedStatus.phase]}>{STATUS_LABEL[data.wantedStatus.phase]}</Badge>
          <span className="small">{data.wantedStatus.summary}</span>
        </>
      )}
      {futureOnly && <Badge tone="neutral">Tracking future seasons</Badge>}
      {state === DISCOVER_CARD_STATE.dismissed && <Badge tone="neutral">Dismissed</Badge>}
      {state === DISCOVER_CARD_STATE.owned && <Badge tone="approved">In your library</Badge>}
    </>
  );

  const children = (
    <>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {notice !== null && <p className="small" role="status">{notice}</p>}
      {data.ratingsWarning !== null && <WarningNote>{data.ratingsWarning}</WarningNote>}
      {state !== DISCOVER_CARD_STATE.dismissed && state !== DISCOVER_CARD_STATE.owned && (
        <section aria-label="Availability">
          <AvailabilityPanel
            card={{ mediaType: data.mediaType, providerId: data.providerId, catalogKey: data.catalogKey }}
            seasonMode={mode}
            bestQuality={bestQuality}
            onFetched={() => {
              setActionState(DISCOVER_CARD_STATE.wanted);
              setNotice(`Added ${data.title} to Wanted.`);
              refreshDiscovery();
            }}
          />
        </section>
      )}
      {data.recommendations.length > 0 && (
        <section className={styles.recSection} aria-label="More like this">
          <h2>More like this</h2>
          <ul className={styles.recList}>
            {data.recommendations.slice(0, 12).map((card) => (
              <RecommendationCard key={card.catalogKey} card={card} onOpenTitle={onOpenTitle} />
            ))}
          </ul>
        </section>
      )}
    </>
  );

  return (
    <TitleDetailLayout
      media={data.mediaType}
      title={data.title}
      year={data.year}
      certification={data.certification}
      runtimeMinutes={data.runtimeMinutes}
      rating={primaryRating(data)}
      tagline={data.tagline}
      genres={data.genres}
      overview={data.overview}
      posterUrl={posterUrl}
      backdrops={backdrops}
      logoUrl={logoUrl}
      facts={facts}
      cast={data.cast}
      seasons={data.seasons}
      collection={data.collection}
      gallery={gallery}
      actions={actions}
      status={status}
      onBack={onBack}
      backLabel="Back to Discover"
    >
      {children}
    </TitleDetailLayout>
  );
}
