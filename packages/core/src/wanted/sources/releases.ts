/**
 * MusicBrainz release-group search: the new-release window and the per-genre
 * queries.
 *
 * Two properties are load-bearing. MusicBrainz measures the request rate for
 * the whole source address and sheds load with 503s when it is exceeded, so
 * pages are serial and spaced, and a throttled later page must not discard the
 * pages already read. And a release-group's first-release-date can be as short
 * as a year, which the service matches against any range beginning in that
 * year; accepting one would drag years-old reissues into a "this week" window.
 *
 * The search cluster caps any single query at 500 results regardless of page
 * count, so `maxPages` bounds the candidates and never pushes the offset past
 * that ceiling.
 */

import { CONFIG } from "../../config/index.js";
import { DISCOVERY_DEFAULTS } from "../../config/discovery.js";
import { createHttpClient, HttpError } from "../../http/index.js";
import { providerQueueFor } from "../../provider-pacing.js";
import type { SerialThrottle } from "../../http/throttle.js";
import type { MusicReleaseCandidate } from "../domains/music.js";
import type { CandidateSource } from "../types.js";
import { isRecord } from "../../json.js";
import { asciiSlug } from "../../text/index.js";
import { requireNonNegativeInteger, requirePositiveFiniteNumber, requireStringValue } from "../../validators.js";

