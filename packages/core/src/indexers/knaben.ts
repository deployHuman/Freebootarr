/**
 * Knaben: the public torrent meta-search engine Prowlarr used.
 *
 * Its API is a JSON `POST /v1`, so it is a named adapter rather than a
 * definition; the definition interpreter is deliberately one declared `GET`.
 * The request body is built here, the hits are mapped into the same `Release`
 * shape every other indexer returns, and the shared HTTP client owns the
 * origin lock, retries, timeouts and byte cap.
 *
 * Knaben's category ids are its own 1,000,000-scale family ids. They are
 * projected onto the canonical roots below; the raw ids stay in
 * `indexerCategories` as provenance.
 */

import { CONFIG } from "../config/index.js";
import { DOWNLOAD_PROTOCOL } from "../domain.js";
import { messageOf } from "../errors.js";
import {
  createHttpClient,
  HttpError,
  type HttpClient,
  type HttpResponse,
} from "../http/index.js";
import { isRecord } from "../json.js";
import { loggerFor } from "../logs/root.js";
import { optionalText as text } from "../text/values.js";
import { normaliseTorrentHash } from "../torrent/hash.js";
import { looksLikeNzb, looksLikeTorrent } from "./payload.js";
import {
  IndexerError,
  indexerCapabilities,
  release,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerPrivacy,
  type IndexerProtocol,
  type IndexerSearchOptions,
  type Release,
  type SearchRequest,
} from "./types.js";
import type { IndexerFetchLike } from "./torznab.js";

const API_URL = "https://api.knaben.org/v1";
/** The site's own page bound; the canonical home is `CONFIG.search`. */
const MAX_RESULTS = CONFIG.search.knabenMaxResults.default;
const DEFAULT_RESULTS = CONFIG.search.knabenDefaultResults.default;

/** Knaben family -> the canonical root that family means. */
const FAMILY_ROOT: Readonly<Record<number, number>> = Object.freeze({
  1: 300, // Audio
  2: 200, // TV
  3: 100, // Movies
  4: 600, // PC / software; Games is refined below
  // Family 5 is XXX. It has no canonical root, and `900` is a *real* declaration
  // of "other" — projecting adult results onto it made them look like ordinary
  // unclassified releases to every policy that trusts the tree. An unmapped
  // family is dropped, which is the honest answer.
  6: 214, // Anime
  7: 500, // Console
  8: 600, // Mobile
  9: 400, // Books
  10: 900, // Other
});

/** Knaben families this adapter will not project onto the canonical tree. */
const REFUSED_FAMILIES: ReadonlySet<number> = new Set([5]); // XXX

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * The canonical roots a hit declares, or null when it declared only families this
 * tree refuses to carry.
 *
 * Null is not the same as empty. Empty means the site classified nothing and the
 * release is whatever its title says; null means the site said "this is adult",
 * and an empty list would make that refusal look like an absence — which every
 * domain filter accepts.
 */
function canonicalRootsOf(hit: Record<string, unknown>): readonly number[] | null {
  const raw = Array.isArray(hit.categoryId) ? hit.categoryId : [];
  const category = text(hit.category) ?? "";
  const out = new Set<number>();
  let refused = false;
  for (const entry of raw) {
    if (typeof entry !== "number" || !Number.isInteger(entry) || entry <= 0) continue;
    const family = Math.floor(entry / 1_000_000);
    const root = FAMILY_ROOT[family];
    if (root === undefined) {
      if (REFUSED_FAMILIES.has(family)) refused = true;
      continue;
    }
    // Knaben files games under the PC family; keep the game root when the
    // label says so, because the canonical tree has a separate game branch.
    out.add(family === 4 && /game/i.test(category) ? 500 : root);
  }
  if (out.size === 0 && refused) return null;
  return [...out].sort((left, right) => left - right);
}

