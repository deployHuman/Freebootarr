/**
 * Binding a manifest to an implementation.
 *
 * A manifest is the only thing the core trusts before a plugin runs, so it must
 * also be the authority on *identity*. If an implementation were allowed to
 * report its own id, two plugins could claim one name and a decision could not
 * say which rule produced it. Binding forces the implementation to answer to
 * the manifest's id, and refuses a registration the manifest did not declare.
 *
 * This is the seam the out-of-process host will call after it has validated a
 * manifest and started the plugin. Doing it here means the checks are testable
 * now, without a host.
 */

import type { MediaType } from "../domain.js";
import type { Rater, Scorer, Validator } from "../engine/types.js";
import {
  PluginManifestError,
  assertCompatible,
  isPolicyKind,
  type PluginKind,
  type PluginManifest,
} from "./manifest.js";

/** A plugin implementation that can name itself. */
export interface Identified {
  readonly id: string;
}

/** The kinds whose implementation is a swapped-in adapter rather than a rule. */
export const ADAPTER_KINDS = ["client", "indexer", "source", "metadata"] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

export function isAdapterKind(kind: PluginKind): kind is AdapterKind {
  return (ADAPTER_KINDS as readonly string[]).includes(kind);
}

function refuse(path: string, message: string): never {
  throw new PluginManifestError(path, message);
}

function requireDeclared(manifest: PluginManifest, kind: PluginKind): void {
  if (!manifest.kinds.includes(kind)) {
    refuse(
      "kinds",
      `the manifest does not declare "${kind}" (declares ${manifest.kinds.join(", ") || "none"})`,
    );
  }
}

function requireMediaType(manifest: PluginManifest, mediaType: MediaType): void {
  if (!manifest.mediaTypes.includes(mediaType)) {
    refuse(
      "mediaTypes",
      `the manifest does not cover ${mediaType} (covers ${manifest.mediaTypes.join(", ") || "none"})`,
    );
  }
}

/**
 * Binds an adapter and returns it, so a caller can write
 * `const client = bindAdapter(manifest, "client", new MyClient(...))`.
 */
export function bindAdapter<T extends Identified>(
  manifest: PluginManifest,
  kind: AdapterKind,
  implementation: T,
  coreApi?: number,
): T {
  assertCompatible(manifest, coreApi);
  requireDeclared(manifest, kind);

  if (typeof implementation?.id !== "string" || implementation.id.trim().length === 0) {
    refuse("id", "the implementation must report a non-empty id");
  }
  // Identity comes from the manifest: a decision can then name the plugin.
  if (implementation.id !== manifest.id) {
    refuse(
      "id",
      `the implementation reports "${implementation.id}" but the manifest declares "${manifest.id}"; ` +
        `identity must match so a decision can name the plugin that produced it`,
    );
  }

  if (kind === "client") {
    const protocol = (implementation as { protocol?: unknown }).protocol;
    if (protocol !== manifest.protocol) {
      refuse(
        "protocol",
        `the client implements "${String(protocol)}" but the manifest declares "${String(manifest.protocol)}"`,
      );
    }
  }

  return implementation;
}

export function bindRater<T>(manifest: PluginManifest, mediaType: MediaType, rater: Rater<T>): Rater<T> {
  assertCompatible(manifest);
  requireDeclared(manifest, "rater");
  requireMediaType(manifest, mediaType);
  if (!isPolicyKind("rater")) refuse("kinds", "internal: rater is not a policy kind");
  return rater;
}

export function bindValidator<T>(
  manifest: PluginManifest,
  mediaType: MediaType,
  validator: Validator<T>,
): Validator<T> {
  assertCompatible(manifest);
  requireDeclared(manifest, "validator");
  requireMediaType(manifest, mediaType);
  return validator;
}

/**
 * A scorer must own only components the manifest declared. The registry would
 * catch a collision with another plugin later, at registration; catching it at
 * bind time names the manifest as the thing that was wrong.
 */
export function bindScorer<T>(manifest: PluginManifest, mediaType: MediaType, scorer: Scorer<T>): Scorer<T> {
  assertCompatible(manifest);
  requireDeclared(manifest, "scorer");
  requireMediaType(manifest, mediaType);

  if (!manifest.components.includes(scorer.component)) {
    refuse(
      "components",
      `the scorer produces "${scorer.component}", which the manifest does not declare ` +
        `(declares ${manifest.components.join(", ") || "none"})`,
    );
  }

  return scorer;
}
