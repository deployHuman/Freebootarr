/**
 * Indexers: Prowlarr's own feeds become direct rows when this build knows the
 * site, or proxy rows otherwise; native *arr entries become Torznab/Newznab
 * rows when there is an adapter.
 */

import type { IndexerDefinition } from "../../indexers/definition/types.js";
import { definitionSecrets } from "../../registry/definition-credentials.js";
import { implementationFor } from "../../registry/implementations.js";
import {
  ARR_INDEXER_IMPLEMENTATIONS,
  ARR_INDEXER_KEY_FIELD,
  ARR_INDEXER_SECRET_SOURCES,
  ARR_PROXY_IMPLEMENTATIONS,
  matchNamedSite,
  matchShippedDefinition,
  type ArrKindDescriptor,
  type ArrNamedSite,
} from "../sources.js";
import {
  ARR_PROVIDER_ACTION,
  type ArrIndexer,
  type ArrIndexerPlanItem,
  type ArrNeed,
  type ArrSkipped,
  type ArrSnapshot,
} from "../types.js";
import type { ArrPlanContext } from "./context.js";
import {
  composeIndexerBaseUrl,
  secretPresent,
  slug,
  uniqueId,
} from "./primitives.js";
import {
  existingDefinition,
  existingFor,
  needsFor,
  providerAction,
  SITE,
} from "./providers.js";

export function planIndexers(
  snapshot: ArrSnapshot,
  descriptor: ArrKindDescriptor,
  context: ArrPlanContext,
  indexers: ArrIndexerPlanItem[],
  needs: ArrNeed[],
  skipped: ArrSkipped[],
  takenIds: Set<string>,
): void {
  const include = context.choices.include;
  if (!include.indexers) return;
  for (const indexer of snapshot.indexers) {
    if (!indexer.enabled) {
      skipped.push({
        what: indexer.name,
        from: descriptor.label,
        why: "this indexer is disabled in the old app",
      });
      continue;
    }

    const itemKey = `${snapshot.kind}:indexer:${indexer.id}`;
    if (descriptor.proxyIndexers) {
      if (indexer.id <= 0) {
        skipped.push({
          what: indexer.name,
          from: descriptor.label,
          why: "the app's test feed is not a real indexer",
        });
        continue;
      }
      // A site this build already knows becomes a direct row: the person
      // signs in to the site itself, so stopping Prowlarr does not stop it.
      const definition = matchShippedDefinition(indexer);
      if (definition !== null) {
        const target = implementationFor(SITE, definition.id);
        if (target !== null && target.available) {
          const direct = directDefinitionIndexer(
            snapshot,
            indexer,
            definition,
            context,
            takenIds,
          );
          indexers.push(direct);
          if (direct.action !== ARR_PROVIDER_ACTION.already) {
            needs.push(...needsFor(direct.needs, target.secrets, direct.key, direct.name));
          }
          continue;
        }
      }
      // A built-in adapter is already a direct row; it needs no document and
      // no credential, so stopping Prowlarr leaves it working.
      const named = matchNamedSite(indexer);
      if (named !== null) {
        const target = implementationFor(SITE, named.implementation);
        if (target !== null && target.available) {
          indexers.push(directNamedIndexer(snapshot, indexer, named, context, takenIds));
          continue;
        }
      }
      const plan = proxyIndexer(snapshot, indexer, context, takenIds);
      if (plan === null) {
        skipped.push({
          what: indexer.name,
          from: descriptor.label,
          why: "the old app did not say whether this is a torrent or usenet indexer",
        });
        continue;
      }
      indexers.push(
        definition === null
          ? plan
          : {
              ...plan,
              reason: `this build's ${definition.name} definition is not available here, so the row stays on Prowlarr's feed`,
            },
      );
      continue;
    }

    const mapped = ARR_INDEXER_IMPLEMENTATIONS[indexer.implementation.toLowerCase()];
    if (mapped === undefined) {
      skipped.push({
        what: indexer.name,
        from: descriptor.label,
        why: "native *arr definitions are not imported; add a Torznab/Newznab endpoint or a stored definition",
      });
      continue;
    }

    const baseUrl = composeIndexerBaseUrl(indexer.fields);
    if (baseUrl.length === 0) {
      skipped.push({
        what: indexer.name,
        from: descriptor.label,
        why: "the old app's indexer has no URL",
      });
      continue;
    }

    const target = implementationFor(SITE, mapped.implementation);
    if (target === null) {
      skipped.push({
        what: indexer.name,
        from: descriptor.label,
        why: `this build has no ${mapped.implementation} adapter`,
      });
      continue;
    }

    const existing = existingFor(context.existing, SITE, mapped.implementation, baseUrl);
    const supplied = context.choices.secrets[itemKey];
    const markedKey = secretPresent(
      indexer.fields,
      ARR_INDEXER_SECRET_SOURCES[ARR_INDEXER_KEY_FIELD] ?? [],
    );
    const hasSupplied = (supplied?.[ARR_INDEXER_KEY_FIELD] ?? "").trim().length > 0;
    const secretNeeds = markedKey && !hasSupplied ? [ARR_INDEXER_KEY_FIELD] : [];
    const action = providerAction(existing, false, secretNeeds.length > 0);
    const providerId =
      existing?.id ??
      uniqueId(slug(`${mapped.implementation}-${indexer.name}`, mapped.implementation), takenIds);
    if (existing === null) takenIds.add(providerId);

    indexers.push({
      key: itemKey,
      providerId,
      name: indexer.name,
      implementation: mapped.implementation,
      definitionId: null,
      from: indexer.implementationName,
      protocol: indexer.protocol === "unknown" ? mapped.protocol : indexer.protocol,
      privacy: indexer.privacy,
      baseUrl,
      needs: action === ARR_PROVIDER_ACTION.already ? [] : secretNeeds,
      viaProwlarr: false,
      action,
      reason: null,
    });
    if (secretNeeds.length > 0 && action !== ARR_PROVIDER_ACTION.already) {
      needs.push(...needsFor(secretNeeds, target.secrets, itemKey, indexer.name));
    }
  }
}

