/**
 * Media-server port construction and capability refusals shared by the
 * integration routes.
 */

import {
  mediaServerImplementation,
  mediaServerSecretName,
  type IntegrationInstanceView,
  type MediaServerCapabilities,
  type MediaServerClientOptions,
  type MediaServerImplementation,
  type MediaServerPort,
} from "@freebootarr/core";
import { HttpError } from "../http.js";
import { mediaServerClientOptions } from "../media-server-options.js";
import { integrationStore } from "./store.js";

export function mediaServerFor(
  instance: IntegrationInstanceView,
  options: MediaServerClientOptions = mediaServerClientOptions(),
): {
  readonly port: MediaServerPort;
  readonly implementation: MediaServerImplementation;
} {
  if (instance.kind === "qbittorrent") {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is qbittorrent; this route needs a media server`,
    );
  }
  const implementation = mediaServerImplementation(instance.kind);
  if (implementation === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${instance.kind}; this build has no adapter for it`,
    );
  }
  if (!implementation.available) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${implementation.label}; ` +
        `this build has no adapter for it (${implementation.unavailableReason})`,
    );
  }
  const secret = integrationStore().apiKeyFor(instance.id);
  if (secret === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} has no ${mediaServerSecretName(implementation)}`,
    );
  }
  return {
    implementation,
    port: implementation.client({
      instanceId: instance.id,
      baseUrl: instance.baseUrl,
      secret,
      settings: instance.username === undefined ? {} : { username: instance.username },
      options,
    }),
  };
}

/**
 * A capability the descriptor does not claim. A server that cannot search is
 * not broken; the refusal says what it cannot do instead of building a client
 * that answers with an empty list.
 */
export function requireCapability(
  instance: IntegrationInstanceView,
  implementation: MediaServerImplementation,
  capability: keyof MediaServerCapabilities,
  action: string,
): void {
  if (implementation.capabilities[capability]) return;
  throw new HttpError(
    400,
    `integration instance ${instance.name} is ${implementation.label}; it has no ${action}`,
  );
}

/** A qBittorrent row is not broken; the refusal names the router that does own the action. */
export function qbitRefusal(
  instance: IntegrationInstanceView,
  action: string,
  endpoint: string,
): never {
  throw new HttpError(
    400,
    `integration instance ${instance.name} is qbittorrent; it has no ${action} — ` +
      `use GET /api/qbit/${encodeURIComponent(instance.id)}/${endpoint}`,
  );
}
