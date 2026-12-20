import {
  effectiveSettings,
  isWantedQuality,
  type ScreenDiscoverMedia,
  type TvWantMode,
  type WantedQuality,
} from "@freebootarr/core";
import { HttpError, queryValue } from "../http.js";

export function mediaParam(raw: string | undefined, fallback?: ScreenDiscoverMedia): ScreenDiscoverMedia {
  if (raw === undefined || raw.trim() === "") {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, "media is required (movie or tv)");
  }
  if (raw === "movie" || raw === "tv") return raw;
  throw new HttpError(400, "media must be movie or tv");
}

export function genreParam(url: URL): number | null {
  const raw = queryValue(url, "genre");
  if (raw === undefined || raw.trim() === "") return null;
  if (!/^[1-9]\d{0,8}$/.test(raw.trim())) {
    throw new HttpError(400, "genre must be a positive integer TMDB genre id");
  }
  return Number(raw.trim());
}

export function tmdbIdFrom(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[1-9]\d{0,17}$/.test(value.trim())) return value.trim();
  throw new HttpError(400, "tmdbId must be a positive integer");
}

export function tvWantModeFrom(value: unknown): TvWantMode {
  if (value === undefined || value === null) return effectiveSettings().discover.tv_want;
  if (value === "latest" || value === "all") return value;
  throw new HttpError(400, 'mode must be "latest" or "all"');
}

export function pageParam(url: URL): number {
  const raw = queryValue(url, "page");
  if (raw === undefined || raw.trim() === "") return 1;
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,2}$/.test(trimmed) || Number(trimmed) > 500) {
    throw new HttpError(400, "page must be an integer between 1 and 500");
  }
  return Number(trimmed);
}

export function qualityFrom(body: Record<string, unknown>): WantedQuality | undefined {
  const rawQuality = body.quality === undefined || body.quality === null ? undefined : body.quality;
  if (rawQuality !== undefined && !isWantedQuality(rawQuality)) {
    throw new HttpError(400, 'quality must be "best" or omitted', { field: "quality" });
  }
  return rawQuality;
}
