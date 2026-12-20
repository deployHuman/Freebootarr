import {
  instantiateProvider,
  messageOf,
  type DownloadClient,
  type Logger,
  type ProviderService,
  type ProviderView,
} from "@freebootarr/core";

export interface UnavailableClient {
  readonly providerId: string;
  readonly reason: string;
}

export interface AcquisitionClientView {
  readonly id: string;
  readonly name: string;
  readonly implementation: string;
  readonly available: boolean;
}

export interface ResolvedDownloadClients {
  readonly clients: readonly DownloadClient[];
  readonly unavailable: readonly UnavailableClient[];
}

interface ResolvedRow {
  readonly row: ProviderView;
  readonly client: DownloadClient;
}

export interface ClientResolution {
  readonly resolved: readonly ResolvedRow[];
  readonly views: readonly AcquisitionClientView[];
  readonly unavailable: readonly UnavailableClient[];
}

function readRows(service: ProviderService, logger?: Logger): readonly ProviderView[] {
  try {
    return service.list({ kind: "download-client" });
  } catch (error) {
    // An unreadable registry is a real fault, but it is still not a reason to
    // fail every request: say so once and let the route answer honestly.
    logger?.error("the provider registry could not be read", {
      reason: messageOf(error),
    });
    return [];
  }
}

/**
 * Builds one row, or names why it cannot take a grab.
 *
 * A disabled row, a row the registry already marked unavailable, and an
 * adapter that throws are three different facts. They share one answer shape
 * because the caller only needs "can this client be used, and if not, why",
 * but the reason keeps them apart.
 */
function buildClient(
  service: ProviderService,
  row: ProviderView,
  logger?: Logger,
): { readonly client: DownloadClient } | { readonly reason: string } {
  if (!row.enabled) return { reason: "the client is disabled" };
  // `available` is the registry's verdict, computed when the row was written.
  // Reading it beats provoking the error and catching it: same answer, no
  // stack, and the reason is the one the provider page shows.
  if (!row.available) {
    return { reason: row.unavailableReason ?? "the implementation is not available" };
  }

  try {
    const resolved = service.store.withSecrets(row.id);
    if (resolved === null) return { reason: "the provider row disappeared" };
    const instantiated = instantiateProvider(
      resolved,
      logger === undefined ? {} : { logger },
    );
    if (instantiated.kind !== "download-client") {
      return { reason: "the row is not a download client" };
    }
    return { client: instantiated.client };
  } catch (error) {
    // Expected for a row whose settings no longer validate; the message names
    // the field, and the provider page already shows the row as configured.
    logger?.debug("a download client could not be instantiated", {
      providerId: row.id,
      reason: messageOf(error),
    });
    return { reason: messageOf(error) };
  }
}

export function resolveClients(service: ProviderService, logger?: Logger): ClientResolution {
  const resolved: ResolvedRow[] = [];
  const views: AcquisitionClientView[] = [];
  const unavailable: UnavailableClient[] = [];

  for (const row of readRows(service, logger)) {
    const built = buildClient(service, row, logger);
    if ("client" in built) {
      resolved.push({ row, client: built.client });
      views.push({
        id: row.id,
        name: row.name,
        implementation: row.implementation,
        available: true,
      });
      continue;
    }

    views.push({
      id: row.id,
      name: row.name,
      implementation: row.implementation,
      available: false,
    });
    unavailable.push({ providerId: row.id, reason: built.reason });
  }

  return { resolved, views, unavailable };
}

/**
 * The adapters a grab may send to, plus why the rest were skipped.
 *
 * Built per request, not once at startup: a client added in the dashboard has
 * to be usable without a restart, and the cost is one indexed read plus object
 * construction, not a connection.
 */
export function downloadClients(
  service: ProviderService,
  logger?: Logger,
): ResolvedDownloadClients {
  const resolution = resolveClients(service, logger);
  return {
    clients: resolution.resolved.map((entry) => entry.client),
    unavailable: resolution.unavailable,
  };
}
