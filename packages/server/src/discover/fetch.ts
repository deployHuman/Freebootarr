import type { ServerResponse } from "node:http";
import {
  WANTED_STATE,
  acquisitionEnabled,
  effectiveSettings,
  wantedId,
  type WantedItem,
  type WantedItemInput,
  type WantedStore,
} from "@freebootarr/core";
import { grabWantedCandidate } from "../acquisition.js";
import {
  dryRunOf,
  HttpError,
  isRecord,
  requireApplyConfirmation,
  requireText,
  send,
} from "../http.js";
import {
  acquisitionFor,
  nowOf,
  requireMediaEnabled,
  requireProvider,
  type DiscoverDeps,
} from "./deps.js";
import { mediaParam, qualityFrom, tmdbIdFrom, tvWantModeFrom } from "./params.js";
import { availabilityPlan } from "./plan.js";
import { resolveCardDetails } from "./service.js";
import { applyWantWithDetails } from "./want.js";

export async function handleFetch(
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
  const dryRun = dryRunOf(body);
  requireApplyConfirmation(body, dryRun, {
    message: "fetch applies a send; send confirm: true with dryRun: false",
    code: "confirm-required",
  });
  if (!isRecord(body.candidate)) {
    throw new HttpError(400, "candidate must be an object", { field: "candidate" });
  }
  if (body.override !== undefined && typeof body.override !== "boolean") {
    throw new HttpError(400, "override must be a boolean", { field: "override" });
  }
  const candidate = {
    indexerId: requireText(body.candidate.indexerId, "candidate.indexerId"),
    guid: requireText(body.candidate.guid, "candidate.guid"),
    title: requireText(body.candidate.title, "candidate.title"),
  };
  const settings = effectiveSettings();
  if (!acquisitionEnabled(media, settings)) {
    throw new HttpError(
      403,
      `acquisition is off for ${media}; only files already on disk are imported`,
      { code: "acquisition-disabled", mediaType: media },
    );
  }
  const details = await resolveCardDetails(tmdb, media, tmdbId);
  const at = nowOf(deps);
  const plan = availabilityPlan(
    media,
    details.card,
    details.seasons,
    mode ?? settings.discover.tv_want,
    quality,
    at,
  );
  let input: WantedItemInput;
  if (media === "tv") {
    const seasonRaw = body.season;
    let season: number | null = null;
    if (seasonRaw !== undefined && seasonRaw !== null) {
      if (typeof seasonRaw !== "number" || !Number.isInteger(seasonRaw) || seasonRaw <= 0) {
        throw new HttpError(400, "season must be a positive integer", { field: "season" });
      }
      season = seasonRaw;
    }
    const subject =
      season === null
        ? plan.subjects.at(-1)
        : plan.subjects.find((entry) => entry.season === season);
    if (subject === undefined) {
      throw new HttpError(400, "season must be one of the aired seasons", { field: "season" });
    }
    input = subject.input;
  } else {
    const subject = plan.subjects[0];
    if (subject === undefined) throw new HttpError(400, "the title cannot be fetched");
    input = subject.input;
  }
  const acquisition = acquisitionFor(deps);
  const wantedStore = deps.store() as unknown as WantedStore;
  if (dryRun) {
    const transient: WantedItem = {
      id: wantedId(input.domainId, input.subjectId),
      domainId: input.domainId,
      mediaType: input.mediaType,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      subjectName: input.subjectName,
      state: WANTED_STATE.wanted,
      reason: input.reason ?? null,
      createdAt: input.at ?? at,
      updatedAt: input.at ?? at,
      runId: null,
      origin: "manual",
      ...(input.quality === undefined ? {} : { quality: input.quality }),
      ...(input.releaseDate === undefined || input.releaseDate === null
        ? {}
        : { releaseDate: input.releaseDate }),
    };
    const outcome = await grabWantedCandidate(acquisition, {
      wanted: transient,
      candidate,
      override: body.override === true,
      dryRun: true,
      now: at,
      actor,
      settings,
      wantedStore,
    });
    send(response, 200, outcome);
    return;
  }
  const applied = await applyWantWithDetails(deps, details, { media, tmdbId, mode, quality }, actor);
  const wanted =
    applied.items.find((item) => item.subjectId === input.subjectId) ??
    wantedStore.get(wantedId(input.domainId, input.subjectId));
  if (wanted === null) {
    throw new HttpError(500, "the wanted item could not be created for the fetch");
  }
  const outcome = await grabWantedCandidate(acquisition, {
    wanted,
    candidate,
    override: body.override === true,
    dryRun: false,
    now: at,
    actor,
    settings,
    wantedStore,
  });
  send(response, 201, { ...outcome, wantedId: wanted.id, catalogKey: details.card.catalogKey });
}
