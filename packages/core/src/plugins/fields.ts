/**
 * The two untrusted-object readers the manifest and the wire share.
 *
 * Each caller supplies its own `fail` so a manifest refusal still throws
 * `PluginManifestError` and a wire refusal still throws `PluginWireError`.
 */

import { isRecord } from "../json.js";

export type FieldFail = (path: string, message: string) => never;

export function recordField(
  value: unknown,
  path: string,
  fail: FieldFail,
): Record<string, unknown> {
  if (!isRecord(value)) return fail(path, "must be an object");
  return value;
}

export function rejectUnknownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  fail: FieldFail,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${path}.${key}`, "unknown field");
  }
}
