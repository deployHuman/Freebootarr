import { isMediaType, type MediaType } from "../../domain.js";
import { isRecord } from "../../json.js";
import {
  CATALOG_METADATA_STATES,
  CATALOG_STATUSES,
  CATALOG_TRACKING,
  METADATA_ARTWORK_KINDS,
  METADATA_CANDIDATE_SOURCES,
  METADATA_CANDIDATE_STATES,
  type ArtworkRef,
  type CatalogMetadataState,
  type CatalogStatus,
  type CatalogTracking,
  type MetadataArtworkEntry,
  type MetadataCandidateSource,
  type MetadataCandidateState,
} from "../../library/catalog.js";

/**
 * A LIKE pattern is a pattern, not a value. `%`, `_` and the escape character
 * itself are operator text: pasted in unescaped, a search for "100%" matches
 * every row. Every LIKE built from stored or caller text goes through this and
 * names the escape in its own SQL.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function statusFromRow(value: string): CatalogStatus {
  const status = CATALOG_STATUSES.find((candidate) => candidate === value);
  if (status === undefined) throw new Error(`a catalog title row holds status ${value}`);
  return status;
}

export function mediaTypeOf(value: string): MediaType {
  if (!isMediaType(value)) throw new Error(`a catalog row holds media_type ${value}`);
  return value;
}

export function metadataStateOf(value: string): CatalogMetadataState {
  const state = CATALOG_METADATA_STATES.find((candidate) => candidate === value);
  if (state === undefined) throw new Error(`a metadata row holds state ${value}`);
  return state;
}

export function trackingOf(value: string): CatalogTracking {
  const tracking = CATALOG_TRACKING.find((candidate) => candidate === value);
  if (tracking === undefined) throw new Error(`a policy row holds tracking ${value}`);
  return tracking;
}

export function candidateStateOf(value: string): MetadataCandidateState {
  const state = METADATA_CANDIDATE_STATES.find((candidate) => candidate === value);
  if (state === undefined) throw new Error(`a candidate row holds state ${value}`);
  return state;
}

export function candidateSourceOf(value: string): MetadataCandidateSource {
  const source = METADATA_CANDIDATE_SOURCES.find((candidate) => candidate === value);
  if (source === undefined) throw new Error(`a candidate row holds source ${value}`);
  return source;
}

function artworkRefOf(value: unknown): ArtworkRef | null {
  if (!isRecord(value)) return null;
  const kind = value.kind;
  if (kind !== "local" && kind !== "embedded" && kind !== "provider" && kind !== "none") {
    return null;
  }
  const path = typeof value.path === "string" && value.path.length > 0 ? value.path : undefined;
  const provider =
    typeof value.provider === "string" && value.provider.length > 0 ? value.provider : undefined;
  const id = typeof value.id === "string" && value.id.length > 0 ? value.id : undefined;
  const size =
    typeof value.size === "string" && value.size.length > 0 ? value.size : undefined;
  const mime =
    typeof value.mime === "string" && value.mime.length > 0 ? value.mime : undefined;
  const width =
    typeof value.width === "number" && Number.isFinite(value.width) ? value.width : undefined;
  const height =
    typeof value.height === "number" && Number.isFinite(value.height) ? value.height : undefined;
  const source =
    value.source === "local-nfo" ||
    value.source === "embedded" ||
    value.source === "tmdb" ||
    value.source === "fanarttv" ||
    value.source === "cover-art-archive" ||
    value.source === "manual"
      ? value.source
      : undefined;
  return {
    kind,
    ...(path === undefined ? {} : { path }),
    ...(provider === undefined ? {} : { provider }),
    ...(id === undefined ? {} : { id }),
    ...(size === undefined ? {} : { size }),
    ...(mime === undefined ? {} : { mime }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(source === undefined ? {} : { source }),
  };
}

export function parseArtworkJson(text: string | null): ArtworkRef | null {
  if (text === null) return null;
  try {
    return artworkRefOf(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export function parseArtworkArray(text: string): ArtworkRef[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map(artworkRefOf).filter((entry): entry is ArtworkRef => entry !== null);
}

export function parseDetailsJson(text: string): import("../../metadata/screen.js").ScreenMetadataDetails | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || Object.keys(parsed).length === 0) return null;
  return parsed as unknown as import("../../metadata/screen.js").ScreenMetadataDetails;
}

export function parseArtworkEntries(text: string): MetadataArtworkEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: MetadataArtworkEntry[] = [];
  for (const entry of parsed) {
    if (!isRecord(entry)) continue;
    const kind = METADATA_ARTWORK_KINDS.find((candidate) => candidate === entry.kind);
    if (kind === undefined) continue;
    const ref = artworkRefOf(entry.ref);
    if (ref === null) continue;
    entries.push({ kind, ref });
  }
  return entries;
}

export function parseProvenance(text: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

export function parseEvidence(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
