import { isMediaType } from "../../domain.js";
import { optionalText, requireText } from "../../validators.js";
import {
  isWantedOrigin,
  isWantedQuality,
  isWantedReason,
  isWantedState,
  wantedReasonCodeOf,
  type WantedItem,
  type WantedOrigin,
  type WantedQuality,
  type WantedReason,
} from "../types.js";
import { inferWantedOrigin, wantedId } from "./identity.js";

const FILE_VERSION = 1;

interface WantedFile {
  version: number;
  items: WantedItem[];
}

function parseItem(value: unknown, index: number): WantedItem {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`items[${index}] must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const mediaType = raw.mediaType;
  if (!isMediaType(mediaType)) {
    throw new TypeError(`items[${index}].mediaType is not a media type`);
  }
  const state = raw.state;
  if (!isWantedState(state)) {
    throw new TypeError(`items[${index}].state is not a wanted state`);
  }
  const runId = optionalText(raw.runId, `items[${index}].runId`);
  let origin: WantedOrigin;
  if (raw.origin === undefined || raw.origin === null) {
    origin = inferWantedOrigin(runId);
  } else if (isWantedOrigin(raw.origin)) {
    origin = raw.origin;
  } else {
    throw new TypeError(`items[${index}].origin is not a wanted origin`);
  }
  const reason = optionalText(raw.reason, `items[${index}].reason`);
  let reasonCode: WantedReason | null;
  if (raw.reasonCode === undefined || raw.reasonCode === null) {
    reasonCode = wantedReasonCodeOf(reason);
  } else if (isWantedReason(raw.reasonCode)) {
    reasonCode = raw.reasonCode;
  } else {
    throw new TypeError(`items[${index}].reasonCode is not a wanted reason`);
  }
  const item: WantedItem = {
    id: requireText(raw.id, `items[${index}].id`),
    domainId: requireText(raw.domainId, `items[${index}].domainId`),
    mediaType,
    subjectKind: requireText(raw.subjectKind, `items[${index}].subjectKind`),
    subjectId: requireText(raw.subjectId, `items[${index}].subjectId`),
    subjectName: requireText(raw.subjectName, `items[${index}].subjectName`),
    state,
    reason,
    createdAt: requireText(raw.createdAt, `items[${index}].createdAt`),
    updatedAt: requireText(raw.updatedAt, `items[${index}].updatedAt`),
    runId,
    origin,
  };
  let quality: WantedQuality | undefined;
  if (raw.quality !== undefined && raw.quality !== null) {
    if (!isWantedQuality(raw.quality)) {
      throw new TypeError(`items[${index}].quality is not a wanted quality override`);
    }
    quality = raw.quality;
  }
  const releaseDate = optionalText(raw.releaseDate, `items[${index}].releaseDate`);
  const originalTitle = optionalText(raw.originalTitle, `items[${index}].originalTitle`);

  const expected = wantedId(item.domainId, item.subjectId);
  if (item.id !== expected) {
    throw new TypeError(`items[${index}].id ${item.id} does not match its domain and subject`);
  }
  return {
    ...item,
    ...(quality === undefined ? {} : { quality }),
    ...(reasonCode === null ? {} : { reasonCode }),
    ...(releaseDate === null ? {} : { releaseDate }),
    ...(originalTitle === null ? {} : { originalTitle }),
  };
}

export function parseWantedText(text: string): WantedItem[] {
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError("the file must contain an object");
  }
  const document = parsed as Record<string, unknown>;
  if (document.version !== FILE_VERSION) {
    throw new TypeError(`unsupported version ${String(document.version)}`);
  }
  if (!Array.isArray(document.items)) throw new TypeError("items must be an array");
  const items = document.items.map((entry, index) => parseItem(entry, index));
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) throw new TypeError(`items repeat id ${item.id}`);
    ids.add(item.id);
  }
  return items;
}

export function serializeWantedDocument(items: WantedItem[]): string {
  const document: WantedFile = { version: FILE_VERSION, items };
  return `${JSON.stringify(document, null, 2)}\n`;
}
