/**
 * The Torznab/Newznab adapter.
 *
 * These two dialects share one request generator, one caps negotiation and one
 * RSS/atom parser; only the protocol label and payload kind differ. Site
 * knowledge stays out of here: the caps document is the source of truth for
 * modes, limits and categories, and a tracker id that the canonical map does
 * not know is provenance, not a policy input.
 *
 * Transport is the shared HTTP client's: origin lock, redirects, byte caps,
 * retries and timeouts are decided there. What stays here is only what the
 * protocol owns — declared capability checks, payload magic, and the meaning of
 * a 404 in a result link versus a feed request.
 *
 * Two pieces deliberately outlive the adapter because the adapter is built per
 * request: the pacer (`http/throttle.ts`, one queue per indexer id) and the
 * capability snapshot (`caps-cache.ts`, last known good across a caps outage).
 *
 * Two deliberate divergences from a naive client:
 * - a 404 while resolving is `gone` (the release was deleted), while a 404 on
 *   search is `unavailable` (the endpoint is wrong) — they need opposite
 *   reactions;
 * - a category filter that maps to nothing declared returns no results without
 *   a request, because an unfiltered search would silently answer a different
 *   question than the caller asked.
 *
 * This file is the facade over the cohesive modules in `torznab/`: capability
 * negotiation, parameter building, feed parsing, download resolution and
 * transport each live in their own module behind these same three verbs.
 */

import { CONFIG } from "../config/index.js";
import { DOWNLOAD_PROTOCOL } from "../domain.js";
import { requireText } from "../validators.js";
import {
  capsCacheKey,
  indexerCapsCache,
  type CapsCache,
  type IndexerCapsDocument,
} from "./caps-cache.js";
import { indexerPacer } from "../http/index.js";
import { parseFeed } from "./torznab/feed.js";
import { parseCapsDocument, readCapsSnapshot, type CapsSnapshot } from "./torznab/caps.js";
import { resolveDownloadPayload } from "./torznab/download.js";
import { CAPS_MODE_FOR_KIND, SEARCH_PARAMETER, searchParameters } from "./torznab/params.js";
import type { TorznabIndexerOptions } from "./torznab/options.js";
import { TorznabTransport } from "./torznab/transport.js";
import {
  IndexerError,
  requireIndexerPrivacy,
  requireIndexerProtocol,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerCapabilitiesStatus,
  type IndexerPrivacy,
  type IndexerProtocol,
  type IndexerSearchOptions,
  type Release,
  type SearchRequest,
} from "./types.js";

export {
  CapsCache,
  capsCacheKey,
  indexerCapsCache,
  resetIndexerCapsCache,
  type CapsCacheRead,
  type IndexerCapsDocument,
} from "./caps-cache.js";
export type { IndexerFetchLike, TorznabIndexerOptions } from "./torznab/options.js";

export class TorznabIndexer implements Indexer {
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerProtocol;
  readonly privacy: IndexerPrivacy;

  readonly #now: () => number;
  readonly #ttl: number;
  readonly #capsCache: CapsCache<IndexerCapsDocument>;
  readonly #capsKey: string;
  readonly #transport: TorznabTransport;

