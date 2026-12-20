/**
 * The storage router: matches `/api/storage` paths and hands each matched route
 * to its handler. Every path under the prefix is ours, so an unknown shape is a
 * 404 rather than the parent's answer for a typo'd sub-route.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { listFsRoots, scanStorageHost } from "@freebootarr/core";
import { HttpError, requireMethod } from "../http.js";
import {
  handleBrowse,
  handleDevice,
  handleMountCheck,
  handleMountPlan,
  handleRefresh,
  handleStorageCollection,
  handleVisibleMounts,
  type StorageRouteContext,
} from "./handlers.js";
import type { StorageDeps } from "./types.js";

export async function handleStorage(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: StorageDeps,
): Promise<boolean> {
  const ctx: StorageRouteContext = {
    request,
    response,
    url,
    method,
    deps,
    scan: deps.scanStorage ?? scanStorageHost,
    mounts: deps.mounts ?? listFsRoots,
  };

  if (path === "/api/storage/mounts/visible") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleVisibleMounts(ctx);
    return true;
  }

  if (path === "/api/storage/mounts/check") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleMountCheck(ctx);
    return true;
  }

  if (path === "/api/storage") {
    await handleStorageCollection(ctx);
    return true;
  }

  if (path.startsWith("/api/storage/")) {
    const refreshPath = /^\/api\/storage\/([^/]+)\/refresh$/.exec(path);
    if (refreshPath !== null) {
      await handleRefresh(ctx, refreshPath[1]);
      return true;
    }

    const browsePath = /^\/api\/storage\/([^/]+)\/browse$/.exec(path);
    if (browsePath !== null) {
      await handleBrowse(ctx, browsePath[1]);
      return true;
    }

    const planPath = /^\/api\/storage\/([^/]+)\/mount-plan$/.exec(path);
    if (planPath !== null) {
      await handleMountPlan(ctx, planPath[1]);
      return true;
    }

    const devicePath = /^\/api\/storage\/([^/]+)$/.exec(path);
    if (devicePath === null) {
      // `/api/storage/...` is ours even when the shape is unknown; a 404 here
      // is more honest than letting the parent answer for a typo'd sub-route.
      throw new HttpError(404, "not found");
    }

    await handleDevice(ctx, devicePath[1]);
    return true;
  }

  return false;
}
