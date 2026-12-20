/**
 * Failure mapping and request-field validation shared by the integration
 * routes. Body values are checked here once so every route rejects a malformed
 * field with the same status and message shape.
 */

import { IntegrationError } from "@freebootarr/core";
import { HttpError, optionalBoolean as httpOptionalBoolean, requireText } from "../http.js";

export { integrationFailure } from "../failure-http.js";

/** The integration forms use `null` to clear a field, so it is absent here. */
export function optionalBoolean(
  value: unknown,
  field: string,
  message?: string,
): boolean | undefined {
  return httpOptionalBoolean(value, field, message, { nullAsAbsent: true });
}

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
