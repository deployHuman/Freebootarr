import type { ServerResponse } from "node:http";
import {
  catalogIdentityOf,
  discoverTitleFacts,
  isImdbTitleId,
  mapScreenTitle,
  ProviderError,
  ScreenMetadataService,
  selectSubjectAliases,
  type ScreenRating,
} from "@freebootarr/core";
import { HttpError, queryValue, send } from "../http.js";
import { callProvider } from "../provider-http.js";
import { requireProvider, type DiscoverDeps } from "./deps.js";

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
    const raw = await tmdb.screenDetails(kind, detailId, ["credits", "external_ids"]);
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
  const { title, year, overview, genres, runtimeMinutes } = details.title;
  send(response, 200, {
    catalogKey: key, title, year, overview, genres, runtimeMinutes, cast: details.cast, imdbId, ratings, ratingsWarning,
  });
}