  constructor(options: TorznabIndexerOptions) {
    this.id = requireText(options.id, "id");
    this.name = requireText(options.name, "name");
    this.protocol = requireIndexerProtocol(options.protocol ?? DOWNLOAD_PROTOCOL.torrent);
    this.privacy = requireIndexerPrivacy(options.privacy);

    let base: URL;
    try {
      base = new URL(requireText(options.url, "url"));
    } catch (cause) {
      throw new TypeError(`url must be an absolute URL (got ${options.url})`, { cause });
    }
    if (base.protocol !== "http:" && base.protocol !== "https:") {
      throw new TypeError("url must use http or https");
    }

    const apiKey =
      options.apiKey === undefined ? null : requireText(options.apiKey, "apiKey").trim();

    const ttl = options.capabilitiesTtlMs ?? CONFIG.indexer.capabilitiesTtlMs.default;
    if (!Number.isFinite(ttl) || ttl < 0) {
      throw new TypeError("capabilitiesTtlMs must be a non-negative number");
    }
    this.#ttl = ttl;

    const intervalMs =
      options.requestIntervalMs ?? CONFIG.provider.requestIntervalMs.default;
    if (!Number.isFinite(intervalMs) || intervalMs < 0) {
      throw new RangeError("requestIntervalMs must be a non-negative finite number");
    }
    // A frozen `now` with a real `sleep` would sleep forever, so the injected
    // pair is only used together; otherwise the system clock wins.
    const paceClock =
      options.paceClock ??
      (options.now !== undefined && options.sleep !== undefined
        ? { now: options.now, sleep: options.sleep }
        : undefined);
    const pacer = indexerPacer(this.id, {
      intervalMs,
      ...(paceClock === undefined ? {} : { clock: paceClock }),
    });

    this.#capsCache = options.capsCache ?? indexerCapsCache();
    this.#capsKey = capsCacheKey(this.id, base);

    // A download host is a hostname, not an origin, because the feed does not
    // say which scheme its CDN speaks. Both are allowlisted so the transport
    // keeps the old host-level rule; the loopback/metadata refusal still wins.
    const allowOrigins: string[] = [];
    for (const host of options.downloadHosts ?? []) {
      const name = requireText(host, "downloadHosts entry").trim().toLowerCase();
      allowOrigins.push(`http://${name}`, `https://${name}`);
    }

    const timeoutMs =
      options.timeoutMs ?? CONFIG.indexer.requestTimeoutSeconds.default * 1_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError("timeoutMs must be a positive number");
    }

    this.#now = options.now ?? (() => Date.now());
    this.#transport = new TorznabTransport({
      name: this.name,
      base,
      apiKey,
      allowOrigins,
      timeoutMs,
      retries: options.retries ?? CONFIG.indexer.retryCount.default,
      fetch: options.fetch,
      now: this.#now,
      sleep: options.sleep,
      random: options.random,
      pacer,
    });
  }

  async capabilities(): Promise<IndexerCapabilities> {
    return (await this.#snapshot(false)).capabilities;
  }

  async capabilitiesStatus(): Promise<IndexerCapabilitiesStatus> {
    const snapshot = await this.#snapshot(false);
    return {
      capabilities: snapshot.capabilities,
      fetchedAt: snapshot.fetchedAt,
      stale: snapshot.stale,
      lastError: snapshot.lastError,
    };
  }

  async search(
    request: SearchRequest,
    options: IndexerSearchOptions = {},
  ): Promise<readonly Release[]> {
    const snapshot = await this.#snapshot(false);
    if (!snapshot.capabilities.modes[CAPS_MODE_FOR_KIND[request.kind]]) {
      throw new IndexerError(
        "unsupported",
        `${this.name} does not declare ${request.kind} search`,
      );
    }

    const parameters = searchParameters(this.name, request, snapshot);
    if (parameters === null) return [];

    const document = await this.#transport.fetchXml(
      this.#transport.apiUrl(SEARCH_PARAMETER[request.kind], parameters),
      options.signal,
    );
    // Mapping stops at the bound the request went out with. `parameters.limit`
    // is already the effective one (the caller's limit and the caps document's
    // maximum combined), so the parser and the request cannot disagree, and a
    // feed that sends more than was asked for cannot turn into more `Release`
    // objects than the caller will ever see.
    return parseFeed({
      name: this.name,
      id: this.id,
      protocol: this.protocol,
      base: this.#transport.base,
      document,
      limit: Number(parameters.limit),
    });
  }

  async resolve(downloadUrl: string): Promise<DownloadPayload> {
    return resolveDownloadPayload({
      name: this.name,
      downloadUrl,
      base: this.#transport.base,
      get: (url, maxBytes, missing) => this.#transport.get(url, maxBytes, missing),
    });
  }

  async test(): Promise<void> {
    // Bypass the cache: a self-test that can be answered from memory proves
    // nothing about the endpoint's state today.
    await this.#snapshot(true);
  }

  async #snapshot(force: boolean): Promise<CapsSnapshot> {
    return readCapsSnapshot({
      cache: this.#capsCache,
      key: this.#capsKey,
      now: this.#now(),
      ttlMs: this.#ttl,
      force,
      load: async () =>
        parseCapsDocument(
          this.name,
          await this.#transport.fetchXml(this.#transport.apiUrl("caps", {})),
        ),
    });
  }
}
