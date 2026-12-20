/**
 * The site definitions this build ships, described the way a form needs them.
 *
 * `indexers/definitions/shipped.ts` reads and validates the documents; this
 * module turns each into a `ProviderImplementation` so it appears in the same
 * list as every adapter. Keeping the descriptor here is what lets the definition
 * store depend on the loader without depending on the registry's vocabulary.
 */

import { shippedDefinitions } from "../indexers/definitions/shipped.js";
import { definitionSecrets } from "./definition-credentials.js";
import type { ProviderFieldSpec, ProviderImplementation } from "./types.js";

/** A shipped definition needs no setting: the document id is a default. */
const SETTINGS: readonly ProviderFieldSpec[] = Object.freeze([]);

function hostOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return null;
  }
}

/** One descriptor per shipped definition. */
export function shippedImplementations(): readonly ProviderImplementation[] {
  return Object.freeze(
    shippedDefinitions().map((definition) =>
      Object.freeze({
        id: definition.id,
        kind: "site" as const,
        label: definition.name,
        available: true,
        unavailableReason: null,
        adapter: "definition" as const,
        settings: SETTINGS,
        secrets: Object.freeze(definitionSecrets(definition)),
        // A row names the document; the form must not ask for it.
        defaults: Object.freeze({ definitionId: definition.id }),
        protocol: definition.protocol,
        privacy: definition.privacy,
        catalogueId: null,
        suggestedDomains: Object.freeze(
          [hostOf(definition.baseUrl)].filter((host): host is string => host !== null),
        ),
        requiresDefinition: false,
      }),
    ),
  );
}

/** One shipped descriptor by id, or null. */
export function shippedImplementation(id: string): ProviderImplementation | null {
  return shippedImplementations().find((entry) => entry.id === id) ?? null;
}
