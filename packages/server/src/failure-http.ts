/**
 * The one home for the server's failure→HTTP vocabulary.
 *
 * Every outbound port has its own refusal shape — the provider registry's
 * `code`, the download client's `ClientError`, the media server's
 * `IntegrationError` and a metadata provider's `ProviderError` — and each maps
 * to a status so routes answer with the same meaning: 401/422 a credential
 * problem, 404 a missing row or fact, 409 a row this build cannot build, 429 a
 * throttle carrying its retry evidence, 502/503 an upstream fault and 400 a
 * caller mistake. Keeping the tables here means a route cannot drift from the
 * vocabulary another route already answers with.
 */

import {
  IntegrationError,
  messageOf,
  type ClientError,
  type ProviderError,
  type ProviderTestCode,
} from "@freebootarr/core";
import { HttpError, isRecord } from "./http.js";

/** Normalise a thrown value to an Error without trusting a hostile `toString`. */
export function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(messageOf(error));
}

/**
 * A coded domain refusal → an HTTP answer. `details` carries only the code so
 * every route tells a caller the same reason with the same status.
 */
export function codedFailureHttp(
  error: { readonly code: string; readonly message: string },
  statuses: Readonly<Record<string, number>>,
  fallbackStatus = 400,
): HttpError {
  return new HttpError(statuses[error.code] ?? fallbackStatus, error.message, { code: error.code });
}

/**
 * The one mapping from a registry refusal to an HTTP answer.
 *
 * `validation` keeps the per-field details, because the whole point of the
 * refusal is that a form can highlight the input. The other codes are the
 * category; the message is the registry's, which never contains a value.
 */
export function providerFailure(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof TypeError || error instanceof RangeError) {
    return new HttpError(400, error.message);
  }

  const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
  const details = isRecord(error) && isRecord(error.details) ? error.details : undefined;
  const message = messageOf(error);

  switch (code) {
    case "validation":
      return new HttpError(400, message, details);
    case "duplicate":
    case "archived":
    case "unavailable-implementation":
      return new HttpError(409, message, details);
    case "not-found":
      return new HttpError(404, message, details);
    case "invalid-config":
      return new HttpError(400, message, details);
    case "secret-unreadable":
      // 422: the request is well formed and the row exists, but it cannot be
      // used until the operator re-enters the secret.
      return new HttpError(422, message, details);
    default:
      return new HttpError(500, "internal error");
  }
}

/**
 * A download client's refusal → an HTTP answer. The details name the port's
 * kind so a caller can tell a missing capability from a bad credential.
 */
export function clientErrorHttp(error: ClientError): HttpError {
  switch (error.kind) {
    case "auth":
      return new HttpError(401, error.message, { kind: error.kind });
    case "rate-limited":
      return new HttpError(429, error.message, {
        kind: error.kind,
        ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
      });
    case "unavailable":
      return new HttpError(503, error.message, { kind: error.kind });
    default:
      return new HttpError(400, error.message, { kind: error.kind });
  }
}

/**
 * The one mapping from a provider connection-test code to an HTTP answer.
 *
 * `connection.ts` owns the one ClientError → code translation (`clientCode`);
 * it is private and that file belongs to another group, so routes ask the
 * registry's public `test()` to classify instead of copying the switch. What
 * is left here is only the code → status half, and the codes that also appear
 * in `providerFailure` keep the same status it gives them: 401 refused
 * credential, 422 unreadable secret, 409 a row this build cannot build, 429 a
 * throttle (with its retry evidence in the details), 503 an unreachable host,
 * 502 an answer this route cannot use.
 */
export function providerTestHttpError(
  code: ProviderTestCode,
  message: string,
  retryAfterMs: number | null,
): HttpError {
  const details = {
    code,
    ...(retryAfterMs === null ? {} : { retryAfterMs }),
  };
  switch (code) {
    case "not-found":
      return new HttpError(404, message, details);
    case "auth":
      return new HttpError(401, message, details);
    case "secret-unreadable":
      return new HttpError(422, message, details);
    case "unavailable-implementation":
      return new HttpError(409, message, details);
    case "rate-limited":
      return new HttpError(429, message, details);
    case "unreachable":
      return new HttpError(503, message, details);
    case "invalid-response":
      return new HttpError(502, message, details);
    case "invalid-config":
    case "unsupported":
    case "rejected":
      return new HttpError(400, message, details);
    case "internal":
      return new HttpError(500, message, details);
  }
}

/** The one mapping from an integration failure to an HTTP answer. */
export function integrationFailure(error: unknown): never {
  if (!IntegrationError.is(error)) throw error;
  const details = {
    kind: error.kind,
    ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
  };
  switch (error.kind) {
    case "auth":
      throw new HttpError(401, error.message, details);
    case "not-found":
      throw new HttpError(404, error.message, details);
    case "rate-limited":
      throw new HttpError(429, error.message, details);
    case "unavailable":
      throw new HttpError(503, error.message, details);
    case "invalid":
      throw new HttpError(400, error.message, details);
  }
}

/**
 * A metadata provider's refusal → an HTTP answer.
 *
 * A provider refusal is an answer about the outside world, not a bug in this
 * process. Mapping it in one place keeps every route from turning "MusicBrainz
 * could not be reached" into a bare 500: `missing` is a fact (404),
 * `unsupported` is a caller mistake (400), an upstream credential refusal is a
 * bad gateway (502), and a rate limit or an outage is something to retry later
 * (503). The details carry the provider's `kind` and, when it named one, its
 * `retryAfterMs`; the message is the provider's own and never carries a key.
 */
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