/**
 * A Prowlarr indexer this build ships a definition for becomes a direct row.
 *
 * The row names the definition rather than a URL, and it carries the site's
 * protocol and privacy from the document. Prowlarr masks the site's own
 * credential, so the fields the definition actually reads are asked for here;
 * nothing masked is copied across. Until those fields are supplied the row is
 * planned disabled, exactly like any other required secret.
 */
function directDefinitionIndexer(
  snapshot: ArrSnapshot,
  indexer: ArrIndexer,
  definition: IndexerDefinition,
  context: ArrPlanContext,
  takenIds: Set<string>,
): ArrIndexerPlanItem {
  const itemKey = `${snapshot.kind}:indexer:${indexer.id}`;
  const supplied = context.choices.secrets[itemKey];
  const required = definitionSecrets(definition)
    .filter((spec) => spec.required === true)
    .map((spec) => spec.field)
    .filter((field) => (supplied?.[field] ?? "").trim().length === 0);
  const existing =
    existingFor(context.existing, SITE, definition.id, definition.baseUrl) ??
    existingDefinition(context.existing, definition.id);
  const providerId =
    existing?.id ?? uniqueId(slug(`${definition.id}-${indexer.name}`, definition.id), takenIds);
  if (existing === null) takenIds.add(providerId);
  const action = providerAction(existing, false, required.length > 0);
  return {
    key: itemKey,
    providerId,
    name: indexer.name,
    implementation: definition.id,
    definitionId: definition.id,
    from: indexer.implementationName,
    protocol: definition.protocol,
    privacy: definition.privacy,
    baseUrl: definition.baseUrl,
    needs: action === ARR_PROVIDER_ACTION.already ? [] : required,
    viaProwlarr: false,
    action,
    reason: null,
  };
}

/**
 * A Prowlarr indexer this build has a named adapter for becomes a direct row.
 *
 * There is no document and no site credential: the adapter is the whole
 * implementation, so the row is an empty settings object. Prowlarr's feed is
 * not kept in the path.
 */
function directNamedIndexer(
  snapshot: ArrSnapshot,
  indexer: ArrIndexer,
  site: ArrNamedSite,
  context: ArrPlanContext,
  takenIds: Set<string>,
): ArrIndexerPlanItem {
  const existing = existingFor(context.existing, SITE, site.implementation, "");
  const providerId =
    existing?.id ??
    uniqueId(slug(`${site.implementation}-${indexer.name}`, site.implementation), takenIds);
  if (existing === null) takenIds.add(providerId);
  return {
    key: `${snapshot.kind}:indexer:${indexer.id}`,
    providerId,
    name: indexer.name,
    implementation: site.implementation,
    definitionId: null,
    from: indexer.implementationName,
    protocol: site.protocol,
    privacy: site.privacy,
    baseUrl: "",
    settings: {},
    needs: [],
    viaProwlarr: false,
    action: existing === null ? ARR_PROVIDER_ACTION.create : ARR_PROVIDER_ACTION.already,
    reason: null,
  };
}

/**
 * A Prowlarr indexer becomes a Torznab/Newznab row at `{prowlarr}/{id}/api`.
 * That feed is the only way to carry a private indexer's working credential
 * without retyping its passkey, because Prowlarr masks the per-indexer fields.
 */
function proxyIndexer(
  snapshot: ArrSnapshot,
  indexer: ArrIndexer,
  context: ArrPlanContext,
  takenIds: Set<string>,
): ArrIndexerPlanItem | null {
  if (indexer.protocol === "unknown") return null;
  const mapped = ARR_PROXY_IMPLEMENTATIONS[indexer.protocol];
  if (mapped === undefined) return null;
  const baseUrl = `${snapshot.baseUrl}/${indexer.id}/api`;
  const existing = existingFor(context.existing, SITE, mapped.implementation, baseUrl);
  const providerId =
    existing?.id ??
    uniqueId(slug(`${mapped.implementation}-${indexer.name}`, mapped.implementation), takenIds);
  if (existing === null) takenIds.add(providerId);
  return {
    key: `${snapshot.kind}:indexer:${indexer.id}`,
    providerId,
    name: indexer.name,
    implementation: mapped.implementation,
    definitionId: null,
    from: indexer.implementationName,
    protocol: indexer.protocol,
    privacy: indexer.privacy,
    baseUrl,
    needs: [],
    viaProwlarr: true,
    action: existing === null ? ARR_PROVIDER_ACTION.create : ARR_PROVIDER_ACTION.already,
    reason: null,
  };
}
