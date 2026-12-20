/**
 * Defensive parsing of MusicBrainz entity and search payloads.
 *
 * Half-filled entities are worse than a refusal, because a missing media list
 * reads as "no discs" and is then stored as truth. Any unexpected shape raises
 * `invalid-response` for the whole call.
 */

import { isRecord } from "../../json.js";
import { foldKey } from "../../text/index.js";
import { parseProviderDate } from "../dates.js";
import {
  invalidResponse,
  optionalStringField,
  requiredStringField,
  type ProviderAlias,
  type ProviderCandidate,
  type ProviderCredit,
  type ProviderEntity,
  type ProviderLabel,
  type ProviderLifeSpan,
  type ProviderMedia,
  type ProviderReleaseGroupRef,
} from "../types.js";
import { SEARCH_RESULT_KEY, type MusicBrainzKind } from "./constants.js";

type JsonRecord = Record<string, unknown>;

function optionalBoolean(record: JsonRecord, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalidResponse(`${key} must be a boolean`);
  return value;
}

function optionalNumber(record: JsonRecord, key: string): number | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalidResponse(`${key} must be a non-negative finite number`);
  }
  return value;
}

function stringArray(record: JsonRecord, key: string): string[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${key} must be an array`);
  return value.map((item) => {
    if (typeof item !== "string") throw invalidResponse(`${key} must contain only strings`);
    return item;
  });
}

function parseAliases(payload: JsonRecord): ProviderAlias[] {
  const value = payload.aliases;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("aliases must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`aliases[${index}] must be an object`);
    return {
      name: requiredStringField(entry, "name"),
      sortName: optionalStringField(entry, "sort-name"),
      locale: optionalStringField(entry, "locale"),
      type: optionalStringField(entry, "type"),
      primary: optionalBoolean(entry, "primary") ?? false,
      begin: optionalStringField(entry, "begin"),
      end: optionalStringField(entry, "end"),
    };
  });
}

export function parseAliasPayload(payload: unknown): ProviderAlias[] {
  if (!isRecord(payload)) throw invalidResponse("response must be a JSON object");
  return parseAliases(payload);
}

function parseLifeSpan(value: unknown): ProviderLifeSpan | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse("life-span must be an object");
  return {
    begin: optionalStringField(value, "begin"),
    end: optionalStringField(value, "end"),
    ended: optionalBoolean(value, "ended") ?? false,
  };
}

/**
 * An area's display name. Areas nest (a city inside a country) and the name is
 * the only part a picker shows; the id stays in `raw`.
 */
function parseAreaName(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse(`${field} must be an object`);
  return optionalStringField(value, "name");
}

/** Search tags are already ranked by the index; the picker needs a few. */
const SEARCH_TAG_LIMIT = 5;

function parseTagNames(record: JsonRecord, field: "tags" | "genres" = "tags"): string[] {
  const value = record[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${field} must be an array`);
  const names: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${field}[${index}] must be an object`);
    const name = optionalStringField(entry, "name");
    if (name !== null && !names.includes(name)) names.push(name);
    if (names.length >= SEARCH_TAG_LIMIT) break;
  }
  return names;
}

function artistImageOf(payload: JsonRecord): string | null {
  if (!Array.isArray(payload.relations)) return null;
  for (const relation of payload.relations) {
    if (!isRecord(relation) || relation.type !== "image" || !isRecord(relation.url)) continue;
    const resource = relation.url.resource;
    const url = typeof resource === "string" ? URL.parse(resource) : null;
    const prefix = "/wiki/File:";
    if (url?.origin !== "https://commons.wikimedia.org" ||
      !url.pathname.startsWith(prefix) || url.pathname.length === prefix.length) continue;
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${url.pathname.slice(prefix.length)}?width=500`;
  }
  return null;
}

function parseCredits(payload: JsonRecord, role: ProviderCredit["role"]): ProviderCredit[] {
  const value = payload["artist-credit"];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("artist-credit must be an array");
  return value.map((entry, order) => {
    if (!isRecord(entry)) throw invalidResponse(`artist-credit[${order}] must be an object`);
    const artist = entry.artist;
    if (!isRecord(artist)) throw invalidResponse(`artist-credit[${order}].artist must be an object`);
    const artistId = optionalStringField(artist, "id");
    const name =
      optionalStringField(entry, "name") ?? requiredStringField(artist, "name");
    return { artistId, name, role, order };
  });
}

