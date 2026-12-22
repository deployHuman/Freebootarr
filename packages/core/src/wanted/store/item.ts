import { MEDIA_TYPE_EXPECTATION, isMediaType, type MediaType } from "../../domain.js";
import { optionalText, requireText } from "../../validators.js";
import {
  WANTED_ORIGINS,
  WANTED_QUALITIES,
  WANTED_STATE,
  isWantedOrigin,
  isWantedQuality,
  isWantedReason,
  isWantedState,
  wantedReasonCodeOf,
  type WantedItem,
  type WantedItemInput,
  type WantedQuality,
  type WantedReason,
  type WantedState,
} from "../types.js";
import { inferWantedOrigin, wantedId } from "./identity.js";

export function copy(item: WantedItem): WantedItem {
  return { ...item };
}

export function withQuality(
  item: WantedItem,
  quality: WantedQuality | null,
  updatedAt: string,
): WantedItem {
  const { quality: _previous, ...rest } = item;
  return { ...rest, updatedAt, ...(quality === null ? {} : { quality }) };
}

export function withStateChange(
  current: WantedItem,
  state: WantedState,
  reason: string | null,
  reasonCode: WantedReason | null | undefined,
  updatedAt: string,
): WantedItem {
  if (reasonCode !== undefined && reasonCode !== null && !isWantedReason(reasonCode)) {
    throw new TypeError(`reasonCode is not a wanted reason: ${String(reasonCode)}`);
  }
  const nextReason = reason === null ? current.reason : reason;
  const nextReasonCode =
    reasonCode !== undefined
      ? reasonCode
      : reason === null
        ? (current.reasonCode ?? null)
        : wantedReasonCodeOf(reason);
  const { reasonCode: _previous, ...rest } = current;
  return {
    ...rest,
    state,
    reason: nextReason,
    ...(nextReasonCode === null ? {} : { reasonCode: nextReasonCode }),
    updatedAt,
  };
}

/**
 * Validates one input and builds the item it names.
 *
 * Every field is checked before the item is built, so a batch can validate the
 * whole set before writing anything. `at` is the batch's clock reading; an
 * input may pin its own.
 */
export function wantedItemFrom(input: WantedItemInput, at: string): WantedItem {
  const domainId = requireText(input.domainId, "domainId");
  const subjectId = requireText(input.subjectId, "subjectId");
  const mediaType: MediaType = input.mediaType;
  if (!isMediaType(mediaType)) throw new TypeError(`mediaType must be ${MEDIA_TYPE_EXPECTATION}`);
  const subjectKind = requireText(input.subjectKind, "subjectKind");
  const subjectName = requireText(input.subjectName, "subjectName");
  const state = input.state ?? WANTED_STATE.wanted;
  if (!isWantedState(state)) throw new TypeError(`state is not a wanted state: ${String(state)}`);
  const reason = optionalText(input.reason, "reason");
  if (input.reasonCode !== undefined && input.reasonCode !== null && !isWantedReason(input.reasonCode)) {
    throw new TypeError(`reasonCode is not a wanted reason: ${String(input.reasonCode)}`);
  }
  const reasonCode =
    input.reasonCode === undefined ? wantedReasonCodeOf(reason) : input.reasonCode;
  const runId = optionalText(input.runId, "runId");
  if (input.origin !== undefined && !isWantedOrigin(input.origin)) {
    throw new TypeError(`origin must be one of ${WANTED_ORIGINS.join(", ")}`);
  }
  const origin = input.origin ?? inferWantedOrigin(runId);
  const quality = input.quality;
  if (quality !== undefined && !isWantedQuality(quality)) {
    throw new TypeError(`quality must be one of ${WANTED_QUALITIES.join(", ")}`);
  }
  const releaseDate = optionalText(input.releaseDate, "releaseDate");
  const originalTitle = optionalText(input.originalTitle, "originalTitle");
  const createdAt = input.at ?? at;
  requireText(createdAt, "at");

  return {
    id: wantedId(domainId, subjectId),
    domainId,
    mediaType,
    subjectKind,
    subjectId,
    subjectName,
    state,
    reason,
    createdAt,
    updatedAt: createdAt,
    runId,
    origin,
    ...(quality === undefined ? {} : { quality }),
    ...(reasonCode === null ? {} : { reasonCode }),
    ...(releaseDate === null ? {} : { releaseDate }),
    ...(originalTitle === null ? {} : { originalTitle }),
  };
}
