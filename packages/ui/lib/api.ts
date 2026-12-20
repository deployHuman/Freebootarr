/**
 * The only place that knows where the API lives, and the only place that
 * presents the tab's token.
 *
 * Same origin in production (the server hosts this build), so the default base
 * is empty. `NEXT_PUBLIC_API_BASE` exists for a split dev setup.
 *
 * The token travels as `Authorization: Bearer`, never as `?apikey=`. The guard
 * accepts both because *arr clients only know the query form, but a URL ends up
 * in history, in proxy logs and in a pasted link, and a header does not.
 */

import { getToken, reportUnauthorized, tokenGeneration } from "./auth";
import type { ValidationError } from "./types";

const BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

/**
 * Merge caller headers over the defaults without spreading `HeadersInit` into an
 * object: an array-of-pairs or `Headers` instance would become numeric keys.
 */
function requestHeaders(accept: string, init: RequestInit | undefined, token: string | null): Headers {
  const headers = new Headers();
  headers.set("accept", accept);
  if (init?.body !== undefined) headers.set("content-type", "application/json");
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  return headers;
}

export class ApiError extends Error {
  readonly status: number;
  readonly details: unknown;
  readonly body: unknown;
  /**
   * True for the one status that means "paste a token", not "this failed".
   * Kept as a field rather than a subclass so every existing `instanceof
   * ApiError` check keeps working.
   */
  readonly unauthorized: boolean;

  constructor(status: number, message: string, details?: unknown, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.body = body;
    const upstreamAuth = typeof details === "object" && details !== null &&
      "kind" in details && details.kind === "auth";
    this.unauthorized = status === 401 && !upstreamAuth;
  }
}

/** A 400 from a settings-style write carries every refused path; keep them all. */
export function validationDetailsOf(failure: unknown): ValidationError[] {
  if (!(failure instanceof Error) || !("details" in failure)) return [];
  const raw = (failure as { details?: unknown }).details;
  if (!Array.isArray(raw)) return [];
  const details: ValidationError[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const path = (entry as { path?: unknown }).path;
    const message = (entry as { message?: unknown }).message;
    if (typeof path === "string" && typeof message === "string") details.push({ path, message });
  }
  return details;
}

/** Whether a failure is the server asking for a credential. */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.unauthorized;
}

function messageFrom(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null && "error" in body) {
    const error = (body as { error?: unknown }).error;
    if (typeof error === "object" && error !== null && "message" in error) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string" && message.length > 0) return message;
    }
  }
  return fallback;
}

export interface ApiOptions {
  /**
   * Whether a 401 means *this dashboard* lost its token and the token gate should
   * rise. False for a route that reports another service's refusal: a media
   * server rejecting a key a person just typed is an answer to render in place,
   * and signing them out over it diagnoses the wrong system.
   */
  readonly announceUnauthorized?: boolean;
  /** Validate a pasted token before making it the tab's credential. */
  readonly candidateToken?: string;
}

export async function api<T>(
  path: string,
  init?: RequestInit,
  options: ApiOptions = {},
): Promise<T> {
  const generation = tokenGeneration();
  const token = options.candidateToken ?? getToken();
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: requestHeaders("application/json", init, token),
  });

  const parsed = tryParseJson(await response.text());
  if (!parsed.ok && response.ok) throw new Error(NON_JSON_RESPONSE);
  const body: unknown = parsed.ok ? parsed.value : null;

  if (!response.ok) {
    const error = errorFrom(response, body);
    // Announced, not carried in the message: the gate that asks for a token can
    // be mounted far above this call, and the caller still gets the exception
    // it always got. The token stays stored — see lib/auth.ts.
    if (error.unauthorized && options.announceUnauthorized !== false && init?.signal?.aborted !== true) {
      reportUnauthorized(generation);
    }
    throw error;
  }

  return body as T;
}

const NON_JSON_RESPONSE = "the server returned a non-JSON response";
const INVALID_STREAM_FRAME = "the server sent an invalid stream frame";

type ParsedJson = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

