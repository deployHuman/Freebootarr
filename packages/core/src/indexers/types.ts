/**
 * The indexer port.
 *
 * An indexer is identity plus four verbs. Site quirks live in adapters; the
 * vocabulary here is the only shape the rest of Freebootarr may see, so a new
 * protocol cannot leak tracker-specific fields upward.
 *
 * Absence is a value, not an error: an unknown size, seed count or publish
 * time is null, never zero. A release whose link cannot be resolved is a
 * failure, so `resolve` throws; a link the tracker has deleted is `gone`, which
 * is a fact about the release rather than about the indexer.
 *
 * The category field on a release is canonical (see categories.ts). The
 * tracker's own ids and labels are kept beside it as provenance so a mapping
 * gap is visible without teaching downstream code a second taxonomy.
 */

import {
  DOWNLOAD_PROTOCOLS,
  isDownloadProtocol,
  type DownloadProtocol,
} from "../domain.js";
import { optionalText, requireText } from "../validators.js";

export const INDEXER_PROTOCOLS = DOWNLOAD_PROTOCOLS;
export type IndexerProtocol = DownloadProtocol;

export function requireIndexerProtocol(
  value: unknown,
  field = "protocol",
): IndexerProtocol {
  if (!isDownloadProtocol(value)) {
    throw new TypeError(
      `${field} must be one of ${INDEXER_PROTOCOLS.join(", ")} (got ${String(value)})`,
    );
  }
  return value;
}

export const INDEXER_PRIVACY_LEVELS = ["public", "private", "semi-private"] as const;
export type IndexerPrivacy = (typeof INDEXER_PRIVACY_LEVELS)[number];

export function isIndexerPrivacy(value: unknown): value is IndexerPrivacy {
  return (
    typeof value === "string" &&
    (INDEXER_PRIVACY_LEVELS as readonly string[]).includes(value)
  );
}

export function requireIndexerPrivacy(
  value: unknown,
  field = "privacy",
): IndexerPrivacy {
  if (!isIndexerPrivacy(value)) {
    throw new TypeError(
      `${field} must be one of ${INDEXER_PRIVACY_LEVELS.join(", ")} (got ${String(value)})`,
    );
  }
  return value;
}

export const SEARCH_MODES = ["search", "tv", "movie", "music"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export interface IndexerSearchModes {
  readonly search: boolean;
  readonly tv: boolean;
  readonly movie: boolean;
  readonly music: boolean;
}

export interface IndexerLimits {
  readonly max: number;
  readonly default: number;
}

export const INDEXER_PAGINATION = ["none", "offset"] as const;
export type IndexerPagination = (typeof INDEXER_PAGINATION)[number];

export interface IndexerCapabilities {
  readonly modes: IndexerSearchModes;
  /** Query parameter names the indexer declares for its available modes. */
  readonly parameters: readonly string[];
  /**
   * The same declaration per mode, when the caps document states one. The
   * union above cannot answer "does *this* mode accept `q`", and a tracker may
   * accept a parameter for TV but not for movies.
   */
  readonly parametersByMode?: Readonly<Partial<Record<SearchMode, readonly string[]>>>;
  readonly limits: IndexerLimits;
  /** Canonical category ids, never the tracker's own ids. */
  readonly categories: readonly number[];
  /**
   * Offset paging support, derived from the caps document. `none` means a
   * non-zero offset must be answered with an empty list, never with page one.
   * Absent is read as `none`: `indexerCapabilities()` always fills it, and an
   * adapter that predates the field keeps working.
   */
  readonly pagination?: IndexerPagination;
}

/**
 * What a caller supplies to build a snapshot. `pagination` has a safe default
 * (`none`), so an older adapter that does not declare paging keeps working.
 */
export type IndexerCapabilitiesInput = IndexerCapabilities;

/** Builds a validated, frozen snapshot so a cached capability set cannot drift. */
export function indexerCapabilities(input: IndexerCapabilitiesInput): IndexerCapabilities {
  if (input === null || typeof input !== "object") {
    throw new TypeError("capabilities must be an object");
  }

  const modes = input.modes;
  if (modes === null || typeof modes !== "object") {
    throw new TypeError("capabilities.modes must be an object");
  }
  for (const mode of SEARCH_MODES) {
    if (typeof modes[mode] !== "boolean") {
      throw new TypeError(`capabilities.modes.${mode} must be a boolean`);
    }
  }

  const limit = (value: unknown, field: string): number => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new TypeError(`${field} must be a positive integer`);
    }
    return value;
  };
  const max = limit(input.limits?.max, "capabilities.limits.max");
  const def = limit(input.limits?.default, "capabilities.limits.default");
  if (def > max) {
    throw new TypeError("capabilities.limits.default must not exceed limits.max");
  }

  const parameters = [
    ...new Set(
      (input.parameters ?? []).map((parameter) => {
        if (typeof parameter !== "string" || parameter.trim().length === 0) {
          throw new TypeError("capabilities.parameters must contain non-empty strings");
        }
        return parameter.trim();
      }),
    ),
  ].sort();

  let parametersByMode: Readonly<Partial<Record<SearchMode, readonly string[]>>> | undefined;
  if (input.parametersByMode !== undefined) {
    if (input.parametersByMode === null || typeof input.parametersByMode !== "object") {
      throw new TypeError("capabilities.parametersByMode must be an object");
    }
    const byMode: Partial<Record<SearchMode, readonly string[]>> = {};
    for (const mode of SEARCH_MODES) {
      const declared = input.parametersByMode[mode];
      if (declared === undefined) continue;
      byMode[mode] = Object.freeze(
        [
          ...new Set(
            declared.map((parameter) => {
              if (typeof parameter !== "string" || parameter.trim().length === 0) {
                throw new TypeError(
                  `capabilities.parametersByMode.${mode} must contain non-empty strings`,
                );
              }
              return parameter.trim();
            }),
          ),
        ].sort(),
      );
    }
    parametersByMode = Object.freeze(byMode);
  }

  const pagination = input.pagination ?? "none";
  if (!(INDEXER_PAGINATION as readonly string[]).includes(pagination)) {
    throw new TypeError(
      `capabilities.pagination must be one of ${INDEXER_PAGINATION.join(", ")}`,
    );
  }

  const categories = [
    ...new Set(
      (input.categories ?? []).map((category) => {
        if (
          typeof category !== "number" ||
          !Number.isInteger(category) ||
          category < 0
        ) {
          throw new TypeError(
            "capabilities.categories must contain non-negative integer ids",
          );
        }
        return category;
      }),
    ),
  ].sort((left, right) => left - right);

  return Object.freeze({
    modes: Object.freeze({ ...modes }),
    parameters: Object.freeze(parameters),
    ...(parametersByMode === undefined ? {} : { parametersByMode }),
    limits: Object.freeze({ max, default: def }),
    categories: Object.freeze(categories),
    pagination,
  });
}

