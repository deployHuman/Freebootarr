/**
 * The one outbound HTTP client.
 *
 * Every rule that used to be re-typed per adapter lives here: the origin lock,
 * the redirect walk, the byte cap, the timeout, the retry policy and the
 * status-to-kind mapping. An adapter that bypasses this module reintroduces
 * the SSRF hole, the unbounded buffer and the silently different backoff curve
 * that this file exists to remove.
 *
 * Three properties are deliberate:
 * - the origin lock runs before a socket is opened, and a loopback, link-local
 *   or metadata host is refused even when allowlisted (only the configured
 *   `baseUrl` origin may be one, because that is how a homelab runs a proxy);
 * - the byte cap is enforced on the stream, not on `content-length`, so a
 *   lying header cannot make the process buffer an unbounded body;
 * - an error message never contains a query string, because an indexer URL
 *   carries an apikey there.
 */

import { CONFIG } from "../config/index.js";
import { requireNonNegativeInteger, requirePositiveFiniteNumber } from "../validators.js";
import {
  HttpError,
  type HttpRequest,
  type HttpResponse,
} from "./types.js";
import { attachBodyRelease, buildResponse, cancelBody, readCapped } from "./client-body.js";
import {
  REDIRECT_STATUSES,
  redirectTarget,
  rewriteRedirectRequest,
} from "./client-redirect.js";
import {
  backoffDelay,
  combineSignals,
  isRetryable,
  parseRetryAfter,
  RETRY_AFTER_CEILING_MS,
} from "./client-retry.js";
import { createUrlPolicy } from "./client-url.js";

export { readCappedText } from "./client-body.js";
export { backoffDelay, RETRY_AFTER_CEILING_MS } from "./client-retry.js";

/**
 * Every optional field admits an explicit `undefined`: these options are
 * routinely built by passing an adapter's own optional settings straight
 * through, and "absent" and "undefined" mean the same thing here.
 */
export interface HttpClientOptions {
  /** Origin lock plus URL building for relative request paths. */
  baseUrl?: string | undefined;
  /** Extra origins, e.g. a tracker CDN. A loopback one is still refused. */
  allowOrigins?: readonly string[] | undefined;
  /**
   * Extra origins by hostname suffix, for a provider that serves its images
   * from a numbered CDN host (`ia801504.us.archive.org`). A suffix must start
   * with a dot and is matched on the label boundary only, so
   * `.archive.org` admits `archive.org` and `x.archive.org` but never
   * `notarchive.org` or `archive.org.evil.test`. Loopback and link-local names
   * are still refused before this is consulted.
   */
  allowOriginSuffixes?: readonly string[] | undefined;
  headers?: Readonly<Record<string, string>> | undefined;
  timeoutMs?: number | undefined;
  retries?: number | undefined;
  maxRedirects?: number | undefined;
  fetch?: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
  now?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  random?: (() => number) | undefined;
  userAgent?: string | undefined;
}

export interface HttpClient {
  request(request: HttpRequest): Promise<HttpResponse>;
  getJson(url: string, init?: Omit<HttpRequest, "url">): Promise<unknown>;
  getText(url: string, init?: Omit<HttpRequest, "url">): Promise<string>;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const urlPolicy = createUrlPolicy(options);

