import type { ServerResponse } from "node:http";
import {
  EVENT_TYPE,
  appendEvent,
  DISCOVER_CARD_STATE,
  discoverMetadataForTitle,
  discoverStateOf,
  dismissPolicyFor,
  LIBRARY_POLICY_CHANGED_EVENT,
  planMovieWant,
  planTvWant,
  selectSubjectMetadataByKey,
  selectSubjectPolicy,
  wantPolicyFor,
  writeSubjectAlias,
  writeSubjectMetadata,
  writeSubjectPolicy,
  type DiscoverCard,
  type ScreenDiscoverMedia,
  type TvWantMode,
  type WantedItem,
  type WantedQuality,
} from "@freebootarr/core";
import { HttpError, send } from "../http.js";
import { nowOf, requireMediaEnabled, requireProvider, type DiscoverDeps } from "./deps.js";
import { mediaParam, qualityFrom, tmdbIdFrom, tvWantModeFrom } from "./params.js";
import { resolveCardDetails, type ResolvedCardDetails } from "./service.js";
import { stateSnapshot } from "./state.js";

export interface AppliedWant {
  readonly card: DiscoverCard;
  readonly items: readonly WantedItem[];
  readonly body: Record<string, unknown>;
}

export async function applyWantWithDetails(
  deps: DiscoverDeps,
  details: ResolvedCardDetails,
  options: {
    readonly media: ScreenDiscoverMedia;
    readonly tmdbId: string;
    readonly mode: TvWantMode | null;
    readonly quality: WantedQuality | undefined;
  },
  actor: string,
): Promise<AppliedWant> {
  const { card, title, seasons } = details;
  const { media, tmdbId, mode, quality } = options;
  const snapshot = stateSnapshot(deps);
  if (discoverStateOf(card, snapshot) === DISCOVER_CARD_STATE.owned) {
    throw new HttpError(409, `${card.title} is already in the library`, {
      code: "already-owned",
      catalogKey: card.catalogKey,
    });
  }

  const at = nowOf(deps);
  const existingMetadata = selectSubjectMetadataByKey(card.catalogKey);
  const existingPolicy = selectSubjectPolicy(card.catalogKey);
  const metadata = discoverMetadataForTitle(card, title, at, existingMetadata);
  const writtenMetadata = writeSubjectMetadata(metadata);
  writeSubjectAlias({
    catalogKey: card.catalogKey,
    provider: "tmdb",
    providerId: card.providerId,
    kind: card.subjectKind,
  });

  const wantPlan = media === "tv" ? planTvWant(card, seasons, mode ?? "latest", at, quality) : null;
  // Forward is a series verb; a film's want is "all", the non-TV state that
  // allows the library backfill to recreate the wanted item.
  const tracking = wantPlan?.tracking ?? "all";
  const policy = wantPolicyFor(card, tracking, at, actor, existingPolicy);
  const writtenPolicy = writeSubjectPolicy(policy);
  appendEvent({
    type: LIBRARY_POLICY_CHANGED_EVENT,
    actor,
    at,
    mediaType: writtenPolicy.mediaType,
    subjectKind: writtenPolicy.subjectKind,
    subjectId: writtenPolicy.subjectId,
    payload: { before: existingPolicy, after: writtenPolicy },
  });

  const inputs = wantPlan?.wantedItems ?? [planMovieWant(card, at, quality)];
  const added = deps.store().addMany(inputs, actor);
  appendEvent({
    type: EVENT_TYPE.discoverWantApplied,
    actor,
    at,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    payload: {
      media,
      tmdbId,
      catalogKey: card.catalogKey,
      mode,
      tracking,
      seasons: wantPlan?.seasonNumbers ?? [],
      created: added.created,
      createdIds: added.createdIds,
      refused: added.refused,
    },
  });

  return {
    card,
    items: added.items,
    body: {
      media,
      tmdbId,
      catalogKey: card.catalogKey,
      title: card.title,
      year: card.year,
      mode,
      tracking,
      seasons: wantPlan?.seasonNumbers ?? [],
      policy: writtenPolicy,
      before: existingPolicy,
      metadata: writtenMetadata,
      items: added.items,
      created: added.created,
      createdIds: added.createdIds,
      refused: added.refused,
    },
  };
}

export async function handleWant(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
  actor: string,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);
  const mode = media === "tv" ? tvWantModeFrom(body.mode) : null;
  if (media === "movie" && body.mode !== undefined && body.mode !== null) {
    throw new HttpError(400, "mode only applies to tv");
  }
  const quality = qualityFrom(body);
  const details = await resolveCardDetails(tmdb, media, tmdbId);
  const applied = await applyWantWithDetails(deps, details, { media, tmdbId, mode, quality }, actor);
  send(response, 200, applied.body);
}

export async function handleDismiss(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
  actor: string,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);

  const { card, title } = await resolveCardDetails(tmdb, media, tmdbId);
  const at = nowOf(deps);
  const existingMetadata = selectSubjectMetadataByKey(card.catalogKey);
  const existingPolicy = selectSubjectPolicy(card.catalogKey);
  const metadata = discoverMetadataForTitle(card, title, at, existingMetadata);
  writeSubjectMetadata(metadata);
  writeSubjectAlias({
    catalogKey: card.catalogKey,
    provider: "tmdb",
    providerId: card.providerId,
    kind: card.subjectKind,
  });
  const policy = dismissPolicyFor(card, at, actor, existingPolicy);
  const writtenPolicy = writeSubjectPolicy(policy);
  appendEvent({
    type: LIBRARY_POLICY_CHANGED_EVENT,
    actor,
    at,
    mediaType: writtenPolicy.mediaType,
    subjectKind: writtenPolicy.subjectKind,
    subjectId: writtenPolicy.subjectId,
    payload: { before: existingPolicy, after: writtenPolicy },
  });
  appendEvent({
    type: EVENT_TYPE.discoverDismissed,
    actor,
    at,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    payload: { media, tmdbId, catalogKey: card.catalogKey },
  });

  send(response, 200, {
    media,
    tmdbId,
    catalogKey: card.catalogKey,
    title: card.title,
    dismissed: true,
    policy: writtenPolicy,
    before: existingPolicy,
  });
}
