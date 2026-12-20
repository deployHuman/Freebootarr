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

/**
 * A server that asks for a longer pause than this is asking the caller to come
 * back later; holding a worker for an hour is not obeying it. Not operator
 * editable: it is a bound on patience, not a tuning knob.
 *
 * Exported because a `Retry-After` is obeyed in two places — the retry in this
 * file and a provider-wide throttle defer — and the ceiling must be one number.
 */
export const RETRY_AFTER_CEILING_MS = 5 * 60_000;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * Loopback, link-local and metadata hosts are never fetched, even when listed
 * in `allowOrigins`. The configured `baseUrl` origin is exempt, because a
 * homelab indexer legitimately runs on 127.0.0.1.
 */
function isLinkLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "metadata" || host.endsWith(".internal")) return true;
  if (host === "::1" || host === "::" || host.startsWith("fe80:")) return true;
  if (host === "0.0.0.0") return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^127\./.test(host)) return true;
  // A v4-mapped v6 literal is the same address wearing a hat. WHATWG URL
  // normalises it to ::ffff:xxxx:yyyy, so decode it before deciding.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped !== null) {
    const [, highHex, lowHex] = mapped;
    // The pattern cannot match without both halves; a literal it cannot decode
    // is treated as blocked, because this check refuses rather than resolves.
    if (highHex === undefined || lowHex === undefined) return true;
    const high = Number.parseInt(highHex, 16);
    const low = Number.parseInt(lowHex, 16);
    return isLinkLocalHost(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  return false;
}

function parseAbsolute(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new TypeError(`${field} must be an absolute URL`, { cause });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError(`${field} must use http or https`);
  }
  return url;
}

/** Seconds or an HTTP date; absent or unparseable is `null`, never zero-by-guess. */
function parseRetryAfter(value: string | null, now: number): number | null {
  const raw = value?.trim();
  if (raw === undefined || raw.length === 0) return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const when = Date.parse(raw);
  return Number.isNaN(when) ? null : Math.max(0, when - now);
}

interface CombinedSignal {
  readonly signal: AbortSignal;
  /** Removes the fallback listeners; a no-op when `AbortSignal.any` built the signal. */
  dispose(): void;
}

/**
 * `AbortSignal.any` where it exists; the two-listener form otherwise.
 *
 * A caller may hold its signal for the life of the process, so the fallback
 * returns a disposer: two listeners per exchange that are never removed are a
 * `MaxListenersExceededWarning` and a retained closure per request.
 */
function combineSignals(timeout: AbortSignal, caller: AbortSignal | undefined): CombinedSignal {
  if (caller === undefined) return { signal: timeout, dispose: () => undefined };
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([timeout, caller]), dispose: () => undefined };
  }

  const controller = new AbortController();
  const forward = (signal: AbortSignal): void => controller.abort(signal.reason);
  const listening: { signal: AbortSignal; listener: () => void }[] = [];
  for (const signal of [timeout, caller]) {
    if (signal.aborted) {
      forward(signal);
      continue;
    }
    const listener = (): void => forward(signal);
    signal.addEventListener("abort", listener, { once: true });
    listening.push({ signal, listener });
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const { signal, listener } of listening) signal.removeEventListener("abort", listener);
      listening.length = 0;
    },
  };
}

/**
 * Exponential backoff with jitter.
 *
 * `attempt` is the number of the retry about to be made, starting at one, so
 * the first retry waits one `baseMs` step. The jitter is multiplicative and
 * applied before the cap, which keeps the curve J-shaped (each step roughly
 * doubles until it flattens) while never exceeding `maxMs`.
 */
export function backoffDelay(
  attempt: number,
  options: {
    baseMs?: number;
    maxMs?: number;
    jitterRatio?: number;
    random?: () => number;
  } = {},
): number {
  const baseMs = options.baseMs ?? CONFIG.http.backoffBaseMs.default;
  const maxMs = options.maxMs ?? CONFIG.http.backoffMaxMs.default;
  const jitterRatio = options.jitterRatio ?? CONFIG.http.jitterRatio.default;
  const random = options.random ?? Math.random;

  if (!Number.isFinite(attempt) || attempt < 0) {
    throw new RangeError("attempt must be a non-negative finite number");
  }
  if (!Number.isFinite(baseMs) || baseMs < 0) {
    throw new RangeError("baseMs must be a non-negative finite number");
  }
  if (!Number.isFinite(maxMs) || maxMs <= 0) {
    throw new RangeError("maxMs must be a positive finite number");
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new RangeError("jitterRatio must be between 0 and 1");
  }

  const exponent = Math.min(Math.max(0, Math.floor(attempt) - 1), 30);
  const raw = baseMs * 2 ** exponent;
  const jittered = raw * (1 - jitterRatio + 2 * jitterRatio * random());
  return Math.round(Math.min(maxMs, Math.max(0, jittered)));
}

/**
 * Which failures are worth another attempt. A 500 is a real answer and stays
 * final; 502/503/504 are a hop failing to answer.
 */
