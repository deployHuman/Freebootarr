/**
 * The one planner: a snapshot plus the operator's choices becomes a plan.
 *
 * It is pure and it never carries a secret value. The reader cannot obtain one
 * (the app masks them); an operator-supplied secret appears only as "not a
 * need" here, and the apply reads it from `choices` for the one create call.
 *
 * Provider descriptors are the source of truth for which settings and secrets
 * a row accepts. The mapping tables in `sources.ts` only say which source field
 * feeds which target field, so adding an adapter never edits this file.
 */

import type { MediaType } from "../domain.js";
import type { IndexerDefinition } from "../indexers/definition/types.js";
import { definitionSecrets } from "../registry/definition-credentials.js";
import { implementationFor } from "../registry/implementations.js";
import {
  PROVIDER_ID_MAX_LENGTH,
  type ProviderFieldSpec,
  type ProviderKind,
  type ProviderSecretSpec,
} from "../registry/types.js";
import {
  ARR_CATEGORY_FALLBACKS,
  ARR_CLIENT_IMPLEMENTATIONS,
  ARR_CLIENT_SECRET_SOURCES,
  ARR_CLIENT_SETTING_SOURCES,
  ARR_INDEXER_IMPLEMENTATIONS,
  ARR_INDEXER_KEY_FIELD,
  ARR_INDEXER_SECRET_SOURCES,
  ARR_NOT_IMPORTED,
  ARR_PROVIDER_FIELDS,
  ARR_PROXY_IMPLEMENTATIONS,
  arrDescriptor,
  matchNamedSite,
  matchShippedDefinition,
  type ArrNamedSite,
} from "./sources.js";
import { mediaEnabledKey, mediaRootKey, normalisePath, planRoot } from "./paths.js";
import { trimmedText } from "../text/values.js";
import {
  type ArrClientPlanItem,
  type ArrDownloadClient,
  type ArrFsCandidate,
  type ArrImportChoices,
  type ArrIndexer,
  type ArrIndexerPlanItem,
  type ArrNeed,
  type ArrPathMappingPlanItem,
  type ArrPlan,
  type ArrProviderAction,
  type ArrRootPlanItem,
  type ArrSkipped,
  type ArrSnapshot,
  type ArrWarning,
} from "./types.js";

const DOWNLOAD_CLIENT: ProviderKind = "download-client";
const SITE: ProviderKind = "site";

/** One stored row the planner must not duplicate. Settings never carry a secret. */
export interface ArrExistingProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly implementation: string;
  readonly enabled: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface ArrPlanContext {
  readonly choices: ArrImportChoices;
  readonly existing: readonly ArrExistingProvider[];
  readonly currentRoots: Readonly<Partial<Record<MediaType, string>>>;
  readonly currentMediaEnabled: Readonly<Record<MediaType, boolean>>;
  readonly fsCandidates: readonly ArrFsCandidate[];
}

export function defaultArrChoices(): ArrImportChoices {
  return {
    include: { roots: true, mediaTypes: true, clients: true, indexers: true },
    rootChoices: {},
    secrets: {},
  };
}

// ---------------------------------------------------------------- primitives

function firstText(fields: Readonly<Record<string, unknown>>, names: readonly string[]): string {
  for (const name of names) {
    const value = trimmedText(fields[name]);
    if (value.length > 0) return value;
  }
  return "";
}

/** A source secret's presence. The value is never copied, even if a fork sends it. */
function secretPresent(fields: Readonly<Record<string, unknown>>, names: readonly string[]): boolean {
  for (const name of names) {
    const value = fields[name];
    // The mask is a non-empty string; any non-empty string means "the old app
    // holds a value". The value itself is never copied.
    if (typeof value === "string" && value.trim().length > 0) return true;
  }
  return false;
}

function baseUrlOf(settings: Readonly<Record<string, unknown>>): string {
  const value = trimmedText(settings[ARR_PROVIDER_FIELDS.baseUrl]);
  return value.replace(/\/+$/, "");
}

function urlEquivalent(left: string, right: string): boolean {
  const normalise = (value: string): string => {
    try {
      const url = new URL(value);
      url.hash = "";
      url.search = "";
      return url.toString().replace(/\/+$/, "");
    } catch {
      return value.trim().replace(/\/+$/, "");
    }
  };
  return normalise(left) === normalise(right);
}