function indexerCategoriesOf(hit: Record<string, unknown>): readonly string[] {
  const raw = Array.isArray(hit.categoryId) ? hit.categoryId : [];
  const categories = raw
    .filter((entry): entry is number => typeof entry === "number" && Number.isInteger(entry))
    .map(String);
  const label = text(hit.category);
  if (label !== null) categories.push(label);
  return categories;
}

function releaseOf(hit: unknown): Release | string {
  if (!isRecord(hit)) return "the hit is not an object";
  const title = text(hit.title);
  if (title === null) return "the hit has no title";

  const magnet = text(hit.magnetUrl);
  const link = text(hit.link);
  const downloadUrl = magnet ?? link;
  if (downloadUrl === null) return "the hit has neither a magnet nor a link";

  const guid = text(hit.id) ?? text(hit.hash) ?? downloadUrl;
  const bytes = count(hit.bytes);
  const date = text(hit.date);
  const publishedAt = date !== null && !Number.isNaN(Date.parse(date)) ? date : null;
  const hash = text(hit.hash);
  const categories = canonicalRootsOf(hit);
  if (categories === null) return "the hit is filed under a family this tree does not carry";

  try {
    return release({
      id: guid,
      title,
      sizeBytes: bytes,
      publishedAt,
      categories,
      indexerCategories: indexerCategoriesOf(hit),
      downloadUrl,
      infoUrl: text(hit.details),
      guid,
      protocol: DOWNLOAD_PROTOCOL.torrent,
      seeders: count(hit.seeders),
      peers: count(hit.peers),
      magnetUri: magnet,
      infoHash: hash === null ? null : normaliseTorrentHash(hash),
    });
  } catch (error) {
    return messageOf(error, "the hit could not be mapped");
  }
}

function queryOf(request: SearchRequest): string {
  switch (request.kind) {
    case "text":
      return request.query.trim();
    case "tv":
    case "movie":
      return request.query?.trim() ?? "";
    case "music":
      return [request.artist, request.album, request.query]
        .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
        .join(" ")
        .trim();
  }
}

export interface KnabenIndexerOptions {
  readonly id: string;
  readonly name: string;
  readonly fetch?: IndexerFetchLike | undefined;
  readonly timeoutMs?: number | undefined;
  readonly retries?: number | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly random?: (() => number) | undefined;
}

export class KnabenIndexer implements Indexer {
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerProtocol = DOWNLOAD_PROTOCOL.torrent;
  readonly privacy: IndexerPrivacy = "public";

  readonly #http: HttpClient;

