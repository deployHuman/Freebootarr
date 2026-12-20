/**
 * Playlist read and sync routes for one integration instance.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  appendEvent,
  effectiveSettings,
  selectMediaPlaylists,
  syncMediaPlaylists,
  type ProviderService,
} from "@freebootarr/core";
import { HttpError, dryRunOf, objectBody, readJson, requireMethod, send } from "../http.js";
import { backfillDiscoveryImports } from "../discovery-additions.js";
import { mediaServerFor, qbitRefusal, requireCapability } from "./media-server.js";
import { findIntegration } from "./store.js";

export async function handleIntegrationPlaylistRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  service: ProviderService | undefined,
  actor: string,
): Promise<boolean> {
  const playlistsPath = /^\/api\/integrations\/([^/]+)\/playlists$/.exec(path);
  if (playlistsPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const id = decodeURIComponent(playlistsPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "playlists", "probe");
    const { implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "playlists", "playlist management");
    const settings = effectiveSettings();
    send(response, 200, {
      integrationId: instance.id,
      integrationName: instance.name,
      playlistUserId: instance.playlistUserId ?? null,
      enabled: settings.playlists.enabled,
      capabilities: { playlists: implementation.capabilities.playlists === true },
      playlists: selectMediaPlaylists(instance.id),
    });
    return true;
  }

  const playlistSyncPath = /^\/api\/integrations\/([^/]+)\/playlists\/sync$/.exec(path);
  if (playlistSyncPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(playlistSyncPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "playlists", "probe");
    const { port, implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "playlists", "playlist management");
    if (port.playlists === undefined) {
      throw new HttpError(
        400,
        `integration instance ${instance.name} is ${implementation.label}; it has no playlist management`,
      );
    }
    const body = objectBody(await readJson(request));
    const dryRun = dryRunOf(body, { default: true });
    if (!dryRun && body.confirm !== true) {
      throw new HttpError(
        400,
        "applying a playlist sync needs confirm: true; the default is a dry run",
        { code: "confirm-required" },
      );
    }
    const settings = effectiveSettings();
    if (!dryRun && !settings.playlists.enabled) {
      throw new HttpError(
        409,
        "media playlists are disabled; turn on playlists.enabled before applying a sync",
        { code: "playlists-disabled" },
      );
    }
    try {
      backfillDiscoveryImports();
    } catch {
      // Provenance backfill is best effort; the sync still reports what it can see.
    }
    const report = await syncMediaPlaylists({
      integrations: [
        {
          id: instance.id,
          name: instance.name,
          implementation: instance.kind,
          playlistUserId: instance.playlistUserId ?? null,
          port,
        },
      ],
      settings,
      dryRun,
      actor,
      ...(dryRun ? {} : { emit: (type: string, payload: Record<string, unknown>) => { appendEvent({ type, actor, payload }); } }),
    });
    send(response, 200, report);
    return true;
  }

  return false;
}
