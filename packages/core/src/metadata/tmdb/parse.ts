/**
 * TMDB payload parsing and mapping into the port's shapes.
 *
 * Parsing is defensive: a half-filled candidate or entity is worse than a
 * refusal, because an empty date reads as "undated" and is then stored as
 * truth. Any unexpected shape raises `invalid-response` for the whole call.
 */

import { isRecord } from "../../json.js";
import { parseProviderDate } from "../dates.js";
import {
  invalidResponse,
  optionalStringField,
  requiredStringField,
  type ProviderCandidate,
  type ProviderEntity,
} from "../types.js";
import {
  DATE_FIELD,
  ORIGINAL_TITLE_FIELD,
  PRIMARY_TYPE,
  TITLE_FIELD,
  TMDB_PROVIDER_ID,
  type TmdbKind,
} from "./constants.js";

type JsonRecord = Record<string, unknown>;

/** TMDB ids are numbers in the payload and strings everywhere in the port. */
function requiredId(record: JsonRecord): string {
  const value = record.id;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw invalidResponse("id must be a positive integer");
}

function parseCandidate(kind: TmdbKind, entry: JsonRecord): ProviderCandidate {
  const providerId = requiredId(entry);
  const name = requiredStringField(entry, TITLE_FIELD[kind]);
  const original = optionalStringField(entry, ORIGINAL_TITLE_FIELD[kind]);
  return {
    provider: TMDB_PROVIDER_ID,
    providerId,
    kind,
    name,
    sortName: original,
    // The original title is disambiguating only when it differs; "The Matrix"
    // beside "The Matrix" is noise the caller would have to filter.
    disambiguation: original !== null && original !== name ? original : null,
    // TMDB returns a popularity vote, not a query relevance score, and the
    // confidence contract is a normalised score. Null is the honest answer.
    score: null,
    confidence: null,
    artist: null,
    date: parseProviderDate(entry[DATE_FIELD[kind]], DATE_FIELD[kind]),
    primaryType: PRIMARY_TYPE[kind],
    secondaryTypes: [],
    // TMDB candidates match on the title the caller typed: an original-title
    // search is not an alias search, so there is nothing to explain.
    matchedAlias: null,
    // The artist facts have no TMDB equivalent; the port keeps one candidate
    // shape and an explicit null is the honest answer here.
    country: null,
    area: null,
    beginArea: null,
    lifeSpan: null,
    gender: null,
    tags: [],
  };
}

export function parseEntity(kind: TmdbKind, payload: unknown, fetchedAtMs: number): ProviderEntity {
  if (!isRecord(payload)) throw invalidResponse("response must be a JSON object");

  const id = requiredId(payload);
  const name = requiredStringField(payload, TITLE_FIELD[kind]);
  const original = optionalStringField(payload, ORIGINAL_TITLE_FIELD[kind]);
  const base = {
    provider: TMDB_PROVIDER_ID,
    id,
    name,
    sortName: original,
    disambiguation: original !== null && original !== name ? original : null,
    providerIds: { [TMDB_PROVIDER_ID]: id } as Readonly<Record<string, string>>,
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    score: null,
    confidence: null,
    raw: payload,
    title: name,
    date: parseProviderDate(payload[DATE_FIELD[kind]], DATE_FIELD[kind]),
    primaryType: PRIMARY_TYPE[kind],
    // A cast list is not the port's music credit model; the payload is in
    // `raw`, and an empty list is honest where a guessed role would not be.
    credits: [] as const,
  };

  return kind === "movie" ? { ...base, kind: "movie" } : { ...base, kind: "series" };
}

export function parseSearchResults(
  kind: TmdbKind,
  payload: unknown,
  limit: number | null,
): ProviderCandidate[] {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw invalidResponse('search response must contain a "results" array');
  }
  const results = payload.results;
  const rows = limit === null ? results : results.slice(0, limit);
  return rows.map((row, index) => {
    if (!isRecord(row)) throw invalidResponse(`results[${index}] must be an object`);
    return parseCandidate(kind, row);
  });
}
