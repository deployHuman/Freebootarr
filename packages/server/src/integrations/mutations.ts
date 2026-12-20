/**
 * Create, update and remove mutations for integration instances, including
 * the qBittorrent provider compatibility path.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  deleteMediaPlaylistsForIntegration,
  IntegrationError,
  isIntegrationKind,
  storableIntegrationKinds,
  type ProviderService,
} from "@freebootarr/core";
import { HttpError, objectBody, readJson, requireText, send } from "../http.js";
import { providerFailure } from "../providers.js";
import {
  integrationFailure,
  optionalBoolean,
  optionalMetadata,
  optionalText,
} from "./failure.js";
import {
  compatibilityProvider,
  compatibilitySettings,
  integrationInstanceOr404,
  integrationStore,
  providerInstance,
  updateCompatibilityProvider,
} from "./store.js";

export async function addOrUpdate(
  request: IncomingMessage,
  response: ServerResponse,
  service: ProviderService | undefined,
  actor: string,
): Promise<void> {
  const body = objectBody(await readJson(request));

  const id = optionalText(body.id, "id");
  if (id !== undefined) {
    const provider = compatibilityProvider(id, service);
    const existing = provider === null ? integrationInstanceOr404(id) : providerInstance(provider.row);
    if (body.kind !== undefined) {
      const kind = requireText(body.kind, "kind");
      if (!isIntegrationKind(kind)) {
        throw new HttpError(
          400,
          `kind must be one of ${storableIntegrationKinds().join(", ")}`,
        );
      }
      if (kind !== existing.kind) {
        throw new HttpError(400, "kind cannot be changed; delete the instance and add another");
      }
    }

    const name = optionalText(body.name, "name");
    const baseUrl = optionalText(body.baseUrl, "baseUrl");
    const apiKey = optionalText(body.apiKey, "apiKey");
    const username = optionalMetadata(body.username, "username");
    const category = optionalMetadata(body.category, "category");
    const playlistUserId = optionalMetadata(body.playlistUserId, "playlistUserId");
    const enabled = optionalBoolean(body.enabled, "enabled");
    const patch = {
      ...(name === undefined ? {} : { name }),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(username === undefined ? {} : { username }),
      ...(category === undefined ? {} : { category }),
      ...(playlistUserId === undefined ? {} : { playlistUserId }),
      ...(enabled === undefined ? {} : { enabled }),
    };
    if (Object.keys(patch).length === 0) {
      throw new HttpError(400, "nothing to update");
    }

    try {
      const instance = provider === null
        ? integrationStore().update(id, patch, actor)
        : updateCompatibilityProvider(provider, patch);
      send(response, 200, { instance });
    } catch (error) {
      integrationFailure(error);
    }
    return;
  }

  const kind = requireText(body.kind, "kind");
  if (!isIntegrationKind(kind)) {
    throw new HttpError(400, `kind must be one of ${storableIntegrationKinds().join(", ")}`);
  }
  const username = optionalMetadata(body.username, "username");
  const category = optionalMetadata(body.category, "category");
  const playlistUserId = optionalMetadata(body.playlistUserId, "playlistUserId");
  const enabled = optionalBoolean(body.enabled, "enabled");

  const input = {
    kind,
    name: requireText(body.name, "name"),
    baseUrl: requireText(body.baseUrl, "baseUrl"),
    apiKey: requireText(body.apiKey, "apiKey"),
    ...(username === undefined ? {} : { username }),
    ...(category === undefined ? {} : { category }),
    ...(playlistUserId === undefined ? {} : { playlistUserId }),
    ...(enabled === undefined ? {} : { enabled }),
  };

  try {
    const instance = kind === "qbittorrent" && service !== undefined
      ? providerInstance(service.create({
          id: randomUUID(),
          kind: "download-client",
          implementation: "qbittorrent",
          name: input.name,
          settings: compatibilitySettings(input),
          secrets: { password: input.apiKey },
          ...(enabled === undefined ? {} : { enabled }),
        }))
      : integrationStore().add(input, actor);
    send(response, 201, { instance });
  } catch (error) {
    if (kind === "qbittorrent" && service !== undefined && !IntegrationError.is(error)) {
      throw providerFailure(error);
    }
    integrationFailure(error);
  }
}

export function removeIntegrationInstance(
  response: ServerResponse,
  id: string,
  service: ProviderService | undefined,
): void {
  const provider = compatibilityProvider(id, service);
  if (provider !== null) {
    try {
      provider.service.archive(provider.row.id);
    } catch (error) {
      throw providerFailure(error);
    }
    send(response, 200, { removed: true, id });
    return;
  }
  try {
    if (!integrationStore().remove(id)) {
      throw new HttpError(404, `integration instance ${id} does not exist`);
    }
    deleteMediaPlaylistsForIntegration(id);
    send(response, 200, { removed: true, id });
  } catch (error) {
    integrationFailure(error);
  }
}
