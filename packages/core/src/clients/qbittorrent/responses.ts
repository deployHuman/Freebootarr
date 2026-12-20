/**
 * The refusal and response helpers shared by qBittorrent's session and its
 * operation modules.
 *
 * A 403 on an authenticated call means "this cookie is no longer accepted", a
 * 404 on a file list means the torrent vanished between two calls, and a
 * 409/415 on an add means the link was refused. Naming those statuses in one
 * place keeps every operation module answering them in the port's own
 * vocabulary: still a `ClientError`, so no caller outside this adapter sees a
 * new error type.
 */

import { messageOf } from "../../errors.js";
import type { HttpResponse } from "../../http/index.js";
import {
  ClientError,
  type ClientErrorKind,
  type ClientErrorOptions,
} from "../types.js";

/**
 * A refusal whose status the caller may still act on: a stale cookie is a 403,
 * an absent file list is a 404 and a refused link is a 409 or 415. It is still
 * a `ClientError`, so no caller outside this module sees a new error type.
 */
export class RefusedAnswer extends ClientError {
  readonly status: number;

  constructor(
    status: number,
    kind: ClientErrorKind,
    message: string,
    options: ClientErrorOptions = {},
  ) {
    super(kind, message, options);
    this.status = status;
  }
}

export function retryAfterMs(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

export function responseBody(response: HttpResponse, what: string): string {
  try {
    return response.text();
  } catch (error) {
    throw new ClientError(
      "unavailable",
      `reading ${what} failed: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

export function refusal(status: number, retryAfter: number | null, what: string): RefusedAnswer {
  if (status === 429) {
    return new RefusedAnswer(
      status,
      "rate-limited",
      `${what}: the client is rate limiting requests (HTTP 429)`,
      retryAfter === null ? {} : { retryAfterMs: retryAfter },
    );
  }
  if (status === 401 || status === 403) {
    return new RefusedAnswer(
      status,
      "auth",
      `${what}: the client refused the session (HTTP ${status})`,
    );
  }
  return new RefusedAnswer(status, "unavailable", `${what}: the client answered HTTP ${status}`);
}

/** Configuration callers distinguish a wrong WebUI address from an outage. */
export function configurationFailure(error: unknown, what: string): unknown {
  if (!(error instanceof RefusedAnswer)) return error;
  const { status } = error;
  if (status >= 300 && status < 400) {
    return new ClientError("rejected", `${what} was redirected; check the WebUI base URL`);
  }
  if (status === 404) {
    return new ClientError("rejected", `${what}: the client answered HTTP 404; check the base URL`);
  }
  if (status < 500 && status !== 408 && error.kind === "unavailable") {
    return new ClientError("rejected", error.message);
  }
  return error;
}
