import type { DownloadProtocol } from "@freebootarr/core";
import { HttpError } from "../http.js";
import type { AcquisitionDeps } from "./deps.js";
import { buildGrabManager, type BuiltGrabManager } from "./grab-manager.js";

/**
 * Refuse before anything is sent when no client can take this protocol, or the
 * preferred client is unknown/unusable. Shared with the manual approval paths
 * so an approval is never recorded for a grab no client could accept.
 */
export function assertDeliverable(
  built: Pick<BuiltGrabManager, "clients" | "unavailable">,
  protocol: DownloadProtocol,
  preferredClientId: string | undefined,
): void {
  const clients = built.clients;
  if (preferredClientId !== undefined) {
    const known = clients.some((client) => client.id === preferredClientId);
    if (!known) {
      const refused = built.unavailable.find((entry) => entry.providerId === preferredClientId);
      if (refused !== undefined) {
        throw new HttpError(
          409,
          `client ${preferredClientId} cannot take a grab: ${refused.reason}`,
          { providerId: preferredClientId, reason: refused.reason },
        );
      }
      throw new HttpError(400, `no download client has id ${preferredClientId}`, {
        field: "clientId",
      });
    }
  }
  const candidates = clients.filter((client) => client.protocol === protocol);
  if (candidates.length === 0) {
    const message =
      clients.length === 0
        ? `no download client is available; configure one before grabbing a ${protocol} release`
        : `no available download client handles ${protocol} releases`;
    throw new HttpError(409, message, {
      protocol,
      clients: clients.length,
      unavailable: built.unavailable,
    });
  }
}

/**
 * Preflight for a manual approval: throws the same refusal a grab would when
 * no client can take the release, before the approval row is written.
 */
export function assertGrabDeliverable(
  deps: AcquisitionDeps,
  protocol: DownloadProtocol,
  preferredClientId?: string,
): void {
  assertDeliverable(buildGrabManager(deps, { protocol }), protocol, preferredClientId);
}