function isRetryable(error: HttpError): boolean {
  if (error.kind === "rate-limited") return true;
  if (error.status !== null) {
    return error.status === 502 || error.status === 503 || error.status === 504;
  }
  return error.kind === "unreachable";
}

/**
 * The fallback signal pair an exchange is still holding open, keyed by the
 * response whose body is not consumed yet.
 *
 * `AbortSignal.any` owns its listeners, so on the supported runtime nothing is
 * ever registered here. On the fallback the pair must outlive `fetch()`: the
 * signal is what cancels a body mid-read, and disposing at header time would
 * silently stop forwarding a caller's abort while the bytes are still arriving.
 * Every path that finishes with a response releases it — `cancelBody` for a
 * body that is discarded, `readCapped` for one that is read.
 */
const BODY_RELEASES = new WeakMap<Response, () => void>();

function releaseBody(response: Response): void {
  const release = BODY_RELEASES.get(response);
  if (release === undefined) return;
  BODY_RELEASES.delete(response);
  release();
}

function cancelBody(response: Response): void {
  releaseBody(response);
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // The body is irrelevant once the status or headers decided the outcome.
  }
}

/**
 * The first allocation for a body with no declared length. Small on purpose: a
 * small body never pays for a large reservation, and doubling reaches any cap
 * in a handful of steps instead of one allocation per chunk.
 */
const UNDECLARED_BODY_INITIAL_BYTES = 8 * 1024;

/**
 * Enforces `maxBytes` on the stream, so a missing or lying length cannot
 * overrun it.
 *
 * The output is one `Uint8Array` filled as chunks arrive: the declared
 * `content-length` sizes it up front (one allocation, no final copy), an
 * undeclared body grows by doubling up to the cap, and a chunk that would
 * exceed the cap is refused before it is copied rather than after.
 */
async function readCapped(
  response: Response,
  maxBytes: number,
  label: string,
  status: number,
): Promise<Uint8Array> {
  try {
    return await readCappedBytes(response, maxBytes, label, status);
  } finally {
    // The body is finished either way: read, refused or cut off.
    releaseBody(response);
  }
}

/**
 * What a body longer than the cap means: `refuse` is the client's answer to a
 * document that broke its own bound; `prefix` is a caller that asked for the
 * head of a body and wants the rest cancelled, not reported as a failure.
 */
type CapMode = "refuse" | "prefix";

