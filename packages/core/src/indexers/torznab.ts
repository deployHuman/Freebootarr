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
 */

import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";

import { CONFIG } from "../config/index.js";
import { requireText } from "../validators.js";
import { startsWithBytes } from "./payload.js";
import {
  createHttpClient,
  HttpError,
  indexerPacer,
  type HttpClient,
  type HttpResponse,
  type ThrottleClock,
} from "../http/index.js";
import {
  capsCacheKey,
  indexerCapsCache,
  type CapsCache,
  type IndexerCapsDocument,
} from "./caps-cache.js";
import {
  fromNewznabCategories,
  mapReleaseCategories,
  toNewznabCategories,
} from "./categories.js";
import {
  childElements,
  firstChild,
  localName,
  parseXml,
  type XmlElement,
} from "./xml.js";
import {
  IndexerError,
  indexerCapabilities,
  release,
  requireIndexerPrivacy,
  requireIndexerProtocol,
  SEARCH_MODES,
  type DownloadPayload,
  type Indexer,
  type IndexerCapabilities,
  type IndexerCapabilitiesStatus,
  type IndexerPrivacy,
  type IndexerProtocol,
  type IndexerSearchModes,
  type IndexerSearchOptions,
  type Release,
  type SearchMode,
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

/** Injectable so a test can answer without a socket; defaults to global fetch. */
export type IndexerFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TorznabIndexerOptions {
  readonly id: string;
  readonly name: string;
  /** The `api` endpoint, or a full URL that already carries an apikey. */
  readonly url: string;
  readonly apiKey?: string | undefined;
  readonly privacy: IndexerPrivacy;
  /** Defaults to torrent; a Newznab endpoint serving NZBs sets usenet. */
  readonly protocol?: IndexerProtocol | undefined;
  readonly fetch?: IndexerFetchLike | undefined;
  /** Injected clock for the capabilities cache. */
  readonly now?: (() => number) | undefined;
  readonly capabilitiesTtlMs?: number | undefined;
  /**
   * Serial spacing for this indexer. Defaults to
   * `CONFIG.provider.requestIntervalMs`, the one interval this build declares;
   * the pacer itself is process-wide and keyed by indexer id, so rebuilding the
   * adapter does not reset it.
   */
  readonly requestIntervalMs?: number | undefined;
  /**
   * Clock the pacer waits on. Tests inject one; production uses the system
   * clock. When both `now` and `sleep` are supplied they are used together, so
   * a single fake pair drives the capabilities TTL, the pace and retry backoff.
   */
  readonly paceClock?: ThrottleClock | undefined;
  /**
   * Capability cache. Defaults to the process-wide one, which is what lets a
   * rebuilt adapter reuse the last snapshot.
   */
  readonly capsCache?: CapsCache<IndexerCapsDocument> | undefined;
  /**
   * Extra hosts a download link may point at, beyond the indexer's own origin.
   *
   * A feed is untrusted input, so a link that leaves the indexer's origin is
   * refused unless the operator names the host here. That keeps a compromised
   * or malicious indexer from aiming the server at a private address, while
   * still allowing a tracker that serves downloads from its own CDN.
   */
  readonly downloadHosts?: readonly string[] | undefined;
  /**
   * Hard ceiling on one HTTP exchange. Defaults to
   * `CONFIG.indexer.requestTimeoutSeconds`, the key an operator tunes.
   */
  readonly timeoutMs?: number | undefined;
  /** Retries for an idempotent read; defaults to `CONFIG.indexer.retryCount`. */
  readonly retries?: number | undefined;
  /** Injected so a test never waits on a real backoff. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Injected so a test can pin the jitter. */
  readonly random?: (() => number) | undefined;
}

interface CapabilitiesSnapshot {
  readonly capabilities: IndexerCapabilities;
  /** The wire ids the caps document declared, for query filtering. */
  readonly declared: ReadonlySet<number>;
  readonly fetchedAt: number;
  /** The last refresh failed and this is the previous good document. */
  readonly stale: boolean;
  readonly lastError: string | null;
}

const NZB_SNIFF_BYTES = 64 * 1024;

const SEARCH_PARAMETER: Readonly<Record<SearchRequest["kind"], string>> = {
  text: "search",
  tv: "tvsearch",
  movie: "movie",
  music: "music",
};

/** The request kind `text` maps onto the caps mode named `search`. */
const CAPS_MODE_FOR_KIND: Readonly<Record<SearchRequest["kind"], SearchMode>> = {
  text: "search",
  tv: "tv",
  movie: "movie",
  music: "music",
};

/** Newznab caps calls the music mode audio-search; Torznab uses both. */
const CAPS_MODE_ELEMENTS: Readonly<Record<SearchMode, readonly string[]>> = {
  search: ["search"],
  tv: ["tv-search"],
  movie: ["movie-search"],
  music: ["music-search", "audio-search"],
};

const TORRENT_PREFIX = new TextEncoder().encode("d8:announce");

function positiveInteger(value: unknown): number | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseCount(value: string | null | undefined): number | null {
  if (value === undefined || value === null || value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function isAvailable(value: string | undefined): boolean {
  const normalised = (value ?? "").trim().toLowerCase();
  return normalised === "yes" || normalised === "true" || normalised === "1";
}

function elementsNamed(element: XmlElement, ...names: readonly string[]): XmlElement[] {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return element.children.filter((child) => wanted.has(localName(child.name).toLowerCase()));
}

function textNamed(element: XmlElement, ...names: readonly string[]): string | null {
  for (const child of elementsNamed(element, ...names)) {
    const found = child.text.trim();
    if (found.length > 0) return found;
  }
  return null;
}

function collectNewznabCategories(element: XmlElement, into: Set<number>): void {
  for (const child of element.children) {
    const name = localName(child.name);
    if (name !== "category" && name !== "subcat") continue;
    const id = Number(child.attributes.id);
    if (Number.isInteger(id) && id > 0) into.add(id);
    collectNewznabCategories(child, into);
  }
}

function looksLikeNzb(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, NZB_SNIFF_BYTES)).toString("latin1");
  const start = head.replace(/^\uFEFF/, "").trimStart();
  if (!start.startsWith("<?xml") && !start.startsWith("<nzb")) return false;
  return /<nzb(\s|>)/.test(head);
}

function invalid(message: string): IndexerError {
  return new IndexerError("invalid-response", message);
}

export class TorznabIndexer implements Indexer {
  readonly id: string;
  readonly name: string;
  readonly protocol: IndexerProtocol;
  readonly privacy: IndexerPrivacy;

  readonly #base: URL;
  readonly #apiKey: string | null;
  readonly #http: HttpClient;
  readonly #now: () => number;
  readonly #ttl: number;
  readonly #capsCache: CapsCache<IndexerCapsDocument>;
  readonly #capsKey: string;
  readonly #pacer: ReturnType<typeof indexerPacer>;

  constructor(options: TorznabIndexerOptions) {
    this.id = requireText(options.id, "id");
    this.name = requireText(options.name, "name");
    this.protocol = requireIndexerProtocol(options.protocol ?? "torrent");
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
    this.#base = base;

    this.#apiKey =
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
    this.#pacer = indexerPacer(this.id, {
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
    this.#http = createHttpClient({
      baseUrl: this.#base.toString(),
      allowOrigins,
      headers: { accept: "application/xml, text/xml;q=0.9, */*;q=0.1" },
      timeoutMs,
      retries: options.retries ?? CONFIG.indexer.retryCount.default,
      fetch: options.fetch,
      now: this.#now,
      sleep: options.sleep,
      random: options.random,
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

    const parameters = this.#searchParameters(request, snapshot);
    if (parameters === null) return [];

    const document = await this.#fetchXml(
      this.#apiUrl(SEARCH_PARAMETER[request.kind], parameters),
      options.signal,
    );
    // Mapping stops at the bound the request went out with. `parameters.limit`
    // is already the effective one (the caller's limit and the caps document's
    // maximum combined), so the parser and the request cannot disagree, and a
    // feed that sends more than was asked for cannot turn into more `Release`
    // objects than the caller will ever see.
    return this.#releases(document, Number(parameters.limit));
  }

  async resolve(downloadUrl: string): Promise<DownloadPayload> {
    const target = requireText(downloadUrl, "downloadUrl").trim();
    if (target.startsWith("magnet:")) return { kind: "magnet", uri: target };

    const current = this.#absoluteOrNull(target);
    if (current === null) {
      throw new IndexerError(
        "invalid-response",
        `${this.name}: download url is not absolute`,
      );
    }

    const response = await this.#get(
      current,
      CONFIG.http.maxPayloadBytes.default,
      "gone",
    );
    const bytes = response.bytes;

    if (startsWithBytes(bytes, TORRENT_PREFIX)) return { kind: "torrent", bytes };
    if (looksLikeNzb(bytes)) return { kind: "nzb", bytes };

    throw invalid(
      `${this.name}: payload is neither a torrent nor an nzb (received ${bytes.byteLength} bytes)`,
    );
  }

  async test(): Promise<void> {
    // Bypass the cache: a self-test that can be answered from memory proves
    // nothing about the endpoint's state today.
    await this.#snapshot(true);
  }

  #apiUrl(t: string, parameters: Readonly<Record<string, string>>): string {
    const url = new URL(this.#base.toString());
    url.searchParams.set("t", t);
    for (const [key, value] of Object.entries(parameters)) {
      url.searchParams.set(key, value);
    }
    if (this.#apiKey !== null) url.searchParams.set("apikey", this.#apiKey);
    return url.toString();
  }

  /**
   * The parameters a mode's caps declaration admits. The union is a fallback
   * for a capability object built by an older adapter; the Torznab parser
   * always fills the per-mode map, because a tracker may accept `q` for TV and
   * not for movies.
   */
  #declaredParameters(
    snapshot: CapabilitiesSnapshot,
    mode: SearchMode,
  ): ReadonlySet<string> {
    const byMode = snapshot.capabilities.parametersByMode;
    if (byMode !== undefined) return new Set(byMode[mode] ?? []);
    return new Set(snapshot.capabilities.parameters);
  }

  #supportsOffset(snapshot: CapabilitiesSnapshot, mode: SearchMode): boolean {
    const byMode = snapshot.capabilities.parametersByMode;
    if (byMode !== undefined) return (byMode[mode] ?? []).includes("offset");
    return snapshot.capabilities.pagination === "offset";
  }

  #requireParameter(
    declared: ReadonlySet<string>,
    mode: SearchMode,
    parameter: string,
  ): void {
    if (declared.has(parameter)) return;
    throw new IndexerError(
      "unsupported",
      `${this.name}: ${mode} search does not declare the ${parameter} parameter`,
    );
  }

  #searchParameters(
    request: SearchRequest,
    snapshot: CapabilitiesSnapshot,
  ): Record<string, string> | null {
    const mode = CAPS_MODE_FOR_KIND[request.kind];
    const declaredParameters = this.#declaredParameters(snapshot, mode);
    const parameters: Record<string, string> = {};
    const add = (name: string, value: string): void => {
      this.#requireParameter(declaredParameters, mode, name);
      parameters[name] = value;
    };

    switch (request.kind) {
      case "text":
        // `text` has no termless form in this port: without a declared `q`
        // there is no honest request to make, so the parameter is required.
        add("q", requireText(request.query, "query"));
        break;

      case "tv": {
        if (request.query !== undefined && request.query.trim().length > 0) {
          add("q", request.query.trim());
        }
        if (request.season !== undefined) {
          add("season", String(nonNegative(request.season, "season")));
        }
        if (request.episode !== undefined) {
          add("ep", String(nonNegative(request.episode, "episode")));
        } else if (request.absolute !== undefined) {
          // Torznab has no absolute-episode parameter; ep is the closest
          // standard slot and what sites exposing absolute numbering expect.
          add("ep", String(nonNegative(request.absolute, "absolute")));
        }
        break;
      }

      case "movie": {
        // A movie feed may be requested with no term at all; the id and year
        // parameters are selective on their own, and `t=movie` with no `q` is
        // how a tracker serves its recent-movies feed.
        if (request.query !== undefined && request.query.trim().length > 0) {
          add("q", request.query.trim());
        }
        if (request.year !== undefined) {
          add("year", String(nonNegative(request.year, "year")));
        }
        if (request.imdbId !== undefined) {
          add("imdbid", normaliseImdbId(request.imdbId));
        }
        if (request.tmdbId !== undefined) {
          add("tmdbid", digits(request.tmdbId, "tmdbId"));
        }
        break;
      }

      case "music": {
        if (request.query !== undefined && request.query.trim().length > 0) {
          add("q", request.query.trim());
        }
        if (request.artist !== undefined && request.artist.trim().length > 0) {
          add("artist", request.artist.trim());
        }
        if (request.album !== undefined && request.album.trim().length > 0) {
          add("album", request.album.trim());
        }
        break;
      }
    }

    if (request.limit !== undefined) {
      if (!Number.isInteger(request.limit) || request.limit < 1) {
        throw new TypeError("limit must be a positive integer");
      }
    }
    parameters.limit = String(
      Math.min(request.limit ?? snapshot.capabilities.limits.default, snapshot.capabilities.limits.max),
    );

    if (request.offset !== undefined) {
      if (!Number.isInteger(request.offset) || request.offset < 0) {
        throw new TypeError("offset must be a non-negative integer");
      }
      if (request.offset > 0) {
        // Sending an offset a tracker ignores re-serves page one, and a caller
        // that sees a full page asks again forever. An empty answer is the only
        // one that cannot be mistaken for "there is more".
        if (!this.#supportsOffset(snapshot, mode)) return null;
        parameters.offset = String(request.offset);
      }
    }

    if (request.categories !== undefined && request.categories.length > 0) {
      for (const category of request.categories) {
        if (!Number.isInteger(category) || category < 0) {
          throw new TypeError("categories must contain non-negative integer ids");
        }
      }
      const mapped = toNewznabCategories(request.categories, [...snapshot.declared]);
      if (mapped.length === 0) return null;
      parameters.cat = mapped.join(",");
    }

    return parameters;
  }

  async #snapshot(force: boolean): Promise<CapabilitiesSnapshot> {
    const now = this.#now();
    const read = force
      ? await this.#capsCache.refresh(this.#capsKey, {
          now,
          load: () => this.#loadCapabilities(),
        })
      : await this.#capsCache.get(this.#capsKey, {
          now,
          ttlMs: this.#ttl,
          load: () => this.#loadCapabilities(),
        });

    return {
      capabilities: read.value.capabilities,
      declared: read.value.declared,
      fetchedAt: read.fetchedAt,
      stale: read.stale,
      lastError: read.lastError,
    };
  }

  async #loadCapabilities(): Promise<IndexerCapsDocument> {
    const document = await this.#fetchXml(this.#apiUrl("caps", {}));
    const caps =
      localName(document.name).toLowerCase() === "caps"
        ? document
        : firstChild(document, "caps");
    if (caps === null) throw invalid(`${this.name}: response is not a caps document`);
    if (firstChild(caps, "server") === null) {
      throw invalid(`${this.name}: caps document has no server element`);
    }

    const limitsElement = firstChild(caps, "limits");
    const max = positiveInteger(limitsElement?.attributes.max) ?? 100;
    const fallbackDefault = Math.min(50, max);
    const declaredDefault = positiveInteger(limitsElement?.attributes.default);
    const def = Math.min(declaredDefault ?? fallbackDefault, max);

    const searching = firstChild(caps, "searching");
    const modes: Record<SearchMode, boolean> = {
      search: false,
      tv: false,
      movie: false,
      music: false,
    };
    const parameters = new Set<string>();
    const parametersByMode: Partial<Record<SearchMode, readonly string[]>> = {};
    let anyOffset = false;

    for (const mode of SEARCH_MODES) {
      let element: XmlElement | null = null;
      for (const name of CAPS_MODE_ELEMENTS[mode]) {
        element = searching === null ? null : firstChild(searching, name);
        if (element !== null) break;
      }
      if (element === null || !isAvailable(element.attributes.available)) continue;

      modes[mode] = true;
      const declaredParams = [
        ...new Set(
          (element.attributes.supportedParams ?? "")
            .split(",")
            .map((parameter) => parameter.trim().toLowerCase())
            .filter((parameter) => parameter.length > 0),
        ),
      ];
      parametersByMode[mode] = declaredParams;
      for (const parameter of declaredParams) parameters.add(parameter);
      if (declaredParams.includes("offset")) anyOffset = true;
    }

    const declared = new Set<number>();
    const categoriesElement = firstChild(caps, "categories");
    if (categoriesElement !== null) {
      collectNewznabCategories(categoriesElement, declared);
    }

    const capabilities = indexerCapabilities({
      modes: modes satisfies IndexerSearchModes,
      parameters: [...parameters],
      parametersByMode,
      limits: { max, default: def },
      categories: fromNewznabCategories([...declared]),
      pagination: anyOffset ? "offset" : "none",
    });

    return { capabilities, declared };
  }

  /**
   * One GET through the shared client, with the adapter's own vocabulary on the
   * way out. `missing` is the adapter's semantics, not the transport's: a 404
   * on a download link is a deleted release (`gone`), a 404 on a feed is the
   * wrong endpoint (`unavailable`).
   */
  async #get(
    url: string,
    maxBytes: number,
    missing: "gone" | "unavailable",
    signal?: AbortSignal,
  ): Promise<HttpResponse> {
    try {
      // One pacer per indexer, shared by every adapter instance: two searches
      // can never overlap, and the next one starts no sooner than the interval.
      return await this.#pacer.run(() => this.#http.request({ url, maxBytes, signal }));
    } catch (cause) {
      throw this.#asIndexerError(cause, missing);
    }
  }

  #asIndexerError(cause: unknown, missing: "gone" | "unavailable"): IndexerError {
    if (!HttpError.is(cause)) throw cause;

    const message = `${this.name}: ${cause.message}`;
    const options = { cause, retryAfterMs: cause.retryAfterMs ?? undefined };

    switch (cause.kind) {
      case "auth":
        return new IndexerError("auth", message, options);
      case "rate-limited":
        // A Retry-After is about the tracker, not the one call that saw it:
        // parking the whole queue is what stops the next search from walking
        // straight into the same 429.
        if (cause.retryAfterMs !== null) this.#pacer.defer(cause.retryAfterMs);
        return new IndexerError("rate-limited", message, options);
      case "unsupported":
      case "blocked-host":
        return new IndexerError("unsupported", message, options);
      case "unreachable":
        return new IndexerError("unavailable", message, options);
      case "invalid-response":
      case "too-large":
      case "redirect-limited":
        return cause.status === 404 || cause.status === 410
          ? new IndexerError(missing, message, options)
          : new IndexerError("invalid-response", message, options);
    }
  }

  async #fetchXml(url: string, signal?: AbortSignal): Promise<XmlElement> {
    const response = await this.#get(
      url,
      CONFIG.http.maxXmlBytes.default,
      "unavailable",
      signal,
    );

    const document = parseXml(response.bytes);
    if (localName(document.name).toLowerCase() === "error") {
      throw this.#apiError(document);
    }
    return document;
  }

  #apiError(element: XmlElement): IndexerError {
    const code = Number(element.attributes.code ?? "");
    const description = (element.attributes.description ?? "").trim();
    const message = `${this.name}: ${description.length > 0 ? description : "indexer error"}${Number.isFinite(code) ? ` (code ${code})` : ""}`;

    if (code === 100 || code === 101 || code === 102) {
      return new IndexerError("auth", message);
    }
    if (code === 200 || code === 201 || code === 202) {
      return new IndexerError("unsupported", message);
    }
    if (code === 203) return new IndexerError("gone", message);
    // In-band quota errors are a throttle, not a broken tracker: a caller can
    // back off, and calling it invalid-response would lose that.
    if (code === 300 || /request limit|too many requests|rate limit/i.test(description)) {
      return new IndexerError("rate-limited", message);
    }
    return new IndexerError("invalid-response", message);
  }

  #releases(document: XmlElement, limit: number): readonly Release[] {
    const root = localName(document.name).toLowerCase();
    let items: readonly XmlElement[];

    if (root === "rss") {
      const channel = firstChild(document, "channel");
      if (channel === null) throw invalid(`${this.name}: rss response has no channel`);
      items = childElements(channel, "item");
    } else if (root === "feed") {
      items = childElements(document, "entry");
    } else {
      throw invalid(`${this.name}: expected an rss or atom feed, got <${document.name}>`);
    }

    const byId = new Map<string, Release>();
    for (const item of items) {
      // Feed order is preserved; only the tail past the effective limit is
      // dropped, before it is mapped.
      if (byId.size >= limit) break;
      const parsed = this.#release(item);
      // First occurrence wins: the same guid appearing twice is the same
      // release, and a feed may legally repeat a category or enclosure.
      if (parsed !== null && !byId.has(parsed.id)) byId.set(parsed.id, parsed);
    }
    return [...byId.values()];
  }

  #release(item: XmlElement): Release | null {
    const title = textNamed(item, "title");
    if (title === null) return null;

    const attributes = new Map<string, string[]>();
    for (const attribute of elementsNamed(item, "attr")) {
      const name = attribute.attributes.name?.trim().toLowerCase();
      const value = attribute.attributes.value?.trim();
      if (name === undefined || name.length === 0 || value === undefined) continue;
      const values = attributes.get(name) ?? [];
      values.push(value);
      attributes.set(name, values);
    }
    const attributeValue = (name: string): string | null => attributes.get(name)?.[0] ?? null;

    const enclosure = elementsNamed(item, "enclosure")[0] ?? null;
    const links = elementsNamed(item, "link");
    const enclosureLink =
      links.find(
        (link) =>
          (link.attributes.rel ?? "").toLowerCase() === "enclosure" &&
          link.attributes.href !== undefined,
      ) ?? null;
    const alternateLink =
      links.find(
        (link) =>
          (link.attributes.rel === undefined ||
            link.attributes.rel.toLowerCase() === "alternate") &&
          link.attributes.href !== undefined,
      ) ?? null;
    const rssLink = textNamed(item, "link");
    const magnetAttribute = attributeValue("magneturl");

    const href =
      enclosure?.attributes.url ??
      enclosureLink?.attributes.href ??
      alternateLink?.attributes.href ??
      rssLink ??
      magnetAttribute;
    if (href === null || href === undefined) return null;

    const downloadUrl = this.#absoluteOrNull(href);
    if (downloadUrl === null) return null;

    const infoUrl = this.#absoluteOrNull(
      textNamed(item, "comments") ?? alternateLink?.attributes.href ?? "",
    );

    let sizeBytes: number | null = null;
    for (const candidate of [
      attributeValue("size"),
      textNamed(item, "size"),
      enclosure?.attributes.length,
      enclosureLink?.attributes.length,
    ]) {
      const parsed = parseCount(candidate);
      if (parsed !== null) {
        sizeBytes = parsed;
        break;
      }
    }

    const infohashRaw = attributeValue("infohash");
    const infoHash =
      infohashRaw !== null && infohashRaw.length > 0 ? infohashRaw.toLowerCase() : null;

    const magnetUri =
      magnetAttribute !== null && magnetAttribute.startsWith("magnet:")
        ? magnetAttribute
        : downloadUrl.startsWith("magnet:")
          ? downloadUrl
          : null;

    const rawDate = textNamed(item, "pubDate", "published", "updated", "date", "usenetdate");
    const publishedMs = rawDate === null ? Number.NaN : Date.parse(rawDate);
    const publishedAt = Number.isNaN(publishedMs)
      ? null
      : new Date(publishedMs).toISOString();

    const feedIdentifier = textNamed(item, "guid", "id") ?? infoHash ?? "";
    const id =
      feedIdentifier.length > 0
        ? feedIdentifier
        : `torznab:${this.id}:${createHash("sha1").update(downloadUrl).digest("hex")}`;

    const categoryTokens = [
      ...(attributes.get("category") ?? []),
      ...elementsNamed(item, "category").map((category) => category.text),
    ];
    const mapped = mapReleaseCategories(categoryTokens);

    return release({
      id,
      title,
      sizeBytes,
      publishedAt,
      categories: mapped.categories,
      indexerCategories: mapped.indexerCategories,
      downloadUrl,
      infoUrl,
      guid: feedIdentifier.length > 0 ? feedIdentifier : id,
      protocol: this.protocol,
      seeders: parseCount(attributeValue("seeders")),
      peers: parseCount(attributeValue("peers")),
      magnetUri,
      infoHash,
    });
  }

  #absoluteOrNull(href: string): string | null {
    const trimmed = href.trim();
    if (trimmed.length === 0) return null;
    try {
      const url = new URL(trimmed, this.#base);
      if (
        url.protocol !== "http:" &&
        url.protocol !== "https:" &&
        url.protocol !== "magnet:"
      ) {
        return null;
      }
      return url.toString();
    } catch {
      return null;
    }
  }
}

function nonNegative(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative integer`);
  }
  return value;
}

function digits(value: string, field: string): string {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) throw new TypeError(`${field} must be a numeric id`);
  return trimmed;
}

function normaliseImdbId(value: string): string {
  const trimmed = value.trim().replace(/^tt/i, "");
  if (!/^\d+$/.test(trimmed)) throw new TypeError("imdbId must be a numeric id");
  return trimmed;
}
