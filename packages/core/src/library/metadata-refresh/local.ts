/**
 * Local evidence for one refresh subject: the NFO and sidecar art beside a
 * representative file, plus an embedded cover when a music file carries one.
 */

import { isMediaPath } from "../../import/guard.js";
import {
  readEpisodeLocalMetadata,
  readMovieLocalMetadata,
  readMusicLocalMetadata,
  readSeriesLocalMetadata,
} from "../local-metadata.js";
import {
  albumDirsOf,
  emptyLocal,
  localFactsOfScreen,
  mergeLocal,
  posterOf,
  screenDirsOf,
  type LocalFacts,
  type MetadataRefreshSubject,
} from "../metadata-refresh-facts.js";
import { readEmbeddedArtwork } from "../tags.js";
import type { MetadataRefreshLocalReaders } from "./types.js";

export function defaultLocalReaders(): MetadataRefreshLocalReaders {
  return {
    movie: readMovieLocalMetadata,
    episode: readEpisodeLocalMetadata,
    series: readSeriesLocalMetadata,
    music: readMusicLocalMetadata,
  };
}

export async function readLocal(
  subject: MetadataRefreshSubject,
  readers: MetadataRefreshLocalReaders,
): Promise<LocalFacts> {
  // A subject's entries carry its side files too (screenshots, the release
  // NFO), newest first, so the reader must pick a media file to decide which
  // folder the title actually lives in.
  const file = subject.files.find(isMediaPath) ?? subject.files[0];
  if (file === undefined) return emptyLocal();

  if (subject.mediaType === "movie") {
    return localFactsOfScreen(await readers.movie(file));
  }

  if (subject.mediaType === "tv") {
    const episode = localFactsOfScreen(await readers.episode(file));
    let series: LocalFacts | null = null;
    for (const directory of screenDirsOf(file)) {
      const found = localFactsOfScreen(await readers.series(directory));
      if (
        found.title !== null ||
        found.providerIds.tmdb !== undefined ||
        found.providerIds.tvdb !== undefined ||
        found.providerIds.imdb !== undefined ||
        found.nfoPath !== null
      ) {
        series = found;
        break;
      }
    }
    return series === null ? episode : mergeLocal(series, episode);
  }

  let music: LocalFacts | null = null;
  for (const directory of albumDirsOf(file)) {
    const result = await readers.music(directory);
    const metadata = result.metadata;
    const found: LocalFacts = {
      title: metadata.album,
      year: metadata.year,
      overview: null,
      providerIds: {},
      artwork: metadata.artwork,
      embeddedPoster: null,
      nfoPath: null,
      warnings: result.warnings,
    };
    if (found.title !== null || found.artwork.length > 0) {
      music = found;
      break;
    }
  }
  const base = music ?? emptyLocal();
  if (posterOf(base) !== null) return base;
  const embedded = await readEmbeddedArtwork(file);
  return embedded === null
    ? base
    : {
        ...base,
        embeddedPoster: {
          kind: "embedded",
          path: file,
          mime: embedded.mime,
          source: "embedded",
        },
      };
}
