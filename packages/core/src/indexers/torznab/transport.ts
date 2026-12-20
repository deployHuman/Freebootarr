/**
 * Torznab/Newznab transport: URL building, pacing and refusal translation.
 *
 * Transport is the shared HTTP client's: origin lock, redirects, byte caps,
 * retries and timeouts are decided there. What stays here is only what the
 * protocol owns — the `t`/apikey request shape, the pacer shared per indexer
 * id, and the meaning of a 404 in a result link versus a feed request.
 */

import { CONFIG } from "../../config/index.js";
import {
  createHttpClient,
  HttpError,
  type HttpClient,
  type HttpResponse,
  type SerialThrottle,
} from "../../http/index.js";
import { parseXml, localName, type XmlElement } from "../xml.js";
import { IndexerError } from "../types.js";
import type { IndexerFetchLike } from "./options.js";

export interface TorznabTransportOptions {
  readonly name: string;
  /** The configured endpoint, already validated as http(s). */
  readonly base: URL;
  readonly apiKey: string | null;
  readonly allowOrigins: readonly string[];
  readonly timeoutMs: number;
  readonly retries: number;
  readonly fetch?: IndexerFetchLike | undefined;
  readonly now: () => number;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly random?: (() => number) | undefined;
  /** The process-wide pacer for this indexer id, built by the facade. */
  readonly pacer: SerialThrottle;
}

export class TorznabTransport {
  readonly base: URL;
  readonly #name: string;
  readonly #apiKey: string | null;
  readonly #http: HttpClient;
  readonly #pacer: SerialThrottle;

  constructor(options: TorznabTransportOptions) {
    this.#name = options.name;
    this.base = options.base;
    this.#apiKey = options.apiKey;
    this.#pacer = options.pacer;
    this.#http = createHttpClient({
      baseUrl: this.base.toString(),
      allowOrigins: options.allowOrigins,
      headers: { accept: "application/xml, text/xml;q=0.9, */*;q=0.1" },
      timeoutMs: options.timeoutMs,
      retries: options.retries,
      fetch: options.fetch,
      now: options.now,
      sleep: options.sleep,
      random: options.random,
    });
  }

  apiUrl(t: string, parameters: Readonly<Record<string, string>>): string {
    const url = new URL(this.base.toString());
    url.searchParams.set("t", t);
    for (const [key, value] of Object.entries(parameters)) {
      url.searchParams.set(key, value);
    }
    if (this.#apiKey !== null) url.searchParams.set("apikey", this.#apiKey);
    return url.toString();
  }

  /**
   * One GET through the shared client, with the adapter's own vocabulary on the
   * way out. `missing` is the adapter's semantics, not the transport's: a 404
   * on a download link is a deleted release (`gone`), a 404 on a feed is the
   * wrong endpoint (`unavailable`).
   */
  async get(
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

  async fetchXml(url: string, signal?: AbortSignal): Promise<XmlElement> {
    const response = await this.get(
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

  #asIndexerError(cause: unknown, missing: "gone" | "unavailable"): IndexerError {
    if (!HttpError.is(cause)) throw cause;

    const message = `${this.#name}: ${cause.message}`;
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

  #apiError(element: XmlElement): IndexerError {
    const code = Number(element.attributes.code ?? "");
    const description = (element.attributes.description ?? "").trim();
    const message = `${this.#name}: ${description.length > 0 ? description : "indexer error"}${Number.isFinite(code) ? ` (code ${code})` : ""}`;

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
}
