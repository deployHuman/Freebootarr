/**
 * Shape the facts read beside a media file into screen or music metadata.
 */

import type {
  LocalArtworkRef,
  LocalMetadataSource,
  LocalMusicMetadata,
  LocalScreenMetadata,
  NfoRead,
} from "./types.js";

function emptyScreenMetadata(kind: LocalScreenMetadata["kind"]): LocalScreenMetadata {
  return {
    kind,
    title: null,
    originalTitle: null,
    year: null,
    overview: null,
    runtimeMinutes: null,
    genres: [],
    providerIds: {},
    season: null,
    episode: null,
    seriesTitle: null,
    aired: null,
    nfoPath: null,
    artwork: [],
    sources: [],
  };
}

function emptyMusicMetadata(): LocalMusicMetadata {
  return { album: null, albumArtist: null, year: null, artwork: [], sources: [] };
}

function mergeScreenMetadata(
  kind: LocalScreenMetadata["kind"],
  nfo: NfoRead,
  artwork: LocalArtworkRef[],
): LocalScreenMetadata {
  const sources: LocalMetadataSource[] = [];
  if (nfo.path !== null) sources.push("nfo");
  if (artwork.length > 0) sources.push("sidecar");
  return {
    kind,
    title: nfo.facts.title,
    originalTitle: nfo.facts.originalTitle,
    year: nfo.facts.year,
    overview: nfo.facts.overview,
    runtimeMinutes: nfo.facts.runtimeMinutes,
    genres: nfo.facts.genres,
    providerIds: nfo.facts.providerIds,
    season: nfo.facts.season,
    episode: nfo.facts.episode,
    seriesTitle: nfo.facts.seriesTitle,
    aired: nfo.facts.aired,
    nfoPath: nfo.path,
    artwork,
    sources,
  };
}

export { emptyMusicMetadata, emptyScreenMetadata, mergeScreenMetadata };
