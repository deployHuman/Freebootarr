"use client";

/**
 * The full-size title presentation shared by the Library and Discover title
 * views: backdrop hero, poster, typed facts, people cards, seasons, artwork
 * gallery and the surface-specific sections a view passes as children.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  MediaType,
  TitleCastMemberView,
  TitleCollectionView,
  TitleSeasonView,
} from "../../lib/types";
import { tmdbImageUrl } from "../../lib/title-links";
import { Badge, Button } from "../ui";
import { dateText, initialsOf } from "./titleFacts";
import styles from "./title.module.css";

export interface TitleFact {
  readonly label: string;
  readonly value: ReactNode;
}

export interface TitleArtworkOption {
  readonly id: string;
  readonly kind: "backdrop" | "poster" | "logo";
  readonly label: string;
  readonly url: string;
}

export function TitleSection({
  title, label, action, children,
}: {
  title: ReactNode;
  label?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className={styles.section}
      aria-label={label ?? (typeof title === "string" ? title : undefined)}
    >
      <div className={styles.sectionHead}>
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export interface TitleDetailLayoutProps {
  readonly media: MediaType;
  readonly title: string;
  readonly year?: number | null;
  readonly certification?: string | null;
  readonly runtimeMinutes?: number | null;
  readonly rating?: string | null;
  readonly tagline?: string | null;
  readonly genres?: readonly string[];
  readonly overview?: string | null;
  readonly posterUrl: string | null;
  readonly backdrops?: readonly TitleArtworkOption[];
  readonly logoUrl?: string | null;
  readonly facts?: readonly TitleFact[];
  readonly cast?: readonly TitleCastMemberView[];
  readonly seasons?: readonly TitleSeasonView[];
  readonly collection?: TitleCollectionView | null;
  readonly gallery?: readonly TitleArtworkOption[];
  readonly actions?: ReactNode;
  readonly status?: ReactNode;
  readonly onBack: () => void;
  readonly backLabel: string;
  readonly children?: ReactNode;
}

const FEATURED_CAST = 12;

export function TitleBackButton({
  onBack, label,
}: {
  onBack: () => void;
  label: string;
}) {
  return (
    <button type="button" className={styles.back} onClick={onBack}>
      <span aria-hidden="true">←</span> {label}
    </button>
  );
}

export function TitleBackBar({
  onBack, label, children,
}: {
  onBack: () => void;
  label: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.page}>
      <div className={styles.loadingBar}>
        <TitleBackButton onBack={onBack} label={label} />
      </div>
      {children}
    </div>
  );
}

function runtimeText(minutes: number | null | undefined): string | null {
  if (minutes === null || minutes === undefined || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

export function TitleImage({
  src, alt, className, fallback, eager = false,
}: {
  src: string | null;
  alt: string;
  className?: string | undefined;
  fallback: ReactNode;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (src === null || failed === src) return <>{fallback}</>;
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
    />
  );
}

function PersonCard({ member }: { member: TitleCastMemberView }) {
  return (
    <li className={styles.person}>
      <span className={styles.personPhoto}>
        <TitleImage
          src={tmdbImageUrl(member.profilePath, "h632")}
          alt=""
          fallback={<span aria-hidden="true">{initialsOf(member.name)}</span>}
        />
      </span>
      <strong>{member.name}</strong>
      {member.character !== null && member.character !== "" && (
        <span className="small muted">{member.character}</span>
      )}
    </li>
  );
}

function SeasonCard({ season }: { season: TitleSeasonView }) {
  const label = season.name !== null && season.name !== "" ? season.name : `Season ${season.seasonNumber}`;
  const meta = [
    season.episodeCount === null ? null : `${season.episodeCount} episode${season.episodeCount === 1 ? "" : "s"}`,
    dateText(season.airDate),
  ].filter((value): value is string => value !== null).join(" · ");
  return (
    <li className={styles.season}>
      <span className={styles.seasonPoster}>
        <TitleImage
          src={tmdbImageUrl(season.posterPath, "w342")}
          alt=""
          fallback={<span aria-hidden="true">{season.seasonNumber === 0 ? "S0" : `S${season.seasonNumber}`}</span>}
        />
      </span>
      <strong>{label}</strong>
      {meta !== "" && <span className="small muted">{meta}</span>}
      {season.overview !== null && season.overview !== "" && (
        <span className="small muted">{season.overview}</span>
      )}
    </li>
  );
}

export function TitleDetailLayout({
  media, title, year, certification, runtimeMinutes, rating, tagline, genres, overview,
  posterUrl, backdrops, logoUrl, facts, cast, seasons, collection, gallery, actions, status,
  onBack, backLabel, children,
}: TitleDetailLayoutProps) {
  const backdropOptions = backdrops ?? [];
  const backdropKey = backdropOptions.map((entry) => entry.id).join("|");
  const [backdropIndex, setBackdropIndex] = useState(0);
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [overviewOverflows, setOverviewOverflows] = useState(false);
  const [showAllCast, setShowAllCast] = useState(false);
  const overviewRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    setBackdropIndex(0);
  }, [backdropKey]);
  const selectedBackdrop = backdropOptions[backdropIndex] ?? backdropOptions[0] ?? null;
  const allCast = cast ?? [];
  const visibleCast = showAllCast ? allCast : allCast.slice(0, FEATURED_CAST);
  const meta = [
    year === null || year === undefined ? null : String(year),
    certification ?? null,
    runtimeText(runtimeMinutes),
    rating ?? null,
  ].filter((value): value is string => value !== null && value !== "");
  const overviewText = overview?.trim() ?? "";
  const visibleFacts = (facts ?? []).filter((fact) => fact.value !== null && fact.value !== undefined && fact.value !== "");
  const castKey = allCast.map((member) => member.name).join("|");
  useEffect(() => {
    setOverviewExpanded(false);
  }, [overviewText]);
  useEffect(() => {
    if (overviewExpanded) return;
    const element = overviewRef.current;
    if (element === null) {
      setOverviewOverflows(false);
      return;
    }
    const measure = () => setOverviewOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [overviewText, overviewExpanded]);
  useEffect(() => {
    setShowAllCast(false);
  }, [castKey]);
  const galleryItems = gallery ?? [];

  return (
    <div className={styles.page} data-media={media}>
      <header className={styles.hero}>
        {selectedBackdrop !== null && (
          <div className={styles.backdrop} aria-hidden="true">
            <TitleImage src={selectedBackdrop.url} alt="" eager fallback={null} />
          </div>
        )}
        <div className={styles.heroInner}>
          <div className={styles.heroBar}>
            <div className={styles.heroControls}>
              <TitleBackButton onBack={onBack} label={backLabel} />
              {status !== undefined && status !== null && status !== false && (
                <div className={styles.status}>{status}</div>
              )}
            </div>
            {actions !== undefined && <div className={styles.actions}>{actions}</div>}
          </div>
          <div className={styles.main}>
            <div className={styles.poster}>
              <TitleImage
                src={posterUrl}
                alt=""
                fallback={<span aria-hidden="true">{initialsOf(title)}</span>}
                eager
              />
            </div>
            <div className={styles.info}>
              {logoUrl !== null && logoUrl !== undefined && logoUrl !== "" && (
                <span className={styles.logo}>
                  <TitleImage src={logoUrl} alt="" fallback={<span className={styles.title}>{title}</span>} eager />
                </span>
              )}
              {logoUrl === null || logoUrl === undefined || logoUrl === "" ? (
                <h1 className={styles.title}>{title}</h1>
              ) : (
                <h1 className="visually-hidden">{title}</h1>
              )}
              {meta.length > 0 && (
                <p className={styles.meta}>
                  {meta.map((entry, index) => (
                    <span key={`${entry}-${index}`}>{entry}</span>
                  ))}
                </p>
              )}
              {tagline !== null && tagline !== undefined && tagline.trim() !== "" && (
                <p className={styles.tagline}>{tagline}</p>
              )}
              {(genres?.length ?? 0) > 0 && (
                <div className="chip-row" role="group" aria-label="Genres">
                  {genres?.map((genre) => <Badge key={genre} tone="neutral">{genre}</Badge>)}
                </div>
              )}
              {overviewText !== "" && (
                <div className={styles.overviewBlock}>
                  <p
                    ref={overviewRef}
                    className={overviewExpanded ? styles.overview : styles.overviewClamped}
                  >
                    {overviewText}
                  </p>
                  {overviewOverflows && (
                    <Button small variant="ghost" onClick={() => setOverviewExpanded((value) => !value)}>
                      {overviewExpanded ? "Show less" : "Show more"}
                    </Button>
                  )}
                </div>
              )}
              {visibleFacts.length > 0 && (
                <dl className={styles.facts}>
                  {visibleFacts.map((fact) => (
                    <div key={fact.label} className={styles.fact}>
                      <dt>{fact.label}</dt>
                      <dd>{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {collection !== null && collection !== undefined && (
                <p className={styles.collection}>
                  Part of <strong>{collection.name}</strong>
                  {collection.overview !== null && collection.overview !== "" ? ` — ${collection.overview}` : ""}
                </p>
              )}
            </div>
          </div>
        </div>
      </header>

      {allCast.length > 0 && (
        <TitleSection
          title="Cast & crew"
          label="Cast and crew"
          action={allCast.length > FEATURED_CAST ? (
            <Button small variant="ghost" onClick={() => setShowAllCast((value) => !value)}>
              {showAllCast ? "Show fewer" : `Show all ${allCast.length}`}
            </Button>
          ) : undefined}
        >
          <ul className={styles.people}>
            {visibleCast.map((member, index) => (
              <PersonCard key={`${member.name}-${member.order ?? index}`} member={member} />
            ))}
          </ul>
        </TitleSection>
      )}

      {seasons !== undefined && seasons.length > 0 && (
        <TitleSection title="Seasons">
          <ul className={styles.seasons}>
            {seasons.map((season) => (
              <SeasonCard key={season.seasonNumber} season={season} />
            ))}
          </ul>
        </TitleSection>
      )}

      {galleryItems.length > 0 && (
        <TitleSection title="Artwork">
          <div className={styles.gallery}>
            {galleryItems.map((entry) => {
              const active = entry.kind === "backdrop" &&
                selectedBackdrop !== null && selectedBackdrop.url === entry.url;
              return entry.kind === "backdrop" ? (
                <button
                  key={entry.id}
                  type="button"
                  className={styles.galleryItem}
                  data-active={active}
                  aria-pressed={active}
                  aria-label={`Use ${entry.label} as the backdrop`}
                  onClick={() => {
                    const index = backdropOptions.findIndex((option) => option.url === entry.url);
                    if (index >= 0) setBackdropIndex(index);
                  }}
                >
                  <TitleImage src={entry.url} alt="" fallback={null} />
                </button>
              ) : (
                <a
                  key={entry.id}
                  className={styles.galleryItem}
                  href={entry.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={entry.label}
                >
                  <TitleImage src={entry.url} alt="" fallback={null} />
                </a>
              );
            })}
          </div>
        </TitleSection>
      )}

      {children !== undefined && <div className={styles.children}>{children}</div>}
    </div>
  );
}
