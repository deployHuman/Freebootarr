/**
 * The one translation from a provider's failure vocabulary to HTTP.
 *
 * A provider refusal is an answer about the outside world, not a bug in this
 * process. Mapping it in one place keeps every route from turning "MusicBrainz
 * could not be reached" into a bare 500: `missing` is a fact (404),
 * `unsupported` is a caller mistake (400), an upstream credential refusal is a
 * bad gateway (502), and a rate limit or an outage is something to retry later
 * (503). The details carry the provider's `kind` and, when it named one, its
 * `retryAfterMs`; the message is the provider's own and never carries a key.
 */

import { ProviderError } from "@freebootarr/core";
import { HttpError } from "./http.js";

export function providerHttpError(error: ProviderError): HttpError {
  const details = {
    kind: error.kind,
    ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
  };
  switch (error.kind) {
    case "missing":
      return new HttpError(404, error.message, details);
    case "unsupported":
      return new HttpError(400, error.message, details);
    case "auth":
      return new HttpError(502, error.message, details);
    default:
      return new HttpError(503, error.message, details);
  }
}

/** Run one provider call, translating its refusal; a bug still escapes as a bug. */
export async function callProvider<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (ProviderError.is(error)) throw providerHttpError(error);
    throw error;
  }
}
