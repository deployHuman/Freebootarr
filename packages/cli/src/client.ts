/**
 * The one place a Freebootarr request is made.
 *
 * Three rules are enforced here rather than at every call site:
 * the API key travels only as `?apikey=`, a timeout always exists, and no
 * error message may contain the URL or the key. Seerr and Bazarr authenticate
 * with a query parameter, so the CLI sends it now even though the server does
 * not check it yet; when auth lands the wire format already matches.
 */

import { ApiError, CliError, UnreachableError } from "./errors.js";
import { SSE_MAX_FRAME_CHARS, SseParser, type SseFrame } from "./sse.js";

export const DEFAULT_API_URL = "http://127.0.0.1:8484";
export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The most one reply may be read into memory.
 *
 * The CLI cannot import `core`'s transport bounds, so this is the client's own
 * number. It is far above any legitimate reply — the widest paged route is
 * `config.list.maxLimit` rows, a few hundred bytes each, so 64 MiB leaves room
 * for two orders of magnitude of headroom — and low enough that a runaway or
 * hostile server cannot exhaust the process that prints it. Enforced while
 * reading, so a reply that never ends is cut at the cap rather than at OOM.
 */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

/**
 * The frame the client yields when the parser had to discard one.
 *
 * `EventSource` would fail the connection; a CLI that follows a log should not
 * lose the rest of it, so the drop is reported as a frame a command prints
 * like any other. Commands that switch on a frame name fall through to their
 * generic branch and print it.
 */
export const SSE_DROPPED_EVENT = "frame-dropped";

/** A reply past the cap; the caller turns it into the CLI's own error. */
class OversizedReplyError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`the reply is larger than ${String(limit)} bytes; refusing to load it`);
    this.name = "OversizedReplyError";
    this.limit = limit;
  }
}

/**
 * Read a reply body under a byte cap. `response.text()` has no bound of its
 * own: a slow or endless body would grow until the process died, and a timeout
 * ends only when the caller says so.
 *
 * Exported so the cap can be proven with a few bytes instead of a 64 MiB
 * fixture; `request` and `stream` call it with `MAX_RESPONSE_BYTES`.
 */
