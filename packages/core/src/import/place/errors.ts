/**
 * Error classification shared by the placement steps: which link errors mean
 * "this filesystem will not link" and which refusal a write failure becomes.
 */

import { errnoOf } from "../../errors.js";
import type { ImportRefusal } from "../types.js";

/** A link failure that means "this filesystem will not link", never "try something else first". */
const LINK_FALLBACK_ERRORS: ReadonlySet<string> = new Set([
  "EXDEV",
  "EPERM",
  "ENOTSUP",
  "EMLINK",
]);

export function isLinkFallback(error: unknown): boolean {
  const code = errnoOf(error);
  return code !== null && LINK_FALLBACK_ERRORS.has(code);
}

export function describe(error: unknown): string {
  const code = errnoOf(error);
  const message = error instanceof Error ? error.message : String(error);
  return code === null ? message : `${code}: ${message}`;
}

/** ENOSPC and EROFS get their own refusals; everything else is the destination refusing. */
export function refusalFor(error: unknown): ImportRefusal {
  const code = errnoOf(error);
  if (code === "ENOSPC") return "no-space";
  if (code === "EROFS") return "library-read-only";
  return "protected";
}