  constructor(options: KnabenIndexerOptions) {
    this.id = options.id;
    this.name = options.name;
    this.#http = createHttpClient({
      baseUrl: "https://api.knaben.org",
      // Knaben's own download redirects live on these hosts. A magnet is
      // returned directly and never fetched; a redirect that leaves them is
      // refused like any other foreign origin.
      allowOrigins: ["https://knaben.org", "https://knaben.xyz", "https://knaben.eu"],
      timeoutMs: options.timeoutMs ?? CONFIG.http.timeoutMs.default,
      retries: options.retries,
      fetch: options.fetch,
      sleep: options.sleep,
      random: options.random,
    });
  }

  async capabilities(): Promise<IndexerCapabilities> {
    return indexerCapabilities({
      modes: { search: true, tv: true, movie: true, music: true },
      parameters: ["q"],
      parametersByMode: {
        search: ["q"],
        tv: ["q"],
        movie: ["q"],
        music: ["q"],
      },
      limits: { default: DEFAULT_RESULTS, max: MAX_RESULTS },
      categories: [100, 200, 300, 400, 500, 600, 900],
      pagination: "offset",
    });
  }

  async search(
    request: SearchRequest,
    options: IndexerSearchOptions = {},
  ): Promise<readonly Release[]> {
    const query = queryOf(request);
    if (request.kind === "text" && query.length === 0) {
      throw new TypeError("a text search needs a query");
    }
    const requestedLimit = request.limit ?? DEFAULT_RESULTS;
    // Validated, not clamped silently: a NaN used to reach the wire as
    // `size: NaN`, and the loop that fills the page then never terminated on
    // its own condition.
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
      throw new TypeError("limit must be a positive integer");
    }
    const limit = Math.min(requestedLimit, MAX_RESULTS);
    const offset = request.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new TypeError("offset must be a non-negative integer");
    }

    const body: Record<string, unknown> = {
      order_by: "date",
      order_direction: "desc",
      from: offset,
      size: limit,
      hide_unsafe: true,
    };
    if (query.length > 0) {
      body.search_type = "100%";
      body.search_field = "title";
      body.query = query;
    }

    const payload = await this.#post(body, options.signal);
    const hits = isRecord(payload) && Array.isArray(payload.hits) ? payload.hits : null;
    if (hits === null) {
      throw new IndexerError("invalid-response", `${this.name}: response has no hits array`);
    }

    const releases: Release[] = [];
    const refused: string[] = [];
    for (const hit of hits) {
      const mapped = releaseOf(hit);
      if (typeof mapped === "string") {
        refused.push(mapped);
        continue;
      }
      releases.push(mapped);
      if (releases.length >= limit) break;
    }
    // A response whose rows cannot be read is a short list that looks exactly
    // like a site with few results. The count and the first reason make it a
    // refusal instead.
    if (refused.length > 0) {
      loggerFor("indexer").warn("knaben rows refused", {
        indexer: this.name,
        refused: refused.length,
        accepted: releases.length,
        reason: refused[0],
      });
    }
    return releases;
  }

  async resolve(downloadUrl: string): Promise<DownloadPayload> {
    const target = downloadUrl.trim();
    if (target.startsWith("magnet:")) return { kind: "magnet", uri: target };

    let url: string;
    try {
      url = new URL(target).toString();
    } catch {
      throw new IndexerError("invalid-response", `${this.name}: download url is not absolute`);
    }

    let response: HttpResponse;
    try {
      response = await this.#http.request({
        url,
        maxBytes: CONFIG.http.maxPayloadBytes.default,
      });
    } catch (error) {
      if (HttpError.is(error)) {
        if (error.status === 404 || error.status === 410) {
          throw new IndexerError("gone", `${this.name}: the release is gone (HTTP ${error.status})`, {
            cause: error,
          });
        }
        throw this.#asIndexerError(error);
      }
      throw error;
    }

    if (looksLikeTorrent(response.bytes)) {
      return { kind: "torrent", bytes: response.bytes };
    }
    if (looksLikeNzb(response.bytes)) {
      return { kind: "nzb", bytes: response.bytes };
    }
    throw new IndexerError(
      "invalid-response",
      `${this.name}: payload is neither a torrent nor an nzb (received ${response.bytes.byteLength} bytes)`,
    );
  }

  async test(): Promise<void> {
    const payload = await this.#post({
      order_by: "date",
      order_direction: "desc",
      from: 0,
      size: 1,
      hide_unsafe: true,
    });
    if (!isRecord(payload) || !Array.isArray(payload.hits)) {
      throw new IndexerError("invalid-response", `${this.name}: response has no hits array`);
    }
  }

  async #post(body: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown> {
    let response: HttpResponse;
    try {
      response = await this.#http.request({
        url: API_URL,
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        maxBytes: CONFIG.http.maxJsonBytes.default,
        retryable: true,
        signal,
      });
    } catch (error) {
      if (HttpError.is(error)) throw this.#asIndexerError(error);
      throw error;
    }
    try {
      return response.json();
    } catch (error) {
      throw new IndexerError("invalid-response", `${this.name}: response is not JSON`, {
        cause: error,
      });
    }
  }

  #asIndexerError(error: HttpError): IndexerError {
    const kind =
      error.kind === "auth"
        ? "auth"
        : error.kind === "rate-limited"
          ? "rate-limited"
          : error.kind === "invalid-response" || error.kind === "too-large"
            ? "invalid-response"
            : error.kind === "unsupported"
              ? "unsupported"
              : "unavailable";
    return new IndexerError(kind, `${this.name}: ${error.message}`, {
      cause: error,
      ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
    });
  }
}