export interface SearchRequestBase {
  /** Canonical category ids; expanded into the indexer's declared ids. */
  readonly categories?: readonly number[];
  readonly limit?: number;
  readonly offset?: number;
}

export interface TextSearchRequest extends SearchRequestBase {
  readonly kind: "text";
  readonly query: string;
}

export interface TvSearchRequest extends SearchRequestBase {
  readonly kind: "tv";
  readonly query?: string;
  readonly season?: number;
  readonly episode?: number;
  /** Absolute episode number, used when the site has no season split. */
  readonly absolute?: number;
}

export interface MovieSearchRequest extends SearchRequestBase {
  readonly kind: "movie";
  /**
   * Optional: a film feed is a legitimate `t=movie` request with no term, and
   * the tiered search path uses exactly that. An id or a year is a search on its own.
   */
  readonly query?: string;
  readonly year?: number;
  readonly imdbId?: string;
  readonly tmdbId?: string;
}

export interface MusicSearchRequest extends SearchRequestBase {
  readonly kind: "music";
  readonly query?: string;
  readonly artist?: string;
  readonly album?: string;
}

export type SearchRequest =
  | TextSearchRequest
  | TvSearchRequest
  | MovieSearchRequest
  | MusicSearchRequest;

/** Per-call options a caller may pass to `Indexer.search`. */
export interface IndexerSearchOptions {
  /**
   * Aborts the request when the caller stops waiting for it. `searchAll` uses
   * this to release a timed-out indexer's socket instead of leaving it to the
   * adapter's own timeout. Optional: a stateless adapter may ignore it, and a
   * caller that races the promise without it gets today's behaviour.
   */
  readonly signal?: AbortSignal;
}

export interface Release {
  /** Stable within an indexer; synthesised when the site supplies no id. */
  readonly id: string;
  readonly title: string;
  readonly sizeBytes: number | null;
  /** ISO 8601, or null when the feed's date cannot be understood. */
  readonly publishedAt: string | null;
  /** Canonical ids (categories.ts). Unknown tracker ids are dropped here. */
  readonly categories: readonly number[];
  /** The tracker's own category ids and labels, verbatim. */
  readonly indexerCategories: readonly string[];
  readonly downloadUrl: string;
  readonly infoUrl: string | null;
  readonly guid: string;
  readonly protocol: IndexerProtocol;
  readonly seeders: number | null;
  readonly peers: number | null;
  readonly magnetUri: string | null;
  readonly infoHash: string | null;
}

