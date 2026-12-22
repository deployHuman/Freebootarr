import type { ServerResponse } from "node:http";
import {
  catalogIdentityOf,
  DISCOVER_CARD_STATE,
  discoverStateOf,
  discoverTitleFacts,
  effectiveSettings,
  isImdbTitleId,
  mapScreenTitle,
  ProviderError,
  ScreenMetadataService,
  selectSubjectAliases,
  TMDB_PROVIDER_ID,
  type ScreenRating,
} from "@freebootarr/core";
import { HttpError, queryValue, send } from "../http.js";
import { callProvider } from "../provider-http.js";
import { requireProvider, type DiscoverDeps } from "./deps.js";
import { stateSnapshot, wantedCardStatuses, withCardStatus } from "./state.js";

export async function handleDetails(response: ServerResponse, url: URL, deps: DiscoverDeps): Promise<void> {
  const key = queryValue(url, "catalogKey");
  if (key === undefined) throw new HttpError(400, "catalogKey is required");
  let identity: ReturnType<typeof catalogIdentityOf>;
  try {
    identity = catalogIdentityOf(key);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new HttpError(400, "catalogKey must identify a movie or TV series");
  }
  const kind = identity.mediaType === "tv" ? "series" : "movie";
  if (identity.mediaType === "music" || identity.subjectKind !== kind) {
    throw new HttpError(400, "catalogKey must identify a movie or TV series");
  }
  const aliases = selectSubjectAliases(key).filter((alias) => alias.kind === kind);
  const directTmdb = /^tmdb:([1-9]\d{0,17})$/.exec(identity.subjectId)?.[1];
  const tmdbAlias = aliases.find((alias) => alias.provider === "tmdb" && /^[1-9]\d{0,17}$/.test(alias.providerId));
  const localImdbId = [
    /^imdb:(tt\d+)$/.exec(identity.subjectId)?.[1],
    aliases.find((alias) => alias.provider === "imdb" && isImdbTitleId(alias.providerId))?.providerId,
  ].find(isImdbTitleId) ?? null;
  const tvdbId = /^tvdb:([1-9]\d{0,17})$/.exec(identity.subjectId)?.[1]
    ?? aliases.find((alias) => alias.provider === "tvdb" && /^[1-9]\d{0,17}$/.test(alias.providerId))?.providerId;
  let tmdbId = directTmdb ?? tmdbAlias?.providerId;
  if (tmdbId === undefined && localImdbId === null && tvdbId === undefined) {
    throw new HttpError(404, "This title has no linked movie or TV metadata");
  }
  const tmdb = requireProvider(deps);
  if (tmdbId === undefined) {
    const service = new ScreenMetadataService(tmdb);
    const external = localImdbId !== null
      ? await callProvider(() => service.findByExternalId("imdb", localImdbId))
      : tvdbId !== undefined ? await callProvider(() => service.findByExternalId("tvdb", tvdbId)) : null;
    if (external?.kind !== kind) throw new HttpError(404, "No matching title was found in TMDB");
    tmdbId = external.id;
  }
  const detailId = tmdbId;
  const details = await callProvider(async () => {
    const raw = await tmdb.screenDetails(kind, detailId, [
      "credits",
      "external_ids",
      "images",
      "recommendations",
    ]);
    const title = mapScreenTitle(kind, raw);
    return { title, ...discoverTitleFacts(title) };
  });
  const imdbId = details.imdbId ?? localImdbId;
  const ratings: ScreenRating[] = [];
  if (details.tmdbRating !== null) ratings.push({ source: "TMDB", value: details.tmdbRating, scale: 10 });
  let ratingsWarning: string | null = null;
  const omdb = deps.ratings?.();
  if (imdbId !== null && omdb != null) {
    try {
      ratings.push(...await omdb.lookup(imdbId));
    } catch (error) {
      if (!ProviderError.is(error)) throw error;
      ratingsWarning = error.message;
    }
  }
  const mediaType = kind === "series" ? "tv" : "movie";
  const subjectKind = kind === "series" ? "series" : "movie";
  const snapshot = stateSnapshot(deps);
  const state = discoverStateOf(
    { catalogKey: key, provider: TMDB_PROVIDER_ID, providerId: tmdbId, subjectKind },
    snapshot,
  );
  const statuses = await wantedCardStatuses(deps);
  const wantedStatus = statuses.get(key);
  const displayOriginalTitles = effectiveSettings().discover.display_original_titles;
  const shownTitleOf = (title: string, originalTitle: string | null): string =>
    displayOriginalTitles && originalTitle !== null && originalTitle.trim() !== ""
      ? originalTitle
      : title;
  const recommendations = details.recommendations
    .filter((card) => card.catalogKey !== key)
    .map((card) => withCardStatus({
      ...card,
      title: shownTitleOf(card.title, card.originalTitle),
      state: discoverStateOf(card, snapshot),
    }, statuses))
    .filter((card) => card.state !== DISCOVER_CARD_STATE.dismissed);
  const { title, originalTitle, year, overview, genres, runtimeMinutes } = details.title;
  send(response, 200, {
    catalogKey: key,
    mediaType,
    provider: TMDB_PROVIDER_ID,
    providerId: tmdbId,
    subjectKind,
    subjectId: `tmdb:${tmdbId}`,
    title: shownTitleOf(title, originalTitle),
    originalTitle,
    year,
    overview,
    genres,
    runtimeMinutes,
    state,
    ...(state === DISCOVER_CARD_STATE.wanted && wantedStatus !== undefined ? { wantedStatus } : {}),
    recommendations,
    cast: details.cast,
    seasons: details.seasons,
    collection: details.collection,
    tagline: details.tagline,
    certification: details.certification,
    releaseDate: details.releaseDate,
    endDate: details.endDate,
    status: details.status,
    homepage: details.homepage,
    countries: details.countries,
    studios: details.studios,
    directors: details.directors,
    writers: details.writers,
    creators: details.creators,
    keywords: details.keywords,
    posterPath: details.posterPath,
    backdropPath: details.backdropPath,
    logoPath: details.logoPath,
    backdrops: details.backdrops,
    logos: details.logos,
    imdbId,
    tmdbId: details.tmdbId,
    tvdbId: details.tvdbId,
    ratings,
    ratingsWarning,
  });
}