function parseCreditText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw invalidResponse("artist-credit must be an array");
  const parts: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) throw invalidResponse("artist-credit entries must be objects");
    const artist = entry.artist;
    if (!isRecord(artist)) throw invalidResponse("artist-credit artist must be an object");
    const name = optionalStringField(entry, "name") ?? requiredStringField(artist, "name");
    parts.push(name);
    const joinPhrase = optionalStringField(entry, "joinphrase");
    if (joinPhrase !== null) parts.push(joinPhrase);
  }
  const text = parts.join("").trim();
  return text === "" ? null : text;
}

function parseLabels(payload: JsonRecord): ProviderLabel[] {
  const value = payload["label-info"];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("label-info must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`label-info[${index}] must be an object`);
    const label = entry.label;
    if (label !== undefined && label !== null && !isRecord(label)) {
      throw invalidResponse(`label-info[${index}].label must be an object or null`);
    }
    return {
      name: label ? optionalStringField(label, "name") : null,
      catalogueNumber: optionalStringField(entry, "catalog-number"),
    };
  });
}

function parseMedia(payload: JsonRecord): ProviderMedia[] {
  const value = payload.media;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse("media must be an array");

  // One provider media entry is one disc. Aggregating by format keeps the
  // flattened view useful ("2×CD, 21 tracks") without pretending discs are
  // interchangeable rows.
  const byFormat = new Map<string, { format: string | null; discCount: number; trackCount: number }>();
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`media[${index}] must be an object`);
    const format = optionalStringField(entry, "format");
    const trackCount = mediaTrackCount(entry, index);
    const key = format ?? "";
    const existing = byFormat.get(key);
    if (existing === undefined) {
      byFormat.set(key, { format, discCount: 1, trackCount });
    } else {
      existing.discCount += 1;
      existing.trackCount += trackCount;
    }
  }
  return [...byFormat.values()];
}

function mediaTrackCount(entry: JsonRecord, index: number): number {
  const declared = entry["track-count"];
  if (declared !== undefined) {
    if (typeof declared !== "number" || !Number.isInteger(declared) || declared < 0) {
      throw invalidResponse(`media[${index}].track-count must be a non-negative integer`);
    }
    return declared;
  }
  const tracks = entry.tracks;
  if (tracks === undefined || tracks === null) return 0;
  if (!Array.isArray(tracks) || !tracks.every(isRecord)) {
    throw invalidResponse(`media[${index}].tracks must be an array of objects`);
  }
  return tracks.length;
}

function parseReleaseGroupRef(value: unknown): ProviderReleaseGroupRef | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse("release-group must be an object");
  return {
    id: requiredStringField(value, "id"),
    title: requiredStringField(value, "title"),
    primaryType: optionalStringField(value, "primary-type"),
    secondaryTypes: stringArray(value, "secondary-types"),
    firstReleaseDate: parseProviderDate(value["first-release-date"], "first-release-date"),
  };
}

function parseScore(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) throw invalidResponse("score must be numeric");
  return Math.min(100, Math.max(0, numeric));
}

function baseFields(provider: string, payload: JsonRecord, name: string, fetchedAtMs: number) {
  const id = requiredStringField(payload, "id");
  return {
    provider,
    id,
    name,
    sortName: optionalStringField(payload, "sort-name"),
    disambiguation: optionalStringField(payload, "disambiguation"),
    providerIds: { [provider]: id } as Readonly<Record<string, string>>,
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    score: null,
    confidence: null,
    raw: payload,
  };
}

