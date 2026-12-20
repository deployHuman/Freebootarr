/**
 * The transport's vocabulary into the indexer's.
 *
 * `createHttpClient` throws `HttpError`; every caller above an `Indexer` expects
 * `IndexerError`, because that is what the dispatcher branches on (a refusal it may
 * retry, a rate limit it must back off from, a payload it must forget). A definition
 * cannot widen this map: it is the same vocabulary Torznab reports.
 */

import type { HttpError } from "../../../http/index.js";
import { IndexerError } from "../../types.js";

export function indexerErrorFromHttp(error: HttpError, what: string): IndexerError {
  const kind =
    error.kind === "auth"
      ? "auth"
      : error.kind === "rate-limited"
        ? "rate-limited"
        : error.kind === "invalid-response" || error.kind === "too-large"
          ? "invalid-response"
          : error.kind === "unsupported"
            ? "unsupported"
            : "unavailable";
  return new IndexerError(kind, `${what}: ${error.message}`, {
    cause: error,
    ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
  });
}
