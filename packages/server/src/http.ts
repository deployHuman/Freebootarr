/**
 * Request helpers shared by every route module.
 *
 * Small on purpose: no framework, no middleware chain. A route either returns
 * a value or throws an `HttpError`, and the app turns that into a response.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import {
  CONFIG,
  isMediaType,
  isRecord,
  MEDIA_TYPE_EXPECTATION,
  type MediaType,
} from "@freebootarr/core";
import { acceptedEncoding, compressBuffer, VARY_ENCODING } from "./compress.js";

export class HttpError extends Error {
  readonly status: number;
  readonly details: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.details = details;
  }
}

// Re-exported so the route modules keep one import path; the guard itself lives
// in `@freebootarr/core`.
export { isRecord };

/** The bare JSON media type, without parameters. */
export const JSON_MIME = "application/json";
/** The bare binary media type. */
export const OCTET_STREAM_MIME = "application/octet-stream";
/** The content type every ordinary JSON answer carries. */
export const JSON_CONTENT_TYPE = `${JSON_MIME}; charset=utf-8`;
/** Request/response header names shared by the transport modules. */
export const HEADER_CONTENT_TYPE = "content-type";
export const HEADER_CONTENT_LENGTH = "content-length";
export const HEADER_CACHE_CONTROL = "cache-control";
export const HEADER_ACCEPT_ENCODING = "accept-encoding";
/** The content type a progress stream carries. */
export const NDJSON_CONTENT_TYPE = "application/x-ndjson; charset=utf-8";
/** The cache directive for an answer that must never be stored. */
export const CACHE_CONTROL_NO_STORE = "no-store";
/** The cache directive for a content-hashed, immutable asset. */
export const CACHE_CONTROL_IMMUTABLE = "public, max-age=31536000, immutable";
/** The refusal when a request body is not a JSON object. */
export const BODY_OBJECT_MESSAGE = "body must be an object";

/** The parsed request body as an object, or a 400 naming the body. */
export function objectBody(
  body: unknown,
  message: string = BODY_OBJECT_MESSAGE,
  details?: unknown,
): Record<string, unknown> {
  if (!isRecord(body)) throw new HttpError(400, message, details);
  return body;
}

/** One media type from a route field, or a 400 naming the field and its choices. */
export function requireMediaType(value: unknown, field = "mediaType"): MediaType {
  if (!isMediaType(value)) {
    throw new HttpError(400, `${field} must be ${MEDIA_TYPE_EXPECTATION}`);
  }
  return value;
}

/** The `mediaType` query parameter, when the request carries one. */
export function mediaTypeParam(url: URL, field = "mediaType"): MediaType | undefined {
  const raw = queryValue(url, field);
  return raw === undefined ? undefined : requireMediaType(raw, field);
}

/** A trimmed query parameter, with an empty string treated as absent. */
export function optionalQueryText(url: URL, name: string): string | undefined {
  const raw = queryValue(url, name);
  if (raw === undefined) return undefined;
  const value = raw.trim();
  return value.length === 0 ? undefined : value;
}

/**
 * One JSON body, compressed when the exchange is worth it.
 *
 * The encoding comes from the request's own header; a fake response in a unit
 * test has no `req`, which is identity, and that is the right answer there too.
 * The compressed length is known because the body is already in memory.
 */
export function send(response: ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  const encoding =
    payload.byteLength >= CONFIG.http.compressMinBytes.default
      ? acceptedEncoding(response.req?.headers[HEADER_ACCEPT_ENCODING])
      : null;
  if (encoding === null) {
    response.writeHead(status, {
      [HEADER_CONTENT_TYPE]: JSON_CONTENT_TYPE,
      [HEADER_CONTENT_LENGTH]: payload.byteLength,
      [HEADER_CACHE_CONTROL]: CACHE_CONTROL_NO_STORE,
    });
    response.end(payload);
    return;
  }
  const compressed = compressBuffer(payload, encoding);
  response.writeHead(status, {
    [HEADER_CONTENT_TYPE]: JSON_CONTENT_TYPE,
    [HEADER_CONTENT_LENGTH]: compressed.byteLength,
    "content-encoding": encoding,
    vary: VARY_ENCODING,
    [HEADER_CACHE_CONTROL]: CACHE_CONTROL_NO_STORE,
  });
  // `end` on a HEAD response drops the body; the headers still describe what a
  // GET would have sent, which is what a cache expects to compare.
  response.end(compressed);
}

export function requireMethod(
  request: IncomingMessage,
  response: ServerResponse,
  allowed: string[],
): boolean {
  if (allowed.includes(request.method ?? "")) return true;
  response.setHeader("allow", allowed.join(", "));
  send(response, 405, { error: { message: `method ${request.method} is not allowed here` } });
  return false;
}

