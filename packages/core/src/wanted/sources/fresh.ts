/**
 * ListenBrainz fresh releases: the whole window in a single request.
 *
 * The prior music path asked MusicBrainz's release search, which answers the
 * same question while MetaBrainz is shedding load from that endpoint. The
 * ListenBrainz payload already carries the artist MBID, the release-group
 * MBID, the release date, the primary type and any release tags, so nothing
 * has to be resolved from a name afterwards and no second service is needed.
 *
 * The source is a pass-through with four gates, ported from the deployed
 * discovery pipeline: the primary type must be one the caller wants, a date
 * with less than day precision is refused, an artist MBID is required, and a
 * repeated (artist, release) pair is dropped. A row that fails is skipped and
 * reported to the optional skip sink; it never aborts the other rows. The
 * engine owns the per-source limit, so the parser returns every survivor.
 */

import { stripTrailingSlash, trimmedText } from "../../text/index.js";
import { CONFIG } from "../../config/index.js";
import { DISCOVERY_DEFAULTS } from "../../config/discovery.js";
import { createHttpClient, HttpError } from "../../http/index.js";
import type { MusicReleaseCandidate } from "../domains/music.js";
import type { CandidateSource } from "../types.js";
import { isRecord } from "../../json.js";

/**
 * The row's own primary type, lower-cased, plus the secondary types the row
 * carried. `MusicReleaseCandidate` does not declare the pair yet; the wider
 * shape is what the source produces today and is assignable wherever the
 * domain's candidate type is expected.
 */
export interface FreshReleaseCandidate extends MusicReleaseCandidate {
  /** Lower-cased primary release-group type; the row's casing is not preserved. */
  readonly releaseType?: string;
  readonly secondaryTypes?: readonly string[];
}

export interface FreshSourceOptions {
  /** Lookback window, sent as the `days` query parameter. */
  readonly days?: number;
  /** Primary types to keep, compared lower-cased. An empty list keeps every type. */
  readonly releaseTypes?: readonly string[];
  readonly baseUrl?: string;
  readonly userAgent?: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  /** Clock for the HTTP client's retry timing; it never filters a release. */
  readonly now?: () => Date;
}

/** Why a row never became a candidate; the parser reports it instead of a count. */
export type FreshSkipReason =
  | "release-type"
  | "date-precision"
  | "artist-identity"
  | "release-identity"
  | "duplicate"
  | "malformed";

export interface FreshParseOptions {
  readonly releaseTypes?: readonly string[];
  /** Called once for every dropped row, so a caller can record what the source lost. */
  readonly onSkip?: (reason: FreshSkipReason, row: unknown) => void;
}

const DEFAULT_BASE_URL = "https://api.listenbrainz.org/1";
// The caller should pass `settings.lookback_days`, whose default is this value.
// The local default keeps the source usable without a settings store.
const DEFAULT_DAYS = DISCOVERY_DEFAULTS.lookbackDays;
const DEFAULT_RELEASE_TYPES = DISCOVERY_DEFAULTS.releaseTypes;
/** Year- or month-only precision matches any range that starts there, so it is refused. */
const MIN_RELEASE_DATE_LENGTH = 10;
const SOURCE_ID = "listenbrainz-fresh";
const SOURCE_LABEL = "ListenBrainz fresh releases";

function invalid(message: string): HttpError {
  return new HttpError("invalid-response", `ListenBrainz fresh releases: ${message}`);
}

function firstMbid(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return trimmedText(value[0]);
}

function secondaryTypes(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const types: string[] = [];
  for (const entry of value) {
    const type = trimmedText(entry);
    if (type.length > 0) types.push(type);
  }
  return types;
}

/** A genre tag, not a sentence: long ListenBrainz free-text tags are dropped. */
const MAX_RELEASE_TAG_LENGTH = 60;

/**
 * The release tags ListenBrainz already carries on a fresh-release row.
 *
 * They are free genre evidence: the row arrived with them, so a release with
 * a tag needs no MusicBrainz artist lookup to be matched against the taste.
 * The field is optional and often empty; absence is not a rejection here.
 */
function releaseTags(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tags: string[] = [];
  for (const entry of value) {
    const tag = trimmedText(entry).replace(/\s+/g, " ");
    if (tag.length > 0 && tag.length <= MAX_RELEASE_TAG_LENGTH && !tags.includes(tag)) tags.push(tag);
  }
  return tags.length === 0 ? undefined : tags;
}

function normaliseTypes(types: readonly string[]): readonly string[] {
  const normalised: string[] = [];
  for (const entry of types) {
    if (typeof entry !== "string") {
      throw new TypeError("releaseTypes entries must be strings");
    }
    const type = entry.trim().toLowerCase();
    if (type.length > 0 && !normalised.includes(type)) normalised.push(type);
  }
  return normalised;
}

