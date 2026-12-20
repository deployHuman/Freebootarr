/**
 * Endpoint, timeout, payload and HTTP-error rules shared by every download
 * client adapter.
 *
 * Each adapter translates its own protocol and vocabulary, but the shape of a
 * configuration refusal and the mapping from the shared transport's errors to
 * `ClientError` must not differ per client. Keeping them here also stops one
 * adapter from accidentally echoing a credential through an error cause.
 */

import { CONFIG } from "../config/index.js";
import { HttpError } from "../http/index.js";
import { ClientError, type AddRequest } from "./types.js";

export interface ClientEndpoint {
  /** Trimmed base URL with trailing slashes removed. */
  readonly baseUrl: string;
  /** The parsed URL origin, used by clients that restrict session cookies. */
  readonly origin: string;
}

export function clientEndpoint(value: string | undefined): ClientEndpoint {
  const baseUrl = value?.trim() ?? "";
  if (baseUrl.length === 0) throw new TypeError("baseUrl must be a non-empty string");
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch (error) {
    throw new TypeError(`baseUrl must be an absolute URL, got ${JSON.stringify(baseUrl)}`, {
      cause: error,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError("baseUrl must use http or https");
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), origin: parsed.origin };
}

export function clientTimeoutMs(
  value: number | undefined,
  fallback?: number,
): number | undefined {
  if (value !== undefined && !(value > 0)) {
    throw new TypeError("timeoutMs must be a positive number");
  }
  return value ?? fallback;
}

export function assertPayloadBytes(
  bytes: Uint8Array | undefined,
  kind: "torrent" | "NZB",
): void {
  const article = kind === "NZB" ? "an" : "a";
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new ClientError("rejected", `${article} ${kind} payload is required`);
  }
  const cap = CONFIG.http.maxPayloadBytes.default;
  if (bytes.byteLength > cap) {
    const label = kind === "NZB" ? "the NZB" : "the torrent";
    throw new ClientError("rejected", `${label} is larger than the ${cap}-byte transport cap`);
  }
}

export function assertTorrentPayload(payload: AddRequest["payload"]): void {
  if (payload !== undefined) assertPayloadBytes(payload.bytes, "torrent");
}

export interface TransportErrorNames {
  readonly auth: string;
  readonly rateLimited: string;
  readonly unreachable: string;
  /** SABnzbd carries the API key in the URL, so its errors must drop the cause. */
  readonly includeCause?: boolean;
}

export function translateHttpError(
  error: unknown,
  what: string,
  mutating: boolean,
  names: TransportErrorNames,
): ClientError {
  const includeCause = names.includeCause !== false;
  if (!HttpError.is(error)) {
    return new ClientError("unavailable", `${what}: the request failed`, {
      ...(includeCause ? { cause: error } : {}),
      mayHaveLanded: mutating,
    });
  }
  if (error.kind === "auth") {
    return new ClientError("auth", `${what}: ${names.auth}`);
  }
  if (error.kind === "rate-limited") {
    return new ClientError(
      "rate-limited",
      `${what}: ${names.rateLimited} is limiting requests`,
      error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs },
    );
  }
  return new ClientError("unavailable", `${what}: ${names.unreachable} could not be reached`, {
    ...(includeCause ? { cause: error } : {}),
    mayHaveLanded: mutating,
  });
}
