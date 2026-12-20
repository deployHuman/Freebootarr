/**
 * Integration kind vocabulary and per-kind metadata.
 *
 * Kept separate from the config store so the store and its view/mapping
 * helpers can both read the closed set without a runtime cycle.
 */

import {
  availableMediaServerIds,
  listMediaServerImplementations,
  mediaServerImplementation,
} from "./implementations.js";
import type { IntegrationSecretLabel, MediaServerImplementationId } from "./types.js";

export type IntegrationKind = MediaServerImplementationId | "qbittorrent";

/**
 * Every kind this build can read from the file, including an implementation
 * that is known but unavailable. A write still refuses the unavailable ones;
 * parsing them is what lets an older row be listed with its reason instead of
 * making the whole config unreadable.
 */
export const INTEGRATION_KINDS: readonly IntegrationKind[] = Object.freeze([
  ...listMediaServerImplementations().map((implementation) => implementation.id),
  "qbittorrent",
]);

export function isIntegrationKind(value: unknown): value is IntegrationKind {
  return typeof value === "string" && (INTEGRATION_KINDS as readonly string[]).includes(value);
}

/** What the single secret slot holds for this kind. */
export function secretLabelFor(kind: IntegrationKind): IntegrationSecretLabel {
  if (kind === "qbittorrent") return "password";
  return mediaServerImplementation(kind)?.secretLabel ?? "api-key";
}

/** Every kind a write may store: available adapters and the legacy qBittorrent row. */
export function storableIntegrationKinds(): readonly IntegrationKind[] {
  return [...availableMediaServerIds(), "qbittorrent"];
}