export async function readCapped(response: Response, limit: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    const value: unknown = chunk.value;
    if (!(value instanceof Uint8Array)) {
      throw new UnreachableError("the response body yielded a non-byte chunk");
    }
    size += value.byteLength;
    if (size > limit) {
      try {
        await reader.cancel();
      } catch {
        // The reply is discarded either way; there is nobody to tell.
      }
      throw new OversizedReplyError(limit);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface QueryValues {
  /** An array becomes one repeated parameter, which is how `include` is read. */
  readonly [name: string]: string | number | boolean | readonly string[] | undefined;
}

export interface RequestOptions {
  query?: QueryValues;
  body?: unknown;
}

export interface RequestPreview {
  method: HttpMethod;
  /** The request path only. Query values are shown separately, never as a string. */
  path: string;
  query?: Record<string, string | number | boolean | string[]>;
  body?: unknown;
}

/** Thrown instead of sending a non-GET request while `--dry-run` is set. */
export class DryRunError extends Error {
  readonly preview: RequestPreview;

  constructor(preview: RequestPreview) {
    super("dry run");
    this.name = "DryRunError";
    this.preview = preview;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  dryRun?: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pull the server's error message without ever echoing the request target. */
function messageFrom(body: unknown, fallback: string): string {
  if (isRecord(body) && isRecord(body.error)) {
    const message = body.error.message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return fallback;
}

/** The server's structured refusal, when it sent one. */
function detailsFrom(body: unknown): unknown {
  if (isRecord(body) && isRecord(body.error)) return body.error.details;
  return undefined;
}

function causeCode(error: unknown): string | null {
  if (isRecord(error) && isRecord(error.cause)) {
    const code = error.cause.code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return null;
}

function isAbort(error: unknown): boolean {
  if (!isRecord(error)) return false;
  return error.name === "AbortError" || error.name === "TimeoutError";
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  readonly timeoutMs: number;
  private readonly dryRun: boolean;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey === undefined || options.apiKey === "" ? null : options.apiKey;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.dryRun = options.dryRun ?? false;
  }

  /**
   * The only place a query string is built, and only for the request itself.
   * It is never returned to a caller, printed or included in an error.
   */
  private pathWithQuery(path: string, query: QueryValues | undefined): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value === undefined) continue;
      if (typeof value === "object") {
        for (const item of value) params.append(name, item);
      } else {
        params.set(name, String(value));
      }
    }
    if (this.apiKey !== null) params.set("apikey", this.apiKey);

    const search = params.toString();
    return search.length === 0 ? path : `${path}?${search}`;
  }

  async request<T>(
    method: HttpMethod,
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    // `--dry-run` must send nothing at all, including a read that would only
    // exist to build the write. Commands that need a preflight skip it when
    // their context says dry-run.
    if (this.dryRun) {
      const query = this.previewQuery(options.query);
      throw new DryRunError({
        method,
        path,
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(options.body === undefined ? {} : { body: options.body }),
      });
    }

    const url = `${this.baseUrl}${this.pathWithQuery(path, options.query)}`;
    const headers: Record<string, string> = { accept: "application/json" };
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (isAbort(error)) {
        throw new UnreachableError(`the API did not answer within ${this.timeoutMs} ms`);
      }
      const code = causeCode(error);
      throw new UnreachableError(
        code === null ? "cannot reach the API server" : `cannot reach the API server (${code})`,
      );
    }

    let text: string;
    try {
      text = await readCapped(response, MAX_RESPONSE_BYTES);
    } catch (error) {
      if (error instanceof OversizedReplyError) throw new CliError(error.message);
      throw new UnreachableError("the connection closed before the response was complete");
    }

    let payload: unknown = null;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new ApiError(response.status, "the server returned a non-JSON response");
      }
    }

    if (!response.ok) {
      throw new ApiError(
        response.status,
        messageFrom(payload, `HTTP ${response.status} ${response.statusText}`.trim()),
        detailsFrom(payload),
      );
    }

    return payload as T;
  }

  private previewQuery(query: QueryValues | undefined): Record<string, string | number | boolean | string[]> {
    const preview: Record<string, string | number | boolean | string[]> = {};
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value === undefined) continue;
      preview[name] = typeof value === "object" ? [...value] : value;
    }
    return preview;
  }

  private async responseError(response: Response): Promise<ApiError> {
    let text = "";
    try {
      text = await readCapped(response, MAX_RESPONSE_BYTES);
    } catch {
      // The status is the answer when the error body cannot be read.
    }
    let payload: unknown = null;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = null;
      }
    }
    return new ApiError(
      response.status,
      messageFrom(payload, `HTTP ${response.status} ${response.statusText}`.trim()),
      detailsFrom(payload),
    );
  }

  /**
   * POST JSON and return the response body as a stream. Used for state
   * archives, which may be far larger than the normal JSON reply cap.
   */
  async download(
    method: HttpMethod,
    path: string,
    options: RequestOptions & {
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<{
    body: ReadableStream<Uint8Array>;
    contentType: string;
    contentDisposition: string | null;
    headers: Headers;
  }> {
    if (this.dryRun) {
      const query = this.previewQuery(options.query);
      throw new DryRunError({
        method,
        path,
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(options.body === undefined ? {} : { body: options.body }),
      });
    }
    const url = `${this.baseUrl}${this.pathWithQuery(path, options.query)}`;
    const headers: Record<string, string> = {
      accept: "application/octet-stream",
      ...(options.headers ?? {}),
    };
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
      });
    } catch (error) {
      if (isAbort(error)) {
        throw new UnreachableError(
          `the API did not answer within ${options.timeoutMs ?? this.timeoutMs} ms`,
        );
      }
      const code = causeCode(error);
      throw new UnreachableError(
        code === null ? "cannot reach the API server" : `cannot reach the API server (${code})`,
      );
    }
    if (!response.ok) throw await this.responseError(response);
    if (response.body === null) {
      throw new UnreachableError("the server returned no response body");
    }
    return {
      body: response.body,
      contentType: response.headers.get("content-type") ?? "",
      contentDisposition: response.headers.get("content-disposition"),
      headers: response.headers,
    };
  }

  /**
   * Upload a binary request body and parse the JSON reply. The passphrase or
   * other headers travel in the request headers, never in the URL.
   */
  async upload<T>(
    method: HttpMethod,
    path: string,
    body: Uint8Array | ReadableStream<Uint8Array>,
    options: {
      query?: QueryValues;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    if (this.dryRun) {
      const query = this.previewQuery(options.query);
      throw new DryRunError({
        method,
        path,
        ...(Object.keys(query).length === 0 ? {} : { query }),
      });
    }
    const url = `${this.baseUrl}${this.pathWithQuery(path, options.query)}`;
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/octet-stream",
      ...(options.headers ?? {}),
    };
    const isStream = typeof (body as ReadableStream<Uint8Array>).getReader === "function";
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body as NonNullable<RequestInit["body"]>,
        ...(isStream ? ({ duplex: "half" }) : {}),
        signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
      });
    } catch (error) {
      if (isAbort(error)) {
        throw new UnreachableError(
          `the API did not answer within ${options.timeoutMs ?? this.timeoutMs} ms`,
        );
      }
      const code = causeCode(error);
      throw new UnreachableError(
        code === null ? "cannot reach the API server" : `cannot reach the API server (${code})`,
      );
    }

    let text: string;
    try {
      text = await readCapped(response, MAX_RESPONSE_BYTES);
    } catch (error) {
      if (error instanceof OversizedReplyError) throw new CliError(error.message);
      throw new UnreachableError("the connection closed before the response was complete");
    }
    let payload: unknown = null;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new ApiError(response.status, "the server returned a non-JSON response");
      }
    }
    if (!response.ok) {
      throw new ApiError(
        response.status,
        messageFrom(payload, `HTTP ${response.status} ${response.statusText}`.trim()),
        detailsFrom(payload),
      );
    }
    return payload as T;
  }

  get<T>(path: string, query?: QueryValues): Promise<T> {
    return this.request<T>("GET", path, query === undefined ? {} : { query });
  }

  /**
   * GET a Server-Sent Events response and yield its frames as they arrive.
   *
   * The response never ends by design, so `--timeout` bounds only the wait for
   * the response head. After that the server's heartbeat is what proves the
   * connection alive: an event feed with nothing to say is idle, not hung, and
   * a total timeout would cut a healthy stream at the timeout mark.
   */
  async *stream(path: string, query?: QueryValues): AsyncGenerator<SseFrame> {
    if (this.dryRun) {
      const preview = this.previewQuery(query);
      throw new DryRunError({
        method: "GET",
        path,
        ...(Object.keys(preview).length === 0 ? {} : { query: preview }),
      });
    }

    const url = `${this.baseUrl}${this.pathWithQuery(path, query)}`;
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: "text/event-stream" },
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(connectTimer);
      if (isAbort(error)) {
        throw new UnreachableError(`the API did not answer within ${this.timeoutMs} ms`);
      }
      const code = causeCode(error);
      throw new UnreachableError(
        code === null ? "cannot reach the API server" : `cannot reach the API server (${code})`,
      );
    }
    clearTimeout(connectTimer);

    if (!response.ok) {
      let text = "";
      try {
        text = await readCapped(response, MAX_RESPONSE_BYTES);
      } catch {
        // The status is the answer; a body that never arrives does not change it.
      }
      let payload: unknown = null;
      if (text.length > 0) {
        try {
          payload = JSON.parse(text) as unknown;
        } catch {
          payload = null;
        }
      }
      throw new ApiError(
        response.status,
        messageFrom(payload, `HTTP ${response.status} ${response.statusText}`.trim()),
      );
    }

    if (response.body === null) {
      throw new UnreachableError("the server returned no event stream");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    let ended = false;
    let reported = 0;

    try {
      for (;;) {
        const chunk = await reader.read().catch(() => {
          throw new UnreachableError("the event stream was interrupted");
        });
        if (chunk.done) {
          ended = true;
          break;
        }
        const value: unknown = chunk.value;
        if (!(value instanceof Uint8Array)) {
          throw new UnreachableError("the event stream yielded a non-byte chunk");
        }
        for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
          yield frame;
        }
        if (parser.droppedFrames !== reported) {
          reported = parser.droppedFrames;
          yield {
            event: SSE_DROPPED_EVENT,
            data: `a frame larger than ${String(SSE_MAX_FRAME_CHARS)} characters was dropped`,
          };
        }
      }
      for (const frame of parser.end()) yield frame;
    } finally {
      if (!ended) {
        controller.abort();
        try {
          await reader.cancel();
        } catch {
          // The caller is gone; there is nobody to report this to.
        }
      }
    }
  }
}
