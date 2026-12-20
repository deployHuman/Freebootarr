/**
 * The cache write and its repairs: the record write, the provider aliases the
 * answer proved and any review candidates a fuzzy match queued. A dry run
 * reaches this module only when the caller guards it.
 */

import type { ScreenMetadataDetails, ScreenTitle } from "../../metadata/screen.js";
import type { SubjectMetadataRecord } from "../catalog.js";
import {
  candidatesFor,
  type LocalFacts,
  type MetadataRefreshSubject,
  type OnlineResult,
} from "../metadata-refresh-facts.js";
import type { MetadataRefreshDeps } from "./types.js";

export function writeRefreshRecord(
  deps: MetadataRefreshDeps,
  record: SubjectMetadataRecord,
): void {
  deps.write(record);
}

export function recordRefreshAliases(
  deps: MetadataRefreshDeps,
  input: {
    readonly subject: MetadataRefreshSubject;
    readonly local: LocalFacts;
    readonly chosenProvider: { readonly provider: string; readonly id: string } | null;
    readonly details: ScreenTitle | null;
    readonly screenDetails: ScreenMetadataDetails | null;
  },
): void {
  const { subject, local, chosenProvider, details, screenDetails } = input;
  for (const [providerName, providerValue] of [
    ["tmdb", local.providerIds.tmdb],
    ["tvdb", local.providerIds.tvdb],
    ["imdb", local.providerIds.imdb],
  ] as const) {
    if (providerValue !== undefined) {
      deps.addAlias?.({
        catalogKey: subject.catalogKey,
        provider: providerName,
        providerId: providerValue,
        kind: subject.subjectKind,
      });
    }
  }
  if (chosenProvider !== null) {
    deps.addAlias?.({
      catalogKey: subject.catalogKey,
      provider: chosenProvider.provider,
      providerId: chosenProvider.id,
      kind: subject.subjectKind,
    });
  }
  if (details !== null) {
    for (const [providerName, providerValue] of [
      ["tmdb", details.id],
      ["imdb", screenDetails?.imdbId ?? null],
      ["tvdb", screenDetails?.tvdbId ?? null],
    ] as const) {
      if (providerValue === null) continue;
      deps.addAlias?.({
        catalogKey: subject.catalogKey,
        provider: providerName,
        providerId: providerValue,
        kind: subject.subjectKind,
      });
    }
  }
}

export function recordReviewCandidates(
  deps: MetadataRefreshDeps,
  input: {
    readonly subject: MetadataRefreshSubject;
    readonly online: OnlineResult;
    readonly local: LocalFacts;
    readonly title: string;
    readonly year: number | null;
    readonly at: string;
  },
): void {
  if (!input.online.review) return;
  deps.addCandidates(
    candidatesFor({
      subject: input.subject,
      candidates: input.online.candidates,
      local: input.local,
      title: input.title,
      year: input.year,
      at: input.at,
    }),
  );
}
