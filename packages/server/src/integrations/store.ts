/**
 * The integration-instance store singleton and the compatibility view that
 * projects qBittorrent providers onto the same instance shape.
 */

import {
  IntegrationConfigStore,
  IntegrationError,
  normaliseBaseUrl,
  providerBaseUrl,
  QbittorrentClient,
  QbittorrentIntegration,
  type IntegrationInstanceView,
  type IntegrationUpdate,
  type ProviderService,
  type ProviderView,
} from "@freebootarr/core";
import { HttpError } from "../http.js";
import { providerFailure } from "../providers.js";
import { integrationFailure } from "./failure.js";

export const QBIT_PROVIDER_PREFIX = "provider:";

let singleton: IntegrationConfigStore | null = null;

/**
 * One store per process. The qBittorrent router is a separate module and must
 * see the instances this router added, so the accessor is shared rather than
 * each module opening its own copy of the file.
 */
export function integrationStore(): IntegrationConfigStore {
  if (singleton === null) singleton = new IntegrationConfigStore();
  return singleton;
}

export function integrationInstanceOr404(id: string): IntegrationInstanceView {
  const instance = integrationStore().get(id);
  if (instance === null) throw new HttpError(404, `integration instance ${id} does not exist`);
  return instance;
}

/** The namespaced compatibility ID never aliases a file-backed record. */
export function providerInstance(provider: ProviderView): IntegrationInstanceView & { providerId: string } {
  const { username, category } = provider.settings;
  return {
    id: `${QBIT_PROVIDER_PREFIX}${provider.id}`,
    providerId: provider.id,
    kind: "qbittorrent",
    name: provider.name,
    baseUrl: providerBaseUrl(provider.settings).replace(/\/+$/, ""),
    ...(typeof username === "string" ? { username } : {}),
    ...(typeof category === "string" ? { category } : {}),
    enabled: provider.enabled,
    createdAt: provider.createdAt,
    createdBy: "registry",
    source: "stored",
    hasApiKey: Object.hasOwn(provider.secrets, "password"),
    secretLabel: "password",
    available: true,
    unavailableReason: null,
  };
}

export function isQbitProvider(provider: ProviderView): boolean {
  return provider.kind === "download-client" && provider.implementation === "qbittorrent";
}

export interface CompatibilityProvider {
  readonly service: ProviderService;
  readonly row: ProviderView;
}

export function compatibilityProvider(
  id: string,
  service: ProviderService | undefined,
): CompatibilityProvider | null {
  if (!id.startsWith(QBIT_PROVIDER_PREFIX)) return null;
  const providerId = id.slice(QBIT_PROVIDER_PREFIX.length);
  const row = service?.get(providerId);
  if (service === undefined || row == null || row.archived || !isQbitProvider(row)) {
    throw new HttpError(404, `integration instance ${id} does not exist`);
  }
  return { service, row };
}

export function qbitIntegrationForProvider(
  service: ProviderService,
  provider: ProviderView,
): QbittorrentIntegration {
  if (!isQbitProvider(provider)) {
    throw new HttpError(400, "this route needs qbittorrent");
  }
  try {
    const built = service.instantiate(provider.id);
    if (built?.kind !== "download-client" || !(built.client instanceof QbittorrentClient)) {
      throw new HttpError(409, "the qBittorrent provider is not available");
    }
    return new QbittorrentIntegration(built.client);
  } catch (error) {
    throw providerFailure(error);
  }
}

export function compatibilitySettings(
  fields: IntegrationUpdate,
  previous: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const settings = { ...previous };
  if (fields.baseUrl !== undefined) {
    settings.baseUrl = normaliseBaseUrl(fields.baseUrl);
    // An explicit URL from an integration replaces the address, including its port.
    delete settings.port;
  }
  for (const field of ["username", "category"] as const) {
    const value = fields[field];
    if (value === undefined) continue;
    if (value === "") delete settings[field];
    else settings[field] = value;
  }
  return settings;
}

export function updateCompatibilityProvider(
  target: CompatibilityProvider,
  fields: IntegrationUpdate,
): IntegrationInstanceView {
  const { row, service } = target;
  try {
    return providerInstance(service.update(row.id, {
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.enabled === undefined ? {} : { enabled: fields.enabled }),
      ...(fields.baseUrl === undefined && fields.username === undefined && fields.category === undefined
        ? {}
        : { settings: compatibilitySettings(fields, row.settings) }),
      ...(fields.apiKey === undefined ? {} : { secrets: { password: fields.apiKey } }),
    }));
  } catch (error) {
    if (IntegrationError.is(error)) integrationFailure(error);
    throw providerFailure(error);
  }
}

export function findIntegration(id: string, service: ProviderService | undefined): IntegrationInstanceView {
  const provider = compatibilityProvider(id, service);
  return provider === null ? integrationInstanceOr404(id) : providerInstance(provider.row);
}