export function parseEntity(
  provider: string,
  kind: MusicBrainzKind,
  payload: unknown,
  fetchedAtMs: number,
): ProviderEntity {
  if (!isRecord(payload)) throw invalidResponse("response must be a JSON object");

  switch (kind) {
    case "artist": {
      const name = requiredStringField(payload, "name");
      return {
        ...baseFields(provider, payload, name, fetchedAtMs),
        kind: "artist",
        aliases: parseAliases(payload),
        type: optionalStringField(payload, "type"),
        country: optionalStringField(payload, "country"),
        area: parseAreaName(payload.area, "area"),
        beginArea: parseAreaName(payload["begin-area"], "begin-area"),
        gender: optionalStringField(payload, "gender"),
        lifeSpan: parseLifeSpan(payload["life-span"]),
        tags: parseTagNames(payload),
        genres: parseTagNames(payload, "genres"),
        imageUrl: artistImageOf(payload),
      };
    }
    case "release-group": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "release-group",
        title,
        primaryType: optionalStringField(payload, "primary-type"),
        secondaryTypes: stringArray(payload, "secondary-types"),
        firstReleaseDate: parseProviderDate(payload["first-release-date"], "first-release-date"),
        credits: parseCredits(payload, "album-artist"),
      };
    }
    case "release": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "release",
        title,
        date: parseProviderDate(payload.date, "date"),
        country: optionalStringField(payload, "country"),
        status: optionalStringField(payload, "status"),
        barcode: optionalStringField(payload, "barcode"),
        labels: parseLabels(payload),
        media: parseMedia(payload),
        releaseGroup: parseReleaseGroupRef(payload["release-group"]),
        credits: parseCredits(payload, "album-artist"),
      };
    }
    case "recording": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "recording",
        title,
        lengthMs: optionalNumber(payload, "length"),
        credits: parseCredits(payload, "recording-artist"),
      };
    }
    case "work": {
      const title = requiredStringField(payload, "title");
      return {
        ...baseFields(provider, payload, title, fetchedAtMs),
        kind: "work",
        title,
        type: optionalStringField(payload, "type"),
        language: optionalStringField(payload, "language"),
        // Work relations (composer, lyricist) arrive only as artist-rels and
        // stay in `raw` until a relation vocabulary exists; an empty list is
        // honest, an invented composer is not.
        credits: [],
      };
    }
    default: {
      const exhaustive: never = kind;
      throw new TypeError(`unsupported subject kind: ${String(exhaustive)}`);
    }
  }
}

/**
 * The alias a hit was found through, or null.
 *
 * The artist search index returns each hit's aliases, so this is a comparison
 * against data already in the answer — no second request and no cache entry.
 * The canonical name is checked first: an artist whose name happens to equal a
 * term is not explained by an alias.
 */
function matchedAliasOf(entry: Record<string, unknown>, term: string | undefined): string | null {
  if (term === undefined) return null;
  const aliases = entry.aliases;
  if (!Array.isArray(aliases)) return null;
  const folded = foldKey(term);
  const canonical = typeof entry.name === "string" ? foldKey(entry.name) : "";
  if (canonical === folded) return null;
  for (const alias of aliases) {
    if (isRecord(alias) && typeof alias.name === "string" && foldKey(alias.name) === folded) {
      return alias.name;
    }
  }
  return null;
}

export function parseSearchResults(
  provider: string,
  kind: MusicBrainzKind,
  payload: unknown,
  limit: number,
  artistTerm: string | undefined,
): ProviderCandidate[] {
  if (!isRecord(payload)) throw invalidResponse("search response must be a JSON object");
  const key = SEARCH_RESULT_KEY[kind];
  const results = payload[key];
  if (!Array.isArray(results)) throw invalidResponse(`search response must contain a "${key}" array`);

  // `limit` is a request parameter, not a promise about the response. A
  // provider that answers with thousands of rows inside one allowed body would
  // otherwise be amplified into one object per row; the caller asked for the
  // first `limit` and that is what it gets.
  return results.slice(0, limit).map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`${key}[${index}] must be an object`);
    const providerId = requiredStringField(entry, "id");
    const name =
      kind === "artist" ? requiredStringField(entry, "name") : requiredStringField(entry, "title");
    const score = parseScore(entry.score);
    const date =
      kind === "release"
        ? parseProviderDate(entry.date, "date")
        : kind === "release-group"
          ? parseProviderDate(entry["first-release-date"], "first-release-date")
          : null;
    return {
      provider,
      providerId,
      kind,
      name,
      sortName: optionalStringField(entry, "sort-name"),
      disambiguation: optionalStringField(entry, "disambiguation"),
      score,
      confidence: score === null ? null : score / 100,
      artist: parseCreditText(entry["artist-credit"]),
      date,
      // The artist index calls the entity's type `type`; release-ish indexes
      // call it `primary-type`. Reading the wrong key was why a picker showed
      // two artists with no visible difference.
      primaryType: optionalStringField(entry, kind === "artist" ? "type" : "primary-type"),
      secondaryTypes: stringArray(entry, "secondary-types"),
      matchedAlias: kind === "artist" ? matchedAliasOf(entry, artistTerm) : null,
      country: kind === "artist" ? optionalStringField(entry, "country") : null,
      area: kind === "artist" ? parseAreaName(entry.area, "area") : null,
      beginArea: kind === "artist" ? parseAreaName(entry["begin-area"], "begin-area") : null,
      lifeSpan: kind === "artist" ? parseLifeSpan(entry["life-span"]) : null,
      gender: kind === "artist" ? optionalStringField(entry, "gender") : null,
      tags: kind === "artist" ? parseTagNames(entry) : [],
    };
  });
}