export async function readJson(
  request: IncomingMessage,
  maxBytes: number = CONFIG.http.maxRequestBytes.default,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request as AsyncIterable<Buffer | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw new HttpError(
        413,
        `request body is larger than ${maxBytes} bytes — the bound every route shares ` +
          "(default: config http.maxRequestBytes)",
      );
    }
    chunks.push(buffer);
  }

  if (size === 0) return undefined;

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "request body is not valid JSON");
  }
}

/**
 * The preview/apply flag shared by the routes that accept `dryRun` in a body.
 * `default` is what an omitted flag means: true (preview) for most routes,
 * false for the two writes that historically applied unless told otherwise.
 */
export function dryRunOf(
  body: Record<string, unknown>,
  options: { default?: boolean; details?: unknown } = {},
): boolean {
  if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
    throw new HttpError(400, "dryRun must be a boolean", options.details);
  }
  return body.dryRun === undefined ? (options.default ?? true) : body.dryRun;
}

/**
 * One optional boolean field from a request body. `undefined` means the field
 * is absent by default; only the integration routes pass `nullAsAbsent` because
 * their form model uses `null` to clear a field. Anything else is a 400 naming
 * the field.
 */
export function optionalBoolean(
  value: unknown,
  field: string,
  message?: string,
  options: { readonly nullAsAbsent?: boolean } = {},
): boolean | undefined {
  if (value === undefined || (value === null && options.nullAsAbsent === true)) return undefined;
  if (typeof value === "boolean") return value;
  throw new HttpError(400, message ?? `${field} must be a boolean`);
}

/** A request body that may be absent, as an object; a non-object becomes `{}`. */
export function bodyRecordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * The apply gate shared by routes with a preview/apply pair: `confirm` is a
 * boolean when present, and an apply needs `confirm: true`.
 */
export function requireApplyConfirmation(
  body: Record<string, unknown>,
  dryRun: boolean,
  options: { message: string; code?: string },
): void {
  if (body.confirm !== undefined && typeof body.confirm !== "boolean") {
    throw new HttpError(400, "confirm must be true or false");
  }
  if (!dryRun && body.confirm !== true) {
    throw new HttpError(
      400,
      options.message,
      options.code === undefined ? undefined : { code: options.code },
    );
  }
}

/**
 * The page a list route serves, from the shared list bounds.
 *
 * Every collection route used to spell this clamp itself; three copies is how
 * one route ends up accepting a size another refuses. `limit` is clamped to
 * `maxLimit` rather than refused, because asking for a larger page than the
 * server serves is a client mistake the page envelope makes visible.
 */
export function listLimit(url: URL): number {
  const requested = integerParam(url, "limit") ?? CONFIG.list.defaultLimit.default;
  return Math.min(Math.max(requested, 1), CONFIG.list.maxLimit.default);
}

/** `listLimit` plus the offset every paged collection route accepts. */
export function listPageBounds(url: URL): { limit: number; offset: number } {
  const offset = integerParam(url, "offset") ?? 0;
  if (offset < 0) throw new HttpError(400, "offset must not be negative");
  return { limit: listLimit(url), offset };
}

/**
 * The one bound on a selection a request may ask this process to plan.
 *
 * The guard's number lives in `config/import`; three routes used to re-derive
 * it, with three wordings. The selection becomes a plan step per entry, so it
 * is checked before the first step is built, not after the plan exists.
 */
export function requireBulkSelection(count: number, what: "files" | "items"): void {
  const limit = CONFIG.import.bulkTargetLimit.default;
  if (count <= limit) return;
  throw new HttpError(
    400,
    `${what} holds ${String(count)} entries; at most ${String(limit)} may be planned ` +
      "in one request (config import.bulk_target_limit)",
  );
}

/** The page envelope every paged list returns, computed once. */
export function pageInfo(
  bounds: { readonly limit: number; readonly offset: number },
  total: number,
  returned: number,
): { limit: number; offset: number; total: number; returned: number } {
  return { limit: bounds.limit, offset: bounds.offset, total, returned };
}

export function queryValue(url: URL, name: string): string | undefined {
  const value = url.searchParams.get(name);
  return value === null ? undefined : value;
}

export function integerParam(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  if (!/^-?\d+$/.test(raw)) throw new HttpError(400, `${name} must be an integer`);
  return Number(raw);
}

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, `${field} must be a non-empty string`);
  }
  return value.trim();
}

export function booleanParam(url: URL, name: string): boolean | undefined {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  throw new HttpError(400, `${name} must be true or false`);
}
