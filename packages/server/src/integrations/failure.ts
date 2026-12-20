/**
 * Failure mapping and request-field validation shared by the integration
 * routes. Body values are checked here once so every route rejects a malformed
 * field with the same status and message shape.
 */

import { IntegrationError } from "@freebootarr/core";
import { HttpError, requireText } from "../http.js";

export function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requireText(value, field);
}

/**
 * Non-secret metadata accepts an empty string so a form can clear a category.
 * `undefined` leaves the field alone.
 */
export function optionalMetadata(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  return value.trim();
}

export function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new HttpError(400, `${field} must be a boolean`);
  return value;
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

export function errorResult(error: unknown): { kind: string; message: string; retryAfterMs?: number } {
  if (IntegrationError.is(error)) {
    return {
      kind: error.kind,
      message: error.message,
      ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
    };
  }
  return {
    kind: "unavailable",
    message: error instanceof Error ? error.message : String(error),
  };
}
