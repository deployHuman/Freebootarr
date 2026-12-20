/**
 * One request/error boundary for every media-server adapter.
 *
 * Jellyfin and Plex differ in their routes and payloads, not in what a refused
 * credential, a redirect, a timeout or a non-JSON answer means. Keeping that
 * translation here is what stops the second adapter from inventing a slightly
 * different `IntegrationError` for the same event.
 *
 * The adapter passes the credential's human name (`API key`, `Plex token`), so
 * the message names what the server actually refused without the adapter
 * spelling the same sentence again.
 */

import {
  createHttpClient,
  HttpError,
  type HttpClient,
  type HttpResponse,
} from "../http/index.js";
import { IntegrationError } from "./errors.js";
import { messageOf } from "../errors.js";

export interface IntegrationRequestOptions {
  readonly method?: "GET" | "POST" | "DELETE";
  readonly headers?: Readonly<Record<string, string>>;
  /** Serialised JSON body for a POST that carries one; adapters set Content-Type. */
  readonly body?: string;
  /** A 404 is "absent", not "broken", when the caller asked for one item. */
  readonly allowNotFound?: boolean;
}

export interface IntegrationHttpOptions {
  /** Already normalised by `normaliseBaseUrl`. */
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  /** The secret's human name, used when the server refuses it. */
  readonly credential: string;
  /** Headers every request carries, including the credential. */
  readonly headers: Readonly<Record<string, string>>;
  /** A test seam; the process uses the shared fetch. */
  readonly fetch?: typeof fetch;
}

export class IntegrationHttp {
  private readonly http: HttpClient;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly credential: string;

  constructor(options: IntegrationHttpOptions) {
    this.timeoutMs = options.timeoutMs;
    this.maxBytes = options.maxBytes;
    this.credential = options.credential;
    this.http = createHttpClient({
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs,
      // An adapter makes exactly one attempt per call; the shared client owns
      // the retry policy and its count stays at zero here.
      retries: 0,
      // A media server must not bounce the credential to another host, so a
      // redirect is a refusal rather than a hop.
      maxRedirects: 0,
      headers: options.headers,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async request(
    route: string,
    what: string,
    options?: Omit<IntegrationRequestOptions, "allowNotFound">,
  ): Promise<HttpResponse>;
  async request(
    route: string,
    what: string,
    options: IntegrationRequestOptions & { readonly allowNotFound: true },
  ): Promise<HttpResponse | null>;
  async request(
    route: string,
    what: string,
    options: IntegrationRequestOptions = {},
  ): Promise<HttpResponse | null> {
    try {
      return await this.http.request({
        url: route,
        method: options.method ?? "GET",
        maxBytes: this.maxBytes,
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(options.headers === undefined ? {} : { headers: options.headers }),
      });
    } catch (error) {
      // A 404 on a lookup for one item is absence, not a broken instance.
      if (options.allowNotFound === true && HttpError.is(error) && error.status === 404) {
        return null;
      }
      throw this.translate(error, what);
    }
  }

  /** One boundary: a transport or status failure leaves as the port's vocabulary. */
  private translate(error: unknown, what: string): IntegrationError {
    if (!HttpError.is(error)) {
      return new IntegrationError("unavailable", `${what} failed: ${messageOf(error)}`, {
        cause: error,
      });
    }
    if (
      error.kind === "redirect-limited" ||
      (error.status !== null && error.status >= 300 && error.status < 400)
    ) {
      return new IntegrationError(
        "invalid",
        `${what} was redirected; a media server must answer directly rather than forwarding its credential`,
      );
    }
    // A body read that failed after the headers arrived is a read failure, not
    // an answer from the server — even though the status was a 2xx.
    if (
      error.kind === "too-large" ||
      (error.status !== null && error.status >= 200 && error.status < 300)
    ) {
      return new IntegrationError(
        "unavailable",
        `reading ${what} failed: ${messageOf(error.cause ?? error)}`,
        { cause: error },
      );
    }
    if (error.status !== null) return this.failure(error.status, error.retryAfterMs, what);
    if (error.kind === "unreachable" && /timed out/.test(error.message)) {
      return new IntegrationError(
        "unavailable",
        `${what} timed out after ${this.timeoutMs}ms`,
        { cause: error },
      );
    }
    return new IntegrationError(
      "unavailable",
      `${what} failed: ${messageOf(error.cause ?? error)}`,
      { cause: error },
    );
  }

  private failure(status: number, retryAfter: number | null, what: string): IntegrationError {
    if (status === 401 || status === 403) {
      return new IntegrationError(
        "auth",
        `${what}: the server refused the ${this.credential} (HTTP ${status})`,
      );
    }
    if (status === 429) {
      return new IntegrationError(
        "rate-limited",
        `${what}: the server is rate limiting requests (HTTP 429)`,
        retryAfter === null ? {} : { retryAfterMs: retryAfter },
      );
    }
    if (status === 404) {
      return new IntegrationError(
        "invalid",
        `${what}: the server answered HTTP 404; check the base URL`,
      );
    }
    if (status >= 500 || status === 408) {
      return new IntegrationError("unavailable", `${what}: the server answered HTTP ${status}`);
    }
    return new IntegrationError("invalid", `${what}: the server answered HTTP ${status}`);
  }

  readJson(response: HttpResponse, what: string): unknown {
    let text: string;
    try {
      text = response.text();
    } catch (error) {
      throw new IntegrationError("unavailable", `reading ${what} failed: ${messageOf(error)}`, {
        cause: error,
      });
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (cause) {
      throw new IntegrationError("invalid", `${what} was not JSON`, { cause });
    }
  }
}