  const timeoutMs = requirePositiveFiniteNumber(options.timeoutMs ?? CONFIG.http.timeoutMs.default, "timeoutMs");
  const retries = requireNonNegativeInteger(options.retries ?? CONFIG.http.retries.default, "retries");
  const maxRedirects = requireNonNegativeInteger(
    options.maxRedirects ?? CONFIG.http.maxRedirects.default,
    "maxRedirects",
  );
  const fetchImpl: (input: string, init?: RequestInit) => Promise<Response> =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        // Retry pauses must not keep a shutting-down process alive.
        setTimeout(resolve, ms).unref();
      }));
  const random = options.random ?? Math.random;

  const defaultHeaders = new Headers();
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    defaultHeaders.set(name, value);
  }
  if (!defaultHeaders.has("user-agent")) {
    defaultHeaders.set("user-agent", options.userAgent ?? CONFIG.http.userAgentProduct.default);
  }

  function statusError(response: Response, label: string): HttpError {
    const status = response.status;
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), now());
    const message = `${label} answered ${status}`;

    if (status === 401 || status === 403) {
      return new HttpError("auth", message, { status, retryAfterMs });
    }
    if (status === 429) {
      return new HttpError("rate-limited", message, { status, retryAfterMs });
    }
    if (status >= 500) {
      return new HttpError("unreachable", message, { status, retryAfterMs });
    }
    return new HttpError("invalid-response", message, { status, retryAfterMs });
  }

  async function send(
    url: URL,
    method: string,
    headers: Headers,
    body: string | Uint8Array | undefined,
    callerSignal: AbortSignal | undefined,
    mutating: boolean,
  ): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = combineSignals(timeoutSignal, callerSignal);
    const label = `${method} ${url.pathname}`;
    let handedOver = false;
    try {
      const response = await fetchImpl(url.toString(), {
        method,
        headers,
        // `RequestInit` declares `body?: BodyInit` without `undefined`; an
        // absent body and an explicit `undefined` body are the same request.
        ...(body === undefined ? {} : { body }),
        signal: combined.signal,
        redirect: "manual",
      });
      // The body read still needs the signal on the fallback path, so the pair
      // moves to the response and is released when that body is finished.
      attachBodyRelease(response, () => combined.dispose());
      handedOver = true;
      return response;
    } catch (cause) {
      // The timeout signal distinguishes "we gave up waiting" from a caller
      // abort or a refused connection; all three are `unreachable`, but only
      // the first is a timeout to the caller and only a mutating request can
      // have landed without an answer.
      const timedOut = timeoutSignal.aborted;
      throw new HttpError(
        "unreachable",
        timedOut ? `${label} timed out after ${timeoutMs} ms` : `${label} failed`,
        { cause, mayHaveLanded: mutating },
      );
    } finally {
      // A throw has no response to release against, so it disposes here; a
      // response carries the release until `readCapped` or `cancelBody` runs.
      if (!handedOver) combined.dispose();
    }
  }

  /** One logical request: redirect hops included, timeout per exchange. */
  async function exchange(
    initial: URL,
    method: HttpRequest["method"],
    headers: Headers,
    body: string | Uint8Array | undefined,
    maxBytes: number,
    callerSignal: AbortSignal | undefined,
    mutating: boolean,
    redirects: "follow" | "manual",
  ): Promise<HttpResponse> {
    let url = initial;
    let currentMethod: string = method ?? "GET";
    let currentBody = body;
    let currentHeaders = headers;

    for (let hop = 0; ; hop += 1) {
      urlPolicy.assertAllowed(url);
      const label = `${currentMethod} ${url.pathname}`;
      const response = await send(
        url,
        currentMethod,
        currentHeaders,
        currentBody,
        callerSignal,
        mutating,
      );

      if (!REDIRECT_STATUSES.has(response.status)) {
        if (response.status < 200 || response.status >= 300) {
          cancelBody(response);
          throw statusError(response, label);
        }
        const bytes = await readCapped(response, maxBytes, label, response.status);
        return buildResponse(response.status, response.headers, bytes, label);
      }

      if (redirects === "manual") {
        // The caller asked to see the hop: the status and its headers — the
        // `set-cookie` a login answers with — are the point of the request.
        const bytes = await readCapped(response, maxBytes, label, response.status);
        return buildResponse(response.status, response.headers, bytes, label);
      }

      if (hop >= maxRedirects) {
        cancelBody(response);
        throw new HttpError(
          "redirect-limited",
          `${label} redirected more than ${maxRedirects} times`,
          { status: response.status },
        );
      }

      const location = response.headers.get("location");
      cancelBody(response);
      if (location === null || location.trim().length === 0) {
        throw new HttpError("invalid-response", `${label} redirected without a location`, {
          status: response.status,
        });
      }

      const next = redirectTarget(url, location, label, response.status);
      const rewritten = rewriteRedirectRequest(
        { url, method: currentMethod, headers: currentHeaders, body: currentBody },
        response.status,
        next,
      );
      currentMethod = rewritten.method;
      currentHeaders = rewritten.headers;
      currentBody = rewritten.body;
      url = next;
    }
  }

  async function request(spec: HttpRequest): Promise<HttpResponse> {
    const method = spec.method ?? "GET";
    const retryable = spec.retryable ?? method === "GET";
    const mutating = spec.mutating ?? method !== "GET";
    const maxBytes = requirePositiveFiniteNumber(
      spec.maxBytes ?? CONFIG.http.maxPayloadBytes.default,
      "maxBytes",
    );
    const headers = new Headers(defaultHeaders);
    for (const [name, value] of Object.entries(spec.headers ?? {})) {
      headers.set(name, value);
    }
    const url = urlPolicy.resolve(spec.url);

    for (let attempt = 1; ; attempt += 1) {
      try {
        return await exchange(
          url,
          method,
          headers,
          spec.body,
          maxBytes,
          spec.signal,
          mutating,
          spec.redirects ?? "follow",
        );
      } catch (cause) {
        if (!HttpError.is(cause)) throw cause;
        // A caller that gave up must not be kept waiting by our own retry.
        if (!retryable || attempt > retries || !isRetryable(cause)) throw cause;
        if (spec.signal?.aborted === true) throw cause;
        const backoff = backoffDelay(attempt, { random });
        let delay = backoff;
        if (cause.retryAfterMs !== null) {
          delay =
            cause.kind === "rate-limited"
              ? Math.min(cause.retryAfterMs, RETRY_AFTER_CEILING_MS)
              : Math.max(backoff, Math.min(cause.retryAfterMs, CONFIG.http.backoffMaxMs.default));
        }
        await sleep(delay);
      }
    }
  }

  return {
    request,
    /**
     * `getJson` caps the body at `http.maxJsonBytes`, not at the payload cap.
     * JSON is the one body type where the *parsed* form is many times the text:
     * a 16 MiB search page becomes hundreds of MiB of rows, and the read is
     * already finished by the time the parse happens. A caller that knows better
     * passes `maxBytes`, and a caller reading a feed uses `getText` + `parseXml`,
     * which carries `http.maxXmlBytes` for the same reason.
     */
    async getJson(url, init = {}) {
      const response = await request({
        ...init,
        url,
        maxBytes: init.maxBytes ?? CONFIG.http.maxJsonBytes.default,
      });
      return response.json();
    },
    async getText(url, init = {}) {
      const response = await request({ ...init, url });
      return response.text();
    },
  };
}