export interface ReleasesSourceOptions {
  readonly lookbackDays?: number;
  readonly releaseTypes?: readonly string[];
  readonly excludeSecondaryTypes?: readonly string[];
  readonly maxPages?: number;
  readonly genre?: string;
  readonly baseUrl?: string;
  /** MusicBrainz refuses requests without a product and contact address. */
  readonly userAgent: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly paceMs?: number;
  /**
   * The host queue to pace through. Injected by a test that owns a fake clock;
   * absent, the process-wide queue for this host is used, which is what makes
   * every MusicBrainz caller share one pace.
   */
  readonly throttle?: SerialThrottle;
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_LOOKBACK_DAYS = DISCOVERY_DEFAULTS.lookbackDays;
const DEFAULT_RELEASE_TYPES = DISCOVERY_DEFAULTS.releaseTypes;
const DEFAULT_EXCLUDE_SECONDARY_TYPES = DISCOVERY_DEFAULTS.excludeSecondaryTypes;
const DEFAULT_MAX_PAGES = DISCOVERY_DEFAULTS.maxReleasePages;
const DEFAULT_BASE_URL = "https://musicbrainz.org/ws/2";
const DEFAULT_TIMEOUT_MS = CONFIG.http.timeoutMs.default;
const DEFAULT_PACE_MS = CONFIG.provider.requestIntervalMs.default;
const PAGE_SIZE = 100;
/** Offset 500 is the last page MusicBrainz will serve; above it is an HTTP 400. */
const OFFSET_CEILING = 500;
/** The deployed pacer spread a 2 s interval by up to 0.7 s. */
const JITTER_RATIO = 0.35;
const JITTER_CEILING_MS = 700;

type JsonRecord = Record<string, unknown>;

/**
 * The release-group fields this source reads, on top of the candidate the
 * engine already knows. The domain may grow these fields; the source keeps
 * them either way.
 */
type ReleaseCandidate = MusicReleaseCandidate & {
  readonly releaseType?: string;
  readonly secondaryTypes?: readonly string[];
};

function requireNonNegativeNumber(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative finite number`);
  }
  return value;
}

function stringList(
  value: readonly string[] | undefined,
  field: string,
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return value.map((entry, index) => {
    if (typeof entry !== "string") throw new TypeError(`${field}[${index}] must be a string`);
    const trimmed = entry.trim();
    if (trimmed.length === 0) throw new TypeError(`${field}[${index}] must not be empty`);
    return trimmed;
  });
}

/** A local calendar date, because the provider's window is a date, not an instant. */
function isoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function startOfWindow(now: Date, lookbackDays: number): Date {
  // Midnight local, so a DST shift cannot move the start by a day.
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - lookbackDays);
  return start;
}

function genreSlug(value: string): string {
  const slug = asciiSlug(value, { foldAccents: false });
  return slug.length > 0 ? slug : "genre";
}

function buildQuery(
  start: string,
  today: string,
  releaseTypes: readonly string[],
  genre: string | undefined,
): string {
  const typeClause = releaseTypes.map((type) => `primarytype:${type}`).join(" OR ");
  const window = `firstreleasedate:[${start} TO ${today}] AND (${typeClause})`;
  return genre === undefined ? window : `${window} AND tag:"${genre}"`;
}

function readString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return value.map((entry, index) => {
    if (typeof entry !== "string") throw new TypeError(`${field}[${index}] must be a string`);
    return entry;
  });
}

interface ReleaseGroupPage {
  readonly groups: readonly JsonRecord[];
  readonly count: number;
}

/**
 * A page is only usable as a whole: a partially parsed result set would look
 * like a smaller answer rather than a broken one. Absent fields are the
 * provider's normal sparseness; wrong types are a refusal.
 */
function parsePage(payload: unknown): ReleaseGroupPage {
  if (!isRecord(payload)) {
    throw new TypeError("MusicBrainz release-group search must answer a JSON object");
  }
  const rawGroups = payload["release-groups"];
  if (rawGroups !== undefined && rawGroups !== null && !Array.isArray(rawGroups)) {
    throw new TypeError("MusicBrainz release-groups must be an array");
  }
  const entries: unknown[] = rawGroups === undefined || rawGroups === null ? [] : rawGroups;
  const groups: JsonRecord[] = [];
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry)) {
      throw new TypeError(`MusicBrainz release-groups[${index}] must be an object`);
    }
    groups.push(entry);
  }

  const rawCount = payload.count;
  let count = 0;
  if (rawCount !== undefined && rawCount !== null) {
    if (typeof rawCount !== "number" || !Number.isFinite(rawCount) || rawCount < 0) {
      throw new TypeError("MusicBrainz count must be a non-negative finite number");
    }
    count = rawCount;
  }
  return { groups, count };
}

function toCandidate(group: JsonRecord, excluded: ReadonlySet<string>): ReleaseCandidate | null {
  const releaseId = readString(group, "id")?.trim();
  if (releaseId === undefined || releaseId.length === 0) return null;

  const title = readString(group, "title")?.trim();
  if (title === undefined || title.length === 0) return null;

  const credits = group["artist-credit"];
  const credit =
    Array.isArray(credits) && credits.length > 0 && isRecord(credits[0])
      ? credits[0]
      : undefined;
  const artistRecord = credit !== undefined && isRecord(credit.artist) ? credit.artist : undefined;
  const artistId = artistRecord === undefined ? undefined : readString(artistRecord, "id")?.trim();
  if (artistId === undefined || artistId.length === 0) return null;

  const secondaryTypes = readStringArray(group["secondary-types"], "secondary-types");
  if (secondaryTypes.some((type) => excluded.has(type.toLowerCase()))) return null;

  // A year or year-month is not precise enough to sit in a date window.
  const released = readString(group, "first-release-date") ?? "";
  if (released.length < 10) return null;

  const artistName =
    (artistRecord === undefined ? undefined : readString(artistRecord, "name")) ||
    (credit === undefined ? undefined : readString(credit, "name")) ||
    undefined;
  const releaseType = readString(group, "primary-type");

  return {
    releaseId,
    artistId,
    ...(artistName === undefined ? {} : { artist: artistName }),
    title,
    released,
    ...(releaseType === undefined ? {} : { releaseType }),
    secondaryTypes,
  };
}

function jitteredPace(paceMs: number): number {
  if (paceMs <= 0) return 0;
  const jitter = Math.min(JITTER_CEILING_MS, paceMs * JITTER_RATIO);
  return paceMs + Math.floor(Math.random() * jitter);
}

/**
 * The failures a later page may absorb. A rate limit or an outage is about the
 * provider and the earlier pages are still valid; a rejected query or an
 * unparseable body is about the search and must reach the caller.
 */
function isTransportShedding(error: HttpError): boolean {
  return error.kind === "rate-limited" || error.kind === "unreachable";
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

export function createMusicBrainzReleaseSource(
  options: ReleasesSourceOptions,
): CandidateSource<MusicReleaseCandidate> {
  if (typeof options.userAgent !== "string" || options.userAgent.trim().length === 0) {
    throw new TypeError("userAgent is required: MusicBrainz needs a product and contact address");
  }

  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const lookbackDays = requireNonNegativeInteger(
    options.lookbackDays ?? DEFAULT_LOOKBACK_DAYS,
    "lookbackDays",
  );
  const maxPages = requireNonNegativeInteger(options.maxPages ?? DEFAULT_MAX_PAGES, "maxPages");
  const timeoutMs = requirePositiveFiniteNumber(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, "timeoutMs");
  const paceMs = requireNonNegativeNumber(options.paceMs ?? DEFAULT_PACE_MS, "paceMs");
  const baseUrl = requireStringValue(options.baseUrl ?? DEFAULT_BASE_URL, "baseUrl");

  const configuredTypes = stringList(options.releaseTypes, "releaseTypes");
  const releaseTypes =
    configuredTypes === undefined || configuredTypes.length === 0
      ? DEFAULT_RELEASE_TYPES
      : configuredTypes;
  const excluded = new Set(
    (stringList(options.excludeSecondaryTypes, "excludeSecondaryTypes") ??
      DEFAULT_EXCLUDE_SECONDARY_TYPES).map((type) => type.toLowerCase()),
  );

  const rawGenre = options.genre === undefined ? "" : requireStringValue(options.genre, "genre").trim();
  const genre = rawGenre.length > 0 ? rawGenre : undefined;

  const client = createHttpClient({
    baseUrl,
    userAgent: options.userAgent.trim(),
    timeoutMs,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
  });
  // The one queue for this host, shared with every other MusicBrainz caller.
  const hostQueue =
    options.throttle ?? providerQueueFor(baseUrl, { intervalMs: paceMs });

  return {
    id: genre === undefined ? "musicbrainz-new" : `musicbrainz-${genreSlug(genre)}`,
    label: genre === undefined ? "MusicBrainz new releases" : `MusicBrainz genre ${genre}`,
    async fetch(): Promise<readonly MusicReleaseCandidate[]> {
      const today = now();
      if (Number.isNaN(today.getTime())) throw new TypeError("now() must return a valid Date");

      const query = buildQuery(
        isoDate(startOfWindow(today, lookbackDays)),
        isoDate(today),
        releaseTypes,
        genre,
      );

      const candidates: ReleaseCandidate[] = [];
      const ceiling = Math.min(maxPages * PAGE_SIZE, OFFSET_CEILING);
      let offset = 0;

      while (candidates.length < ceiling && offset < OFFSET_CEILING) {
        const params = new URLSearchParams({
          query,
          fmt: "json",
          limit: String(PAGE_SIZE),
          offset: String(offset),
        });

        let payload: unknown;
        try {
          // Every page goes through the **host** queue, not a private pace: the
          // metadata provider and the genre sweep reach the same host, and
          // MusicBrainz measures the rate for the whole source address. The
          // jitter inside the queue only spreads this source's own pages, and is
          // skipped when the queue already spaces them — two sleeps would double
          // the interval the provider asked for.
          const pageUrl = `release-group?${params.toString()}`;
          payload = await hostQueue.run(async () => {
            if (hostQueue.interval === 0) {
              const wait = jitteredPace(paceMs);
              if (wait > 0) await sleep(wait);
            }
            return client.getJson(pageUrl);
          });
        } catch (error) {
          // A throttled or unreachable later page keeps what the earlier pages
          // already produced; the HTTP layer owns the retry decision. With
          // nothing collected, the transport error is the whole answer and is
          // left for the run to record.
          if (HttpError.is(error) && isTransportShedding(error) && candidates.length > 0) break;
          throw error;
        }

        const page = parsePage(payload);
        if (page.groups.length === 0) break;

        for (const group of page.groups) {
          const candidate = toCandidate(group, excluded);
          if (candidate !== null) candidates.push(candidate);
        }

        offset += page.groups.length;
        if (offset >= page.count) break;
      }

      return candidates;
    },
  };
}
