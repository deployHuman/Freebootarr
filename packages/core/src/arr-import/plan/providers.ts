/**
 * Provider matching and field mapping: how a source row is recognised as an
 * existing target, which settings the adapter declares that the source can
 * fill, and which secrets the person still has to supply.
 */

import type {
  ProviderFieldSpec,
  ProviderKind,
  ProviderSecretSpec,
} from "../../registry/types.js";
import {
  ARR_CATEGORY_FALLBACKS,
  ARR_CLIENT_SETTING_SOURCES,
  ARR_PROVIDER_FIELDS,
} from "../sources.js";
import { trimmedText } from "../../text/values.js";
import type {
  ArrDownloadClient,
  ArrIndexer,
  ArrNeed,
  ArrProviderAction,
} from "../types.js";
import {
  baseUrlOf,
  composeClientBaseUrl,
  firstText,
  secretPresent,
  urlEquivalent,
} from "./primitives.js";
import type { ArrExistingProvider } from "./context.js";

export const SITE: ProviderKind = "site";

export function existingFor(
  existing: readonly ArrExistingProvider[],
  kind: ProviderKind,
  implementation: string,
  baseUrl: string,
): ArrExistingProvider | null {
  return (
    existing.find(
      (entry) =>
        entry.kind === kind &&
        entry.implementation === implementation &&
        urlEquivalent(baseUrlOf(entry.settings), baseUrl),
    ) ?? null
  );
}

/** A definition row is keyed by the document it names, never by a URL. */
export function existingDefinition(
  existing: readonly ArrExistingProvider[],
  definitionId: string,
): ArrExistingProvider | null {
  return (
    existing.find(
      (entry) =>
        entry.kind === SITE &&
        entry.implementation === definitionId &&
        trimmedText(entry.settings[ARR_PROVIDER_FIELDS.definitionId]) === definitionId,
    ) ?? null
  );
}

export function providerAction(
  existing: ArrExistingProvider | null,
  needsRequired: boolean,
  needsOptional: boolean,
): ArrProviderAction {
  if (existing !== null) return "already";
  if (needsRequired) return "skip";
  if (needsOptional) return "create-disabled";
  return "create";
}

/** Which target settings the source can fill, and only those the adapter declares. */
export function clientSettings(
  fields: Readonly<Record<string, unknown>>,
  descriptor: readonly ProviderFieldSpec[],
  categoryFields: readonly string[],
): Readonly<Record<string, unknown>> {
  const settings: Record<string, unknown> = {};
  for (const spec of descriptor) {
    if (spec.field === ARR_PROVIDER_FIELDS.baseUrl) {
      const baseUrl = composeClientBaseUrl(fields);
      if (baseUrl.length > 0) settings[spec.field] = baseUrl;
      continue;
    }
    if (spec.field === ARR_PROVIDER_FIELDS.category) {
      const category = firstText(fields, [...categoryFields, ...ARR_CATEGORY_FALLBACKS]);
      if (category.length > 0) settings[spec.field] = category;
      continue;
    }
    // A port is already inside baseUrl; path mappings need the operator's own
    // view and are shown separately.
    if (
      spec.field === ARR_PROVIDER_FIELDS.port ||
      spec.field === ARR_PROVIDER_FIELDS.pathMappings
    ) {
      continue;
    }
    const names = ARR_CLIENT_SETTING_SOURCES[spec.field];
    if (names === undefined) continue;
    const value = firstText(fields, names);
    if (value.length > 0) settings[spec.field] = value;
  }
  return settings;
}

/** Whether a secret is required given the settings the row will hold. */
function secretRequired(spec: ProviderSecretSpec, settings: Readonly<Record<string, unknown>>): boolean {
  if (spec.required === true) return true;
  if (spec.requiredWith === undefined) return false;
  return settings[spec.requiredWith] !== undefined;
}

function secretLabel(spec: ProviderSecretSpec): string {
  return spec.label ?? spec.field;
}

/**
 * Which target secrets the person still has to supply.
 *
 * A required secret is a need whether or not the source carried one: the
 * registry refuses to create a row without it. An optional secret is a need
 * only when the source proves it exists (or the mask says it does); otherwise
 * its absence is the default and not a task.
 */
export function hiddenButNeeded(
  source: ArrDownloadClient | ArrIndexer,
  secrets: readonly ProviderSecretSpec[],
  mapping: Readonly<Record<string, readonly string[]>>,
  settings: Readonly<Record<string, unknown>>,
  supplied: Readonly<Record<string, string>> | undefined,
): { needs: string[]; required: string[]; optional: string[] } {
  const needs: string[] = [];
  const required: string[] = [];
  const optional: string[] = [];
  for (const spec of secrets) {
    if (supplied?.[spec.field]?.trim()) continue;
    const isRequired = secretRequired(spec, settings);
    const names = mapping[spec.field];
    const present = names !== undefined && secretPresent(source.fields, names);
    if (isRequired) {
      needs.push(spec.field);
      required.push(spec.field);
    } else if (present) {
      needs.push(spec.field);
      optional.push(spec.field);
    }
  }
  return { needs, required, optional };
}

export function needsFor(
  fields: readonly string[],
  specs: readonly ProviderSecretSpec[],
  itemKey: string,
  what: string,
): ArrNeed[] {
  return fields.map((field) => {
    const spec = specs.find((entry) => entry.field === field);
    return {
      what: `${what} ${spec === undefined ? field : secretLabel(spec)}`,
      itemKey,
      field,
      kind: "secret" as const,
    };
  });
}
