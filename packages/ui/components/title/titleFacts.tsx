/** Shared formatting and fact rows for the full-size screen title views. */

import type { ReactNode } from "react";
import type { MediaType } from "../../lib/types";
import type { TitleFact } from "./TitleDetailLayout";

export interface ScreenFactInput {
  readonly mediaType: MediaType;
  readonly title: string;
  readonly originalTitle: string | null;
  readonly directors: readonly string[];
  readonly writers: readonly string[];
  readonly creators: readonly string[];
  readonly studios: readonly string[];
  readonly countries: readonly string[];
  readonly releaseDate: string | null;
  readonly endDate: string | null;
  readonly status: string | null;
  readonly keywords: readonly string[];
  readonly homepage: string | null;
  readonly imdbId: string | null;
  readonly tmdbId: string | null;
  readonly tvdbId: string | null;
}

export interface ScreenFactOptions {
  readonly afterStatus?: readonly TitleFact[];
  readonly afterOriginalTitle?: readonly TitleFact[];
  readonly tail?: readonly TitleFact[];
  readonly imdbLabel?: string;
}

export function initialsOf(name: string): string {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((word) => word.charAt(0)).join("");
  return initials.length === 0 ? "?" : initials.toUpperCase();
}

export function dateText(date: string | null): string | null {
  if (date === null || date.trim() === "") return null;
  return /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : date;
}

export function listText(values: readonly string[]): string | null {
  return values.length === 0 ? null : values.join(", ");
}

export function externalLink(href: string, label: string): ReactNode {
  return <a href={href} target="_blank" rel="noreferrer">{label}</a>;
}

export function ratingText(rating: { value: number; votes: number } | null | undefined): string | null {
  if (rating === null || rating === undefined) return null;
  return `${rating.value} / 10 · ${rating.votes.toLocaleString()} vote${rating.votes === 1 ? "" : "s"}`;
}

export function ratingsText(
  ratings: readonly { source: string; value: number; scale: number }[],
): string | null {
  if (ratings.length === 0) return null;
  return ratings.map(({ source, value, scale }) =>
    source === "Rotten Tomatoes" ? `${source} ${value}%` : `${source} ${value} / ${scale}`
  ).join(" · ");
}

export function screenFacts(source: ScreenFactInput, options: ScreenFactOptions = {}): TitleFact[] {
  const facts: TitleFact[] = [
    { label: "Director", value: listText(source.directors) },
    { label: "Writers", value: listText(source.writers) },
    { label: "Creators", value: listText(source.creators) },
    { label: "Studios", value: listText(source.studios) },
    { label: "Countries", value: listText(source.countries) },
    { label: "Released", value: dateText(source.releaseDate) },
    { label: "Ended", value: dateText(source.endDate) },
    { label: "Status", value: source.status },
    ...(options.afterStatus ?? []),
    {
      label: "Original title",
      value: source.originalTitle !== null && source.originalTitle !== source.title
        ? source.originalTitle
        : null,
    },
    ...(options.afterOriginalTitle ?? []),
    {
      label: "Homepage",
      value: source.homepage === null ? null : externalLink(source.homepage, "Visit homepage"),
    },
    {
      label: "IMDb",
      value: source.imdbId === null
        ? null
        : externalLink(
            `https://www.imdb.com/title/${source.imdbId}/`,
            options.imdbLabel ?? "View on IMDb",
          ),
    },
    {
      label: "TMDB",
      value: source.tmdbId === null ? null : externalLink(
        `https://www.themoviedb.org/${source.mediaType === "tv" ? "tv" : "movie"}/${source.tmdbId}`,
        source.tmdbId,
      ),
    },
    {
      label: "TVDB",
      value: source.tvdbId === null ? null : externalLink(
        `https://thetvdb.com/dereferrer/series/${source.tvdbId}`,
        source.tvdbId,
      ),
    },
    { label: "Keywords", value: listText(source.keywords) },
    ...(options.tail ?? []),
  ];
  return facts.filter((fact) => fact.value !== null && fact.value !== undefined && fact.value !== "");
}