/**
 * Parse a response body without letting a SyntaxError escape with a snippet of
 * the page (or a token) in its message. An empty body is a valid `null`.
 */
function tryParseJson(text: string): ParsedJson {
  if (text.length === 0) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function parseStreamFrame(line: string, reader: ReadableStreamDefaultReader<Uint8Array>): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    void reader.cancel().catch(() => undefined);
    throw new Error(INVALID_STREAM_FRAME);
  }
}

function errorFrom(response: Response, body: unknown): ApiError {
  return new ApiError(
    response.status,
    messageFrom(body, `${response.status} ${response.statusText}`),
    typeof body === "object" && body !== null && "error" in body
      ? (body as { error?: { details?: unknown } }).error?.details
      : undefined,
    body,
  );
}

/**
 * Read a newline-delimited JSON response, one parsed line at a time.
 *
 * The scan is the one action long enough to stream: the route writes a line per
 * completed host and the final report. `api()` reads the whole body first, so a
 * caller that wants the sweep as it runs uses this instead. A body that is one
 * JSON document (an older server, or a refusal) is handed to `onLine` as a
 * `report` line, so the caller has one shape to handle.
 */
export async function apiNdjson(
  path: string,
  init: RequestInit,
  onLine: (line: unknown) => void,
  options: ApiOptions = {},
): Promise<void> {
  const generation = tokenGeneration();
  const token = options.candidateToken ?? getToken();
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: requestHeaders("application/x-ndjson", init, token),
  });

  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.includes("application/x-ndjson")) {
    const parsed = tryParseJson(await response.text());
    if (response.ok) {
      if (!parsed.ok) throw new Error(NON_JSON_RESPONSE);
      onLine({ type: "report", report: parsed.value });
      return;
    }
    const error = errorFrom(response, parsed.ok ? parsed.value : null);
    if (error.unauthorized && options.announceUnauthorized !== false && init.signal?.aborted !== true) {
      reportUnauthorized(generation);
    }
    throw error;
  }

  if (response.body === null) throw new Error("the stream had no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) onLine(parseStreamFrame(line, reader));
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  const rest = buffer.trim();
  if (rest.length > 0) onLine(parseStreamFrame(rest, reader));
}

export function apiJson<T>(
  path: string,
  method: string,
  body: unknown,
  options?: ApiOptions,
): Promise<T> {
  return api<T>(path, { method, body: JSON.stringify(body) }, options);
}

function filenameFromDisposition(disposition: string | null): string | null {
  if (disposition === null) return null;
  const match = /filename="([^"]+)"/.exec(disposition);
  return match?.[1] ?? null;
}

/** POST and receive a binary response (a full state archive) as a Blob. */
export async function apiDownload(
  path: string,
  init: RequestInit,
): Promise<{ blob: Blob; filename: string | null }> {
  const generation = tokenGeneration();
  const token = getToken();
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: requestHeaders("application/octet-stream", init, token),
  });
  if (!response.ok) {
    const parsed = tryParseJson(await response.text());
    const error = errorFrom(response, parsed.ok ? parsed.value : null);
    if (error.unauthorized && init.signal?.aborted !== true) reportUnauthorized(generation);
    throw error;
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get("content-disposition")),
  };
}

/** POST a raw binary body and parse a JSON reply (the state import route). */
export async function apiUpload<T>(
  path: string,
  bytes: Uint8Array,
  headers: Record<string, string> = {},
): Promise<T> {
  const generation = tokenGeneration();
  const token = getToken();
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    body: bytes as unknown as BodyInit,
    headers: {
      accept: "application/json",
      "content-type": "application/octet-stream",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
  });
  const parsed = tryParseJson(await response.text());
  if (!response.ok) {
    const error = errorFrom(response, parsed.ok ? parsed.value : null);
    if (error.unauthorized) reportUnauthorized(generation);
    throw error;
  }
  if (!parsed.ok) throw new Error(NON_JSON_RESPONSE);
  return parsed.value as T;
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "unknown error";
  }
}