async function readCappedBytes(
  response: Response,
  maxBytes: number,
  label: string,
  status: number,
  mode: CapMode = "refuse",
): Promise<Uint8Array> {
  const tooLarge = `${label} exceeds ${maxBytes} bytes`;
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  const hasDeclared = Number.isFinite(declared) && declared >= 0;
  if (hasDeclared && declared > maxBytes && mode === "refuse") {
    cancelBody(response);
    throw new HttpError("too-large", tooLarge, { status });
  }

  const body = response.body;
  if (body === null) return new Uint8Array(0);

  let buffer = new Uint8Array(
    hasDeclared ? Math.min(declared, maxBytes) : Math.min(UNDECLARED_BODY_INITIAL_BYTES, maxBytes),
  );
  let total = 0;

  const reader = body.getReader();
  try {
    for (;;) {
      let done: boolean;
      let value: unknown;
      try {
        const chunk = await reader.read();
        done = chunk.done;
        value = chunk.value;
      } catch (cause) {
        // A body cut off mid-stream is a transport failure, not a short answer;
        // without this the caller would see a raw stream error.
        throw new HttpError("unreachable", `${label} was cut off`, { cause, status });
      }
      if (done) break;
      if (!(value instanceof Uint8Array)) continue;
      const needed = total + value.byteLength;
      // Refuse before copying: pushing the chunk and checking afterwards
      // allocates the cap plus one chunk and then throws it away.
      if (needed > maxBytes) {
        // Cancel either way: the socket is freed even though the server has
        // more to say, which is the point of a cap.
        if (mode === "refuse") {
          await reader.cancel().catch(() => undefined);
          throw new HttpError("too-large", tooLarge, { status });
        }
        if (total < maxBytes) {
          const room = maxBytes - total;
          const take = Math.min(room, value.byteLength);
          if (total + take > buffer.byteLength) {
            const grown = new Uint8Array(total + take);
            grown.set(buffer.subarray(0, total));
            buffer = grown;
          }
          buffer.set(value.subarray(0, take), total);
          total += take;
        }
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (needed > buffer.byteLength) {
        let capacity = Math.min(
          Math.max(buffer.byteLength, UNDECLARED_BODY_INITIAL_BYTES),
          maxBytes,
        );
        while (capacity < needed) capacity = Math.min(capacity * 2, maxBytes);
        const grown = new Uint8Array(capacity);
        grown.set(buffer.subarray(0, total));
        buffer = grown;
      }
      buffer.set(value, total);
      total = needed;
      // A prefix is exactly the cap: waiting for one more chunk only to learn
      // the body continues pulls bytes nobody asked for. Cancel now.
      if (mode === "prefix" && total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  // A declared body normally lands exactly on its reservation. An undeclared
  // one can leave up to one doubling of spare capacity, which this view hides:
  // its byteLength is exactly the body's.
  return buffer.byteLength === total ? buffer : buffer.subarray(0, total);
}

/**
 * Reads at most `maxBytes` of a body and cancels the rest.
 *
 * A discovery probe keeps the first few KiB of whatever a stranger answers and
 * throws the remainder away; a longer body is the observation, not a refusal,
 * so `readCapped`'s `too-large` is the wrong answer. The loop still lives here,
 * beside the cap it mirrors: a prefix sliced off `await response.text()` would
 * allocate the whole body first, which is the unbounded read this module exists
 * to prevent.
 */
export async function readCappedText(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<string> {
  const cap = requirePositiveFiniteNumber(maxBytes, "maxBytes");
  try {
    const bytes = await readCappedBytes(response, cap, label, response.status, "prefix");
    return new TextDecoder("utf-8").decode(bytes);
  } finally {
    // The body is finished either way: prefix read, or cut off mid-stream.
    releaseBody(response);
  }
}

function buildResponse(
  status: number,
  headers: Headers,
  bytes: Uint8Array,
  label: string,
): HttpResponse {
  let text: string | null = null;
  const decode = (): string => {
    text ??= new TextDecoder("utf-8").decode(bytes);
    return text;
  };
  return {
    status,
    headers,
    bytes,
    text: decode,
    json(): unknown {
      const body = decode();
      try {
        return JSON.parse(body) as unknown;
      } catch (cause) {
        throw new HttpError("invalid-response", `${label} answered with invalid json`, {
          cause,
          status,
        });
      }
    },
  };
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const baseUrl = options.baseUrl === undefined ? null : parseAbsolute(options.baseUrl, "baseUrl");
  // A relative path resolved against a base with a path prefix must keep that
  // prefix, so the base is treated as a directory (query and hash dropped).
  const baseForRelative =
    baseUrl === null
      ? null
      : (() => {
          const directory = new URL(baseUrl.href);
          directory.search = "";
          directory.hash = "";
          if (!directory.pathname.endsWith("/")) directory.pathname += "/";
          return directory;
        })();

  const allowOrigins = new Set<string>();
  for (const entry of options.allowOrigins ?? []) {
    allowOrigins.add(parseAbsolute(entry, "allowOrigins entry").origin);
  }

  // A suffix is a hostname rule, not an origin rule: the CDN number in front of
  // `us.archive.org` changes per request, and listing every host would be a
  // list that goes stale. The leading dot is required so a caller cannot write
  // `archive.org` and accidentally admit `evil-archive.org`.
  const allowSuffixes: string[] = [];
  for (const entry of options.allowOriginSuffixes ?? []) {
    const suffix = entry.trim().toLowerCase();
    if (!suffix.startsWith(".") || suffix.length < 3 || suffix.includes("/")) {
      throw new TypeError("allowOriginSuffixes entries must be a leading-dot hostname suffix");
    }
    allowSuffixes.push(suffix);
  }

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

  function resolveUrl(raw: string): URL {
    if (baseUrl === null) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch (cause) {
        throw new HttpError("unsupported", "request url is not absolute and no baseUrl is set", {
          cause,
        });
      }
      return url;
    }
    try {
      return new URL(raw, baseForRelative ?? baseUrl);
    } catch (cause) {
      throw new HttpError("unsupported", "request url cannot be parsed", { cause });
    }
  }

  /** The origin lock. Runs for the first URL and for every redirect hop. */
  function assertAllowed(url: URL): void {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new HttpError("unsupported", `${url.protocol} is not an http scheme`);
    }
    // The operator configured this origin, so loopback and LAN are allowed here.
    if (baseUrl !== null && url.origin === baseUrl.origin) return;
    if (isLinkLocalHost(url.hostname)) {
      throw new HttpError(
        "blocked-host",
        `${url.hostname} is a loopback, link-local or metadata host and is never a request target`,
      );
    }
    if (allowOrigins.has(url.origin)) return;
    const hostname = url.hostname.toLowerCase();
    if (
      allowSuffixes.some(
        (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix),
      )
    ) {
      return;
    }
    throw new HttpError(
      "blocked-host",
      `${url.host} left the configured origin and is not allowlisted`,
    );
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
      BODY_RELEASES.set(response, () => combined.dispose());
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
      assertAllowed(url);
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

      let next: URL;
      try {
        next = new URL(location, url);
      } catch (cause) {
        throw new HttpError("invalid-response", `${label} redirected to an unusable location`, {
          cause,
          status: response.status,
        });
      }

      // A credential meant for the API host must not travel to a CDN the feed
      // named; the origin lock allows the hop, not the secret.
      if (next.origin !== url.origin) {
        currentHeaders = new Headers(currentHeaders);
        for (const name of ["authorization", "cookie", "proxy-authorization"]) {
          currentHeaders.delete(name);
        }
      }

      // 303 always becomes a GET; 301/302 on a POST is the historical rewrite.
      // 307/308 must keep the body, which is why they exist.
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
        currentHeaders = new Headers(currentHeaders);
        currentHeaders.delete("content-type");
        currentHeaders.delete("content-length");
      }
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
    const url = resolveUrl(spec.url);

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
