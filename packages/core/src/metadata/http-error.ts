/**
 * Shared translation from the transport error vocabulary into `ProviderError`.
 *
 * Provider and subtitle adapters answer the same transport facts the same
 * way: auth stays auth, a 404/410 is a missing fact when the adapter names one,
 * a rate-limited refusal pauses the provider's queue and stays rate-limited,
 * and a transport refusal is unavailable. Only wording, result extras and
 * adapter side effects (queue deferral, token reset, diagnostics) differ, so
 * classification lives here instead of drifting across adapters.
 */

import { HttpError } from "../http/index.js";
import {
  ProviderError,
  type ProviderErrorKind,
  type ProviderErrorOptions,
} from "./types.js";

export type ProviderHttpErrorKind = Exclude<ProviderErrorKind, "unsupported">;

export type ProviderHttpErrorMessage = string | ((error: HttpError) => string);

export interface ProviderHttpErrorMessages {
  readonly auth: ProviderHttpErrorMessage;
  readonly "rate-limited": ProviderHttpErrorMessage;
  /** Supplying a missing wording is what makes HTTP 404/410 a `missing` fact. */
  readonly missing?: ProviderHttpErrorMessage;
  readonly "invalid-response": ProviderHttpErrorMessage;
  readonly unavailable: ProviderHttpErrorMessage;
}

export interface ProviderHttpErrorOptions {
  readonly messages: ProviderHttpErrorMessages;
  /** Kind for a transport error none of the rules above names. */
  readonly fallback: "invalid-response" | "unavailable";
  /** Pauses the provider's serial queue when a rate-limited refusal names a wait. */
  readonly defer?: (retryAfterMs: number) => void;
  /** Statuses that are auth even when the transport named another kind. */
  readonly authStatuses?: readonly number[];
  /** Statuses that are rate-limited even when the transport named another kind. */
  readonly rateLimitedStatuses?: readonly number[];
  /** Adapter-specific refusal fields in addition to `status`. */
  readonly options?: (
    kind: ProviderHttpErrorKind,
    error: HttpError,
  ) => Omit<ProviderErrorOptions, "status">;
  /** Adapter-specific side effects before the refusal is returned. */
  readonly onClassified?: (kind: ProviderHttpErrorKind, error: HttpError) => void;
}

function classify(error: HttpError, options: ProviderHttpErrorOptions): ProviderHttpErrorKind {
  const status = error.status;
  if (
    error.kind === "auth" ||
    (status !== null && options.authStatuses?.includes(status) === true)
  ) {
    return "auth";
  }
  if (
    error.kind === "rate-limited" ||
    (status !== null && options.rateLimitedStatuses?.includes(status) === true)
  ) {
    return "rate-limited";
  }
  if ((status === 404 || status === 410) && options.messages.missing !== undefined) {
    return "missing";
  }
  if (error.kind === "unreachable") return "unavailable";
  if (error.kind === "unsupported" || error.kind === "blocked-host") return "unavailable";
  if (error.kind === "invalid-response") return "invalid-response";
  return options.fallback;
}

function messageFor(
  kind: ProviderHttpErrorKind,
  messages: ProviderHttpErrorMessages,
  error: HttpError,
): string {
  const message = messages[kind];
  if (message === undefined) {
    throw new TypeError(`provider HTTP error ${kind} has no message`);
  }
  return typeof message === "function" ? message(error) : message;
}

export function translateProviderHttpError(
  error: unknown,
  options: ProviderHttpErrorOptions,
): ProviderError {
  if (!HttpError.is(error)) throw error;
  const kind = classify(error, options);
  if (kind === "rate-limited" && error.retryAfterMs !== null) {
    options.defer?.(error.retryAfterMs);
  }
  options.onClassified?.(kind, error);
  return new ProviderError(kind, messageFor(kind, options.messages, error), {
    ...options.options?.(kind, error),
    status: error.status,
  });
}