function slug(value: string, fallback: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, PROVIDER_ID_MAX_LENGTH)
    .replace(/-+$/, "");
  return cleaned.length > 0 ? cleaned : fallback;
}

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const suffixText = `-${suffix}`;
    const head = base
      .slice(0, PROVIDER_ID_MAX_LENGTH - suffixText.length)
      .replace(/-+$/, "");
    const candidate = `${head}${suffixText}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The host and port a base URL names, for a readable, stable provider id. */
function hostSlug(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return url.port.length > 0 ? `${host}-${url.port}` : host;
  } catch {
    return "";
  }
}

/** A client's base URL from the *arr fields: scheme, host, port, and a path. */
export function composeClientBaseUrl(fields: Readonly<Record<string, unknown>>): string {
  const host = trimmedText(fields["host"]);
  if (host.length === 0) return "";
  const ssl = fields["useSsl"] === true;
  const scheme = ssl ? "https" : "http";
  const port = typeof fields["port"] === "number" && Number.isFinite(fields["port"])
    ? Math.trunc(fields["port"])
    : null;
  const path = firstText(fields, ["urlBase", "rpcPath"]).replace(/^\/+|\/+$/g, "");
  const hostPart = /^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `${scheme}://${host}`;
  let hasPort = false;
  try {
    hasPort = new URL(hostPart).port.length > 0;
  } catch {
    return "";
  }
  const withPort =
    port !== null && !hasPort ? `${hostPart.replace(/\/+$/, "")}:${port}` : hostPart;
  return `${withPort}${path.length > 0 ? `/${path}` : ""}`.replace(/\/+$/, "");
}

/** The URL a Torznab/Newznab row needs: the base and the API path it declared. */
export function composeIndexerBaseUrl(fields: Readonly<Record<string, unknown>>): string {
  const base = trimmedText(fields[ARR_PROVIDER_FIELDS.baseUrl]).replace(/\/+$/, "");
  if (base.length === 0) return "";
  const path = trimmedText(fields["apiPath"]).replace(/^\/+|\/+$/g, "");
  return path.length > 0 ? `${base}/${path}` : base;
}

// ------------------------------------------------------------------ providers

