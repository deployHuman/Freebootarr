/**
 * Media-folder planning and provisioning for one download client.
 *
 * The router is thin: core owns the layout, the comparison and the apply
 * rules; this module resolves the provider row and its adapter, translates
 * HTTP, and records the audit event. Preview is the default because apply may
 * create folders on the client and on this host.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ClientError,
  ProviderRegistryError,
  appendEvent,
  applyDownloadFolders,
  effectiveSettings,
  planDownloadFolders,
  type DownloadFoldersInput,
  type ProviderService,
  type ProviderView,
} from "@freebootarr/core";
import { HttpError, dryRunOf, objectBody, readJson, requireMethod, send } from "./http.js";
import { providerFailure, providerId } from "./providers.js";

function textSetting(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function configuredBasePath(provider: ProviderView): string | null {
  return (
    textSetting(provider.settings.savePath) ??
    textSetting(provider.settings.downloadDir)
  );
}

function pathMappings(provider: ProviderView): string[] {
  const raw = provider.settings.pathMappings;
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === "string");
}

function clientFailure(error: unknown): never {
  if (error instanceof HttpError) throw error;
  if (ClientError.is(error)) {
    switch (error.kind) {
      case "auth":
        throw new HttpError(401, error.message, { kind: error.kind });
      case "rate-limited":
        throw new HttpError(429, error.message, {
          kind: error.kind,
          ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
        });
      case "unavailable":
        throw new HttpError(503, error.message, { kind: error.kind });
      default:
        throw new HttpError(400, error.message, { kind: error.kind });
    }
  }
  if (ProviderRegistryError.is(error)) throw providerFailure(error);
  throw error;
}

function contextFor(
  service: ProviderService,
  provider: ProviderView,
): DownloadFoldersInput {
  const built = service.instantiate(provider.id);
  if (built === null) throw new HttpError(404, `provider ${provider.id} does not exist`);
  if (built.kind !== "download-client") {
    throw new HttpError(400, `provider ${provider.id} is an indexer; this route needs a download client`);
  }
  return {
    providerId: provider.id,
    name: provider.name,
    implementation: provider.implementation,
    protocol: built.client.protocol,
    configuredBasePath: configuredBasePath(provider),
    pathMappings: pathMappings(provider),
    downloadRoot: effectiveSettings().import.download_root,
    client: built.client,
  };
}

function applyBody(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  return objectBody(raw);
}

export async function handleDownloadFolders(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  method: string,
  service: ProviderService,
  actor = "ui:local",
): Promise<boolean> {
  const match = /^\/api\/providers\/([^/]+)\/folders$/.exec(path);
  if (match === null) return false;
  if (!requireMethod(request, response, ["GET", "POST"])) return true;

  const id = providerId(match[1]);
  const provider = service.get(id);
  if (provider === null || provider.archived) {
    throw new HttpError(404, `provider ${id} does not exist`, { providerId: id });
  }
  if (provider.kind !== "download-client") {
    throw new HttpError(400, `provider ${id} is an indexer; this route needs a download client`, {
      providerId: id,
    });
  }

  let context: DownloadFoldersInput;
  try {
    context = contextFor(service, provider);
  } catch (error) {
    clientFailure(error);
  }

  if (method === "GET") {
    try {
      send(response, 200, await planDownloadFolders(context));
    } catch (error) {
      clientFailure(error);
    }
    return true;
  }

  const body = applyBody(await readJson(request));
  const dryRun = dryRunOf(body);
  if (body.repair !== undefined && typeof body.repair !== "boolean") {
    throw new HttpError(400, "repair must be a boolean", { field: "repair" });
  }
  const repair = body.repair === true;

  let result;
  try {
    result = await applyDownloadFolders(context, { dryRun, repair });
  } catch (error) {
    clientFailure(error);
  }

  if (!result.dryRun && result.changed) {
    appendEvent({
      type: "provider.folders_provisioned",
      actor,
      subjectKind: "provider",
      subjectId: provider.id,
      payload: {
        providerId: provider.id,
        kind: provider.kind,
        name: provider.name,
        implementation: provider.implementation,
        created: result.created,
        repaired: result.repaired,
        localCreated: result.localCreated,
        failed: result.failed,
      },
    });
  }

  send(response, 200, {
    ...result.plan,
    dryRun: result.dryRun,
    repair: result.repair,
    folders: result.folders,
    created: result.created,
    repaired: result.repaired,
    localCreated: result.localCreated,
    failed: result.failed,
    changed: result.changed,
  });
  return true;
}