export type ReleaseInput = Release;

function optionalCount(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative integer`);
  }
  return value;
}

/**
 * Builds a validated release. Adapters get a constructor rather than an
 * interface literal so a typo produces a TypeError at the boundary instead of
 * an undefined field discovered by the engine days later.
 */
export function release(input: ReleaseInput): Release {
  if (input === null || typeof input !== "object") {
    throw new TypeError("a release must be an object");
  }

  const publishedAt = optionalText(input.publishedAt, "publishedAt");
  if (publishedAt !== null && Number.isNaN(Date.parse(publishedAt))) {
    throw new TypeError("publishedAt must be an ISO 8601 timestamp or null");
  }

  const sizeBytes = optionalCount(input.sizeBytes, "sizeBytes");
  const categories = (input.categories ?? []).map((category, index) => {
    if (typeof category !== "number" || !Number.isInteger(category) || category < 0) {
      throw new TypeError(`categories[${index}] must be a non-negative integer`);
    }
    return category;
  });
  const indexerCategories = (input.indexerCategories ?? []).map((category, index) =>
    requireText(category, `indexerCategories[${index}]`),
  );

  return {
    id: requireText(input.id, "id"),
    title: requireText(input.title, "title"),
    sizeBytes,
    publishedAt,
    categories,
    indexerCategories,
    downloadUrl: requireText(input.downloadUrl, "downloadUrl"),
    infoUrl: optionalText(input.infoUrl, "infoUrl"),
    guid: requireText(input.guid, "guid"),
    protocol: requireIndexerProtocol(input.protocol),
    seeders: optionalCount(input.seeders, "seeders"),
    peers: optionalCount(input.peers, "peers"),
    magnetUri: optionalText(input.magnetUri, "magnetUri"),
    infoHash: optionalText(input.infoHash, "infoHash"),
  };
}

export type DownloadPayload =
  | { readonly kind: "magnet"; readonly uri: string }
  | { readonly kind: "torrent"; readonly bytes: Uint8Array }
  | { readonly kind: "nzb"; readonly bytes: Uint8Array };

/**
 * `gone` is separate from `unavailable`: a deleted release must be forgotten,
 * an unreachable tracker must be retried later. Collapsing them either keeps
 * dead links forever or discards live ones on a transient outage.
 */
export const INDEXER_ERROR_KINDS = [
  "auth",
  "unavailable",
  "rate-limited",
  "invalid-response",
  "unsupported",
  "gone",
] as const;
export type IndexerErrorKind = (typeof INDEXER_ERROR_KINDS)[number];

export interface IndexerErrorOptions {
  cause?: unknown;
  retryAfterMs?: number | undefined;
}

export class IndexerError extends Error {
  readonly kind: IndexerErrorKind;
  readonly retryAfterMs: number | null;

  constructor(kind: IndexerErrorKind, message: string, options: IndexerErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "IndexerError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }

  static is(error: unknown): error is IndexerError {
    return error instanceof IndexerError;
  }
}

/**
 * Freshness of an adapter's capability snapshot. `stale` means the document is
 * not a fresh load in this process: the last refresh failed, or the snapshot
 * was restored from the durable store after a restart. Either way the search
 * still speaks the last-known-good capability set rather than disappearing
 * because the caps endpoint had one bad day.
 */
export interface IndexerCapabilitiesStatus {
  readonly capabilities: IndexerCapabilities;
  /** Epoch milliseconds of the last successful caps fetch. */
  readonly fetchedAt: number;
  readonly stale: boolean;
  /** Why the last refresh failed or why the snapshot was restored; null when freshly loaded. */
  readonly lastError: string | null;
}

export interface Indexer {
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerProtocol;
  readonly privacy: IndexerPrivacy;
  /** Served from the process-wide last-known-good snapshot. */
  capabilities(): Promise<IndexerCapabilities>;
  /**
   * The cached snapshot with its freshness. Optional because a stateless
   * adapter has nothing to be stale about; Torznab implements it.
   */
  capabilitiesStatus?(): Promise<IndexerCapabilitiesStatus>;
  /** Throws `unsupported` before any network call for a mode it does not have. */
  search(request: SearchRequest, options?: IndexerSearchOptions): Promise<readonly Release[]>;
  /** A result link is a pointer; this is the only method that may fetch it. */
  resolve(downloadUrl: string): Promise<DownloadPayload>;
  /** Proves the endpoint works now; never satisfied by a cache. */
  test(): Promise<void>;
}
