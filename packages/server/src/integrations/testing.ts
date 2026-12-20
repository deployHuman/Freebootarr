/**
 * Connection testing for one integration instance, dispatched by kind.
 */

import {
  mediaServerImplementation,
  mediaServerSecretName,
  QbittorrentIntegration,
  type IntegrationInstanceView,
} from "@freebootarr/core";
import { HttpError } from "../http.js";
import { mediaServerClientOptions } from "../media-server-options.js";

export async function qbitTest(integration: QbittorrentIntegration) {
  const probe = await integration.probe();
  return {
    ok: true,
    kind: "qbittorrent",
    version: probe.version,
    apiVersion: probe.apiVersion,
    categoryCount: probe.categories.length,
  };
}

/**
 * The kind dispatch for a connection test. It is exported so a test can pin
 * the unknown-kind answer that the store itself cannot produce.
 */
export async function testIntegrationInstance(
  instance: IntegrationInstanceView,
  secret: string | null,
): Promise<{
  ok: boolean;
  kind: string;
  version?: string;
  apiVersion?: string;
  categoryCount?: number;
}> {
  if (instance.kind === "qbittorrent") {
    if (secret === null) {
      throw new HttpError(400, `integration instance ${instance.name} has no password`);
    }
    return qbitTest(new QbittorrentIntegration(instance, secret));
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
  if (secret === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} has no ${mediaServerSecretName(implementation)}`,
    );
  }
  await implementation
    .client({
      instanceId: instance.id,
      baseUrl: instance.baseUrl,
      secret,
      settings: instance.username === undefined ? {} : { username: instance.username },
      options: mediaServerClientOptions(),
    })
    .test();
  return { ok: true, kind: instance.kind };
}
