import {
  cardFromScreenTitle,
  effectiveSettings,
  mapScreenSeasonsFromPayload,
  mapScreenTitle,
  ScreenDiscoverService,
  type DiscoverCard,
  type ScreenDiscoverMedia,
  type ScreenSeason,
  type ScreenTitle,
  type TmdbProvider,
} from "@freebootarr/core";
import { callProvider } from "../provider-http.js";
import { nowOf, type DiscoverDeps } from "./deps.js";

interface CachedService {
  readonly ttl: number;
  readonly service: ScreenDiscoverService;
}

const services = new WeakMap<TmdbProvider, CachedService>();

export function serviceFor(
  tmdb: TmdbProvider,
  ttl: number,
  deps: DiscoverDeps,
): ScreenDiscoverService {
  const existing = services.get(tmdb);
  if (existing !== undefined && existing.ttl === ttl) return existing.service;
  const service = new ScreenDiscoverService({
    tmdb,
    snapshotTtlMs: ttl,
    now: () => Date.parse(nowOf(deps)),
  });
  services.set(tmdb, { ttl, service });
  return service;
}

export async function resolveCardDetails(
  tmdb: TmdbProvider,
  media: ScreenDiscoverMedia,
  tmdbId: string,
): Promise<{ card: DiscoverCard; title: ScreenTitle; seasons: ScreenSeason[] }> {
  const kind = media === "movie" ? "movie" : "series";
  const raw = await callProvider(() => tmdb.screenDetails(kind, tmdbId));
  const mapped = await callProvider(async () => mapScreenTitle(kind, raw));
  const title =
    effectiveSettings().discover.display_original_titles &&
    mapped.originalTitle !== null &&
    mapped.originalTitle.trim() !== ""
      ? { ...mapped, title: mapped.originalTitle }
      : mapped;
  const card = cardFromScreenTitle(title);
  const seasons =
    media === "tv"
      ? await callProvider(async () => mapScreenSeasonsFromPayload(title.id, raw))
      : [];
  return { card, title, seasons };
}

export interface ResolvedCardDetails {
  readonly card: DiscoverCard;
  readonly title: ScreenTitle;
  readonly seasons: readonly ScreenSeason[];
}