function existingFor(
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
function existingDefinition(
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

function providerAction(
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
function clientSettings(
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
function hiddenButNeeded(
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

function needsFor(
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

// --------------------------------------------------------------------- plan

export function planArrImport(
  snapshot: ArrSnapshot,
  context: ArrPlanContext,
): ArrPlan {
  const descriptor = arrDescriptor(snapshot.kind);
  const include = context.choices.include;
  const fsCandidates = context.fsCandidates;

  const roots: ArrRootPlanItem[] = [];
  const mediaTypes: ArrPlan["mediaTypes"][number][] = [];
  const clients: ArrClientPlanItem[] = [];
  const indexers: ArrIndexerPlanItem[] = [];
  const pathMappings: ArrPathMappingPlanItem[] = [];
  const needs: ArrNeed[] = [];
  const skipped: ArrSkipped[] = [];
  const warnings: ArrWarning[] = [];
  const takenIds = new Set(context.existing.map((entry) => entry.id));

  // Roots and the media switch: the only place the source kind becomes a
  // settings namespace, through the descriptor's `mediaType`.
  if (descriptor.mediaType !== null) {
    const mediaType = descriptor.mediaType;
    if (include.roots) {
      const rootKey = mediaRootKey(mediaType);
      const current = context.currentRoots[mediaType] ?? "";
      const first = snapshot.rootFolders[0];
      if (first === undefined) {
        skipped.push({
          what: `root folders`,
          from: descriptor.label,
          why: "the old app reports no root folders, so there is no library path to import",
        });
      } else {
        const planned = planRoot(
          rootKey,
          mediaType,
          first.path,
          current,
          fsCandidates,
          context.choices.rootChoices[rootKey],
        );
        roots.push(planned);
        if (planned.to.length === 0) {
          needs.push({
            what: `${descriptor.label}'s ${first.path} needs a folder here`,
            itemKey: rootKey,
            field: null,
            kind: "root",
          });
        }
        for (const extra of snapshot.rootFolders.slice(1)) {
          skipped.push({
            what: `${extra.path}`,
            from: descriptor.label,
            why: "Freebootarr has one library root per media type; choose it in the Folders step if it is the right one",
          });
        }
      }
    }
    if (include.mediaTypes) {
      const key = mediaEnabledKey(mediaType);
      const current = context.currentMediaEnabled[mediaType] === true;
      mediaTypes.push({
        key,
        mediaType,
        value: true,
        current,
        action: current ? "keep" : "set",
      });
    }
  }

  // Download clients.
  if (include.clients) {
    for (const client of snapshot.downloadClients) {
      const itemKey = `${snapshot.kind}:downloadClient:${client.id}`;
      const what = client.name;

      if (!client.enabled) {
        skipped.push({
          what,
          from: descriptor.label,
          why: "this client is disabled in the old app",
        });
        continue;
      }

      const implementation = ARR_CLIENT_IMPLEMENTATIONS[client.implementation.toLowerCase()];
      const target = implementation === undefined
        ? null
        : implementationFor(DOWNLOAD_CLIENT, implementation);
      if (target === null || implementation === undefined) {
        skipped.push({
          what,
          from: descriptor.label,
          why: `this build has no ${client.implementationName} adapter`,
        });
        continue;
      }

      const settings = clientSettings(client.fields, target.settings, descriptor.categoryFields);
      const baseUrl = baseUrlOf(settings);
      if (baseUrl.length === 0) {
        skipped.push({
          what,
          from: descriptor.label,
          why: "the old app's client has no host, so there is nothing to connect to",
        });
        continue;
      }

      const existing = existingFor(context.existing, DOWNLOAD_CLIENT, implementation, baseUrl);
      const supplied = context.choices.secrets[itemKey];
      const hidden = hiddenButNeeded(
        client,
        target.secrets,
        ARR_CLIENT_SECRET_SOURCES,
        settings,
        supplied,
      );
      const action = providerAction(
        existing,
        hidden.required.length > 0,
        hidden.optional.length > 0,
      );
      const host = hostSlug(baseUrl);
      const providerId =
        existing?.id ??
        uniqueId(
          slug(`${implementation}-${host}`, implementation),
          takenIds,
        );
      if (existing === null) takenIds.add(providerId);

      const reason =
        action === "skip"
          ? `the old app does not expose ${hidden.required.join(", ")}; supply it to import this client`
          : null;
      clients.push({
        key: itemKey,
        providerId,
        name: what,
        implementation,
        from: client.implementationName,
        settings,
        needs: action === "already" ? [] : hidden.needs,
        action,
        reason,
      });
      if (action !== "already") {
        needs.push(...needsFor(hidden.needs, target.secrets, itemKey, what));
      }

      if (action === "create-disabled") {
        warnings.push({
          code: "client-disabled",
          message: `${what} was imported disabled because its credential could not be read`,
        });
      }
      const hostName = hostnameOf(baseUrl);
      if (hostName !== null && /^[^./]+$/.test(hostName)) {
        warnings.push({
          code: "client-name",
          message: `${what} uses the name ${hostName}; this server must resolve it too`,
        });
      }
    }
  }

  // Indexers: Prowlarr's own feeds, or standard Torznab/Newznab entries.
  if (include.indexers) {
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
            if (direct.action !== "already") {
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
        needs: action === "already" ? [] : secretNeeds,
        viaProwlarr: false,
        action,
        reason: null,
      });
      if (secretNeeds.length > 0 && action !== "already") {
        needs.push(...needsFor(secretNeeds, target.secrets, itemKey, indexer.name));
      }
    }
  }

  // Path mappings are shown, never written: the source's local path is its own
  // view, and this server's view is the one that matters.
  for (const mapping of snapshot.remotePathMappings) {
    const client = clients.find((entry) => {
      try {
        return new URL(baseUrlOf(entry.settings)).hostname.toLowerCase() === mapping.host.toLowerCase();
      } catch {
        return false;
      }
    });
    if (client === undefined) continue;
    pathMappings.push({
      clientKey: client.key,
      host: mapping.host,
      remotePath: mapping.remotePath,
      localPath: mapping.localPath,
      localExists: fsCandidates.some(
        (candidate) =>
          candidate.writable && normalisePath(candidate.path) === normalisePath(mapping.localPath),
      ),
    });
  }
  if (pathMappings.length > 0) {
    warnings.push({
      code: "path-mappings",
      message:
        "the old app's folder maps are shown only; confirm them in the Folders step or with setup client-paths",
    });
  }

  if (snapshot.truncated.length > 0) {
    warnings.push({
      code: "truncated",
      message: `some lists were capped; the preview names only the first rows the old app holds`,
    });
  }

  for (const what of ARR_NOT_IMPORTED[snapshot.kind]) {
    skipped.push({
      what,
      from: descriptor.label,
      why: "Freebootarr has no target for this in the settings import",
    });
  }
  for (const note of snapshot.notes) {
    warnings.push({ code: "read-note", message: note });
  }

  return {
    roots,
    mediaTypes,
    clients,
    indexers,
    pathMappings,
    needs,
    skipped,
    warnings,
  };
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
    needs: action === "already" ? [] : required,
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
    action: existing === null ? "create" : "already",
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
    action: existing === null ? "create" : "already",
    reason: null,
  };
}

/** The host a base URL names, or null when it is not a URL this build can use. */
function hostnameOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return null;
  }
}