function requireDays(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`days must be a positive integer (got ${String(value)})`);
  }
  return value;
}

/** The container, validated once: a wrong shape is a broken contract, not an empty week. */
function releaseRows(payload: unknown): readonly unknown[] {
  if (!isRecord(payload)) throw invalid("payload must be an object");
  const body = payload["payload"];
  if (!isRecord(body)) throw invalid("payload.payload must be an object");
  const releases = body["releases"];
  if (!Array.isArray(releases)) throw invalid("payload.payload.releases must be an array");
  return releases;
}

/**
 * The pure mapping step, so the gates can be tested without a transport.
 *
 * `days` is deliberately absent: the window was already applied by the
 * request, and a second clock or window here would make the parser disagree
 * with the payload it was handed.
 */
export function parseFreshReleases(
  payload: unknown,
  options: FreshParseOptions = {},
): readonly FreshReleaseCandidate[] {
  const rows = releaseRows(payload);
  const wantedTypes = new Set(normaliseTypes(options.releaseTypes ?? DEFAULT_RELEASE_TYPES));
  const seen = new Set<string>();
  const candidates: FreshReleaseCandidate[] = [];

  for (const row of rows) {
    try {
      if (!isRecord(row)) {
        options.onSkip?.("malformed", row);
        continue;
      }
      // Read every field before a gate so a rejected row still names its release.
      const releaseId =
        trimmedText(row["release_group_mbid"]) || trimmedText(row["release_mbid"]);
      const artistId = firstMbid(row["artist_mbids"]);
      const artist = trimmedText(row["artist_credit_name"]);
      const title = trimmedText(row["release_name"]);
      const released = trimmedText(row["release_date"]);
      const releaseType = trimmedText(row["release_group_primary_type"]).toLowerCase();

      if (wantedTypes.size > 0 && !wantedTypes.has(releaseType)) {
        options.onSkip?.("release-type", row);
        continue;
      }
      if (released.length < MIN_RELEASE_DATE_LENGTH) {
        options.onSkip?.("date-precision", row);
        continue;
      }
      if (artistId.length === 0) {
        options.onSkip?.("artist-identity", row);
        continue;
      }
      if (releaseId.length === 0) {
        options.onSkip?.("release-identity", row);
        continue;
      }
      // NUL cannot appear in an MBID, so the pair cannot collide on concatenation.
      const key = `${artistId}\u0000${releaseId}`;
      if (seen.has(key)) {
        options.onSkip?.("duplicate", row);
        continue;
      }
      seen.add(key);

      const types = secondaryTypes(row["release_group_secondary_types"]);
      const tags = releaseTags(row["release_tags"]);
      candidates.push({
        releaseId,
        artistId,
        artist,
        title,
        released,
        ...(releaseType.length === 0 ? {} : { releaseType }),
        ...(types === undefined ? {} : { secondaryTypes: types }),
        ...(tags === undefined ? {} : { genres: tags }),
      });
    } catch {
      // A row is data from another service. One unreadable row must not cost
      // the whole week, so it is skipped like any other unusable row.
      options.onSkip?.("malformed", row);
    }
  }

  return candidates;
}

export function createFreshSource(
  options: FreshSourceOptions = {},
): CandidateSource<MusicReleaseCandidate> {
  const days = requireDays(options.days ?? DEFAULT_DAYS);
  const releaseTypes = normaliseTypes(options.releaseTypes ?? DEFAULT_RELEASE_TYPES);
  const baseUrl = stripTrailingSlash(options.baseUrl ?? DEFAULT_BASE_URL);
  const now = options.now;
  const http = createHttpClient({
    baseUrl,
    timeoutMs: options.timeoutMs,
    headers: { accept: "application/json" },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
    ...(now === undefined ? {} : { now: () => now().getTime() }),
  });
  const url = `${baseUrl}/explore/fresh-releases/?days=${days}`;

  return {
    id: SOURCE_ID,
    label: SOURCE_LABEL,
    async fetch(context) {
      // The one JSON read that is not a page. ListenBrainz's fresh-releases
      // endpoint takes a window, not a limit, so its body is as large as the
      // week was busy; the JSON cap would refuse an ordinary busy Monday. The
      // payload cap applies because this is a payload — and naming it here is
      // what keeps every other `getJson` on the smaller default.
      const payload = await http.getJson(url, {
        maxBytes: CONFIG.http.maxPayloadBytes.default,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      return parseFreshReleases(payload, { releaseTypes });
    },
  };
}
