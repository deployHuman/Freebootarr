/**
 * Merge local evidence, provider details and the existing record into the
 * metadata record the refresh writes. Local facts win; online answers fill
 * gaps; the previous record keeps what neither answer proves.
 */

import type { FanartTvArtwork } from "../../metadata/fanarttv.js";
import type { ScreenMetadataDetails, ScreenTitle } from "../../metadata/screen.js";
import type {
  ArtworkRef,
  CatalogMetadataState,
  SubjectMetadataRecord,
} from "../catalog.js";
import {
  artworkEntries,
  localArtRefs,
  localBackdrop,
  onlineBackdrop,
  onlinePoster,
  posterOf,
  stateOf,
  type ExistingFacts,
  type LocalFacts,
  type MetadataRefreshSubject,
} from "../metadata-refresh-facts.js";

export interface MergedProviderFields {
  readonly chosenProvider: { readonly provider: string; readonly id: string } | null;
  readonly provider: string | null;
  readonly providerId: string | null;
  readonly name: string;
  readonly year: number | null;
  readonly overview: string | null;
}

export function mergeProviderFields(input: {
  readonly subject: MetadataRefreshSubject;
  readonly local: LocalFacts;
  readonly details: ScreenTitle | null;
  readonly previous: ExistingFacts;
  readonly fallback: { readonly title: string; readonly year: number | null };
  readonly localProvider: { readonly provider: string; readonly id: string } | null;
}): MergedProviderFields {
  const details = input.details;
  const remoteProvider =
    details === null
      ? null
      : { provider: "tmdb", id: details.id };
  const chosenProvider = input.localProvider ?? remoteProvider;
  const provider =
    chosenProvider?.provider ?? input.previous.provider ?? null;
  const providerId =
    chosenProvider?.id ?? input.previous.providerId ?? null;
  const name =
    input.local.title ??
    details?.title ??
    input.previous.name ??
    input.fallback.title ??
    input.subject.name;
  const chosenYear =
    input.local.year ?? details?.year ?? input.previous.year ?? input.fallback.year;
  const overview =
    input.local.overview ?? details?.overview ?? input.previous.overview;
  return { chosenProvider, provider, providerId, name, year: chosenYear, overview };
}

export interface MergedArtworkState {
  readonly poster: ArtworkRef | null;
  readonly backdrop: ArtworkRef | null;
  readonly state: CatalogMetadataState;
}

export function mergeArtworkState(input: {
  readonly local: LocalFacts;
  readonly details: ScreenTitle | null;
  readonly coverArt: ArtworkRef | null;
  readonly review: boolean;
  readonly previous: ExistingFacts;
}): MergedArtworkState {
  const poster =
    posterOf(input.local) ??
    input.coverArt ??
    onlinePoster(input.details) ??
    input.previous.poster;
  const backdrop =
    localBackdrop(input.local.artwork) ??
    onlineBackdrop(input.details) ??
    input.previous.backdrop;
  const state = stateOf({
    local: input.local,
    online: input.details,
    coverArt: input.coverArt,
    review: input.review,
  });
  return { poster, backdrop, state };
}

export function buildSubjectRecord(input: {
  readonly subject: MetadataRefreshSubject;
  readonly existing: SubjectMetadataRecord | null;
  readonly local: LocalFacts;
  readonly details: ScreenTitle | null;
  readonly screenDetails: ScreenMetadataDetails | null;
  readonly fanartArt: readonly FanartTvArtwork[];
  readonly coverArt: ArtworkRef | null;
  readonly merged: MergedProviderFields;
  readonly artworkState: MergedArtworkState;
  readonly at: string;
}): SubjectMetadataRecord {
  const { subject, existing, local, details, screenDetails, coverArt, merged, artworkState, at } =
    input;
  return {
    catalogKey: subject.catalogKey,
    mediaType: subject.mediaType,
    subjectKind: subject.subjectKind,
    subjectId: subject.subjectId,
    name: merged.name,
    sortName: existing?.sortName ?? null,
    year: merged.year,
    overview: merged.overview,
    provider: merged.provider,
    providerId: merged.providerId,
    poster: artworkState.poster,
    backdrop: artworkState.backdrop,
    details: screenDetails ?? existing?.details ?? null,
    artwork:
      details === null
        ? (existing?.artwork ?? [])
        : artworkEntries(details, input.fanartArt),
    localNfoPath: local.nfoPath ?? existing?.localNfoPath ?? null,
    localArt:
      local.artwork.length > 0 || local.embeddedPoster !== null
        ? [
            ...localArtRefs(local.artwork),
            ...(local.embeddedPoster === null ? [] : [local.embeddedPoster]),
          ]
        : existing?.localArt ?? [],
    provenance: {
      ...(existing?.provenance ?? {}),
      ...(local.title === null ? {} : { name: "local-nfo" }),
      ...(local.year === null ? {} : { year: "local-nfo" }),
      ...(local.overview === null ? {} : { overview: "local-nfo" }),
      ...(details === null ? {} : { name: local.title === null ? "tmdb" : "local-nfo" }),
      ...(local.embeddedPoster === null ? {} : { art: "embedded" }),
      ...(coverArt === null ? {} : { art: "cover-art-archive" }),
    },
    state: artworkState.state,
    fetchedAt: details === null && coverArt === null ? existing?.fetchedAt ?? null : at,
    updatedAt: at,
  };
}
