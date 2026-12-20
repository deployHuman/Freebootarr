/**
 * Download clients: every source row an adapter can serve becomes a planned
 * row, and every one that cannot is skipped with a reason that names no value.
 */

import { implementationFor } from "../../registry/implementations.js";
import type { ProviderKind } from "../../registry/types.js";
import {
  ARR_CLIENT_IMPLEMENTATIONS,
  ARR_CLIENT_SECRET_SOURCES,
  type ArrKindDescriptor,
} from "../sources.js";
import { ARR_PROVIDER_ACTION } from "../types.js";
import type {
  ArrClientPlanItem,
  ArrNeed,
  ArrSkipped,
  ArrSnapshot,
  ArrWarning,
} from "../types.js";
import type { ArrPlanContext } from "./context.js";
import {
  baseUrlOf,
  hostnameOf,
  hostSlug,
  slug,
  uniqueId,
} from "./primitives.js";
import {
  clientSettings,
  existingFor,
  hiddenButNeeded,
  needsFor,
  providerAction,
} from "./providers.js";

const DOWNLOAD_CLIENT: ProviderKind = "download-client";

export function planDownloadClients(
  snapshot: ArrSnapshot,
  descriptor: ArrKindDescriptor,
  context: ArrPlanContext,
  clients: ArrClientPlanItem[],
  needs: ArrNeed[],
  skipped: ArrSkipped[],
  warnings: ArrWarning[],
  takenIds: Set<string>,
): void {
  const include = context.choices.include;
  if (!include.clients) return;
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
      action === ARR_PROVIDER_ACTION.skip
        ? `the old app does not expose ${hidden.required.join(", ")}; supply it to import this client`
        : null;
    clients.push({
      key: itemKey,
      providerId,
      name: what,
      implementation,
      from: client.implementationName,
      settings,
      needs: action === ARR_PROVIDER_ACTION.already ? [] : hidden.needs,
      action,
      reason,
    });
    if (action !== ARR_PROVIDER_ACTION.already) {
      needs.push(...needsFor(hidden.needs, target.secrets, itemKey, what));
    }

    if (action === ARR_PROVIDER_ACTION["create-disabled"]) {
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
