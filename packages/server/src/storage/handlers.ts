/**
 * The storage route handlers. Each handler answers one matched route and keeps
 * the credential used once and never repeated: the browse body is read with
 * `readJson`, handed to the transport and dropped.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import {
  type FsRootCandidate,
  type StorageScanOutcome,
  CONFIG,
  checkVisibleMountAccess,
  detectRuntimeEnvironment,
  effectiveSettings,
  mountAccessDiagnostics,
  mountPlan,
  processIdentity,
  type scanStorageHost,
  type StorageDeviceRecord,
} from "@freebootarr/core";
import {
  BODY_OBJECT_MESSAGE,
  HttpError,
  booleanParam,
  objectBody,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "../http.js";
import { browseDevice } from "./browse.js";
import {
  checkMountAccess,
  checkPath,
  deviceView,
  deviceViews,
  dockerContainerHint,
  storageInventory,
  storageMountTable,
} from "./device-view.js";
import { downloadOf, namedShare, planInput } from "./mount-plan.js";
import type { StorageBrowseAnswer, StorageDeps } from "./types.js";
import {
  bodyInput,
  credentialText,
  deviceId,
  guarded,
  knownDevice,
  requireLive,
} from "./validation.js";

export interface StorageRouteContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly method: string;
  readonly deps: StorageDeps;
  readonly scan: typeof scanStorageHost;
  readonly mounts: () => Promise<readonly FsRootCandidate[]>;
}

export async function handleVisibleMounts(ctx: StorageRouteContext): Promise<void> {
  const entries = await storageMountTable(ctx.deps);
  send(ctx.response, 200, {
    mounts: storageInventory(entries, guarded(() => ctx.deps.store.list()), ctx.deps.configuredFolders?.()),
  });
}

export async function handleMountCheck(ctx: StorageRouteContext): Promise<void> {
  const target = checkPath(ctx.url);
  const timeoutMs = effectiveSettings().setup.folder_timeout_ms;
  const result = await checkVisibleMountAccess(
    await storageMountTable(ctx.deps),
    target,
    timeoutMs,
    ctx.deps.checkMountAccess ?? checkMountAccess,
  );
  send(ctx.response, 200, {
    path: target,
    identity: processIdentity(),
    ...result,
    ...mountAccessDiagnostics(target, timeoutMs, dockerContainerHint()),
  });
}

export async function handleStorageCollection(ctx: StorageRouteContext): Promise<void> {
  const { request, response, url, method, deps, mounts } = ctx;
  if (method === "GET") {
    const includeArchived = booleanParam(url, "includeArchived") === true;
    const devices = guarded(() => deps.store.list({ includeArchived }));
    send(response, 200, { devices: await deviceViews(devices, mounts) });
    return;
  }
  if (method === "POST") {
    const body = bodyInput(await readJson(request, CONFIG.http.maxRequestBytes.default));
    const device = guarded(() => deps.store.save(body));
    send(response, 201, { device: await deviceView(device, mounts) });
    return;
  }
  requireMethod(request, response, ["GET", "POST"]);
}

export async function handleRefresh(ctx: StorageRouteContext, segment: string | undefined): Promise<void> {
  const { request, response, deps, mounts } = ctx;
  if (!requireMethod(request, response, ["POST"])) return;
  const device = knownDevice(deps.store, deviceId(segment));
  requireLive(device);
  const found: StorageScanOutcome = await ctx.scan(device.host);
  const candidate = found.candidates[0];
  const touched = guarded(() =>
    deps.store.touch(device.id, {
      ...(candidate === undefined
        ? {}
        : {
            host: candidate.host,
            protocols: candidate.protocols,
            shares: candidate.shares,
            evidence: candidate.evidence,
            confidence: candidate.confidence,
          }),
      seenAt: new Date().toISOString(),
    }),
  );
  if (touched === null) {
    throw new HttpError(409, `storage device ${device.id} is archived`, {
      deviceId: device.id,
    });
  }
  send(response, 200, { device: await deviceView(touched, mounts), found });
}

export async function handleBrowse(ctx: StorageRouteContext, segment: string | undefined): Promise<void> {
  const { request, response, deps } = ctx;
  if (!requireMethod(request, response, ["POST"])) return;
  const device = knownDevice(deps.store, deviceId(segment));
  requireLive(device);
  if (device.vendor !== "synology" && device.vendor !== "truenas") {
    throw new HttpError(
      400,
      "an authenticated share list is not implemented for this device; the anonymous list already ran",
      { field: "vendor" },
    );
  }
  const body = objectBody(
    await readJson(request, CONFIG.http.maxRequestBytes.default),
    BODY_OBJECT_MESSAGE,
    { field: "body" },
  );
  const username = credentialText(body.username, "username");
  const password = credentialText(body.password, "password");
  const domain = credentialText(body.domain, "domain");
  const apiKey = credentialText(body.apiKey, "apiKey");
  if (device.vendor === "synology") {
    if (username === undefined || username.length === 0) {
      throw new HttpError(400, "username is required for this device", { field: "username" });
    }
    if (password === undefined || password.length === 0) {
      throw new HttpError(400, "password is required for this device", { field: "password" });
    }
  } else if (apiKey === undefined || apiKey.length === 0) {
    throw new HttpError(400, "apiKey is required for this device", { field: "apiKey" });
  }

  const transport = deps.browse ?? browseDevice;
  let answer: StorageBrowseAnswer;
  try {
    answer = await transport({
      device,
      ...(username === undefined ? {} : { username }),
      ...(password === undefined ? {} : { password }),
      ...(domain === undefined ? {} : { domain }),
      ...(apiKey === undefined ? {} : { apiKey }),
    });
  } catch {
    // An error's message can echo a request; the refusal sentence is ours
    // and carries no credential.
    answer = { shares: [], refusal: "the device did not answer the authenticated share list" };
  }
  if (answer.refusal !== undefined) {
    send(response, 200, { shares: [], refusal: answer.refusal });
    return;
  }
  send(response, 200, { shares: answer.shares });
}

export async function handleMountPlan(ctx: StorageRouteContext, segment: string | undefined): Promise<void> {
  const { request, response, url, deps } = ctx;
  if (!requireMethod(request, response, ["GET"])) return;
  const device = knownDevice(deps.store, deviceId(segment));
  const name = queryValue(url, "share");
  if (name === undefined || name.length === 0) {
    throw new HttpError(400, "share is required", { field: "share" });
  }
  const share = namedShare(device, name, url);
  const runtime = await detectRuntimeEnvironment();
  const plan = guarded(() => mountPlan(planInput(device, share, url, runtime, deps.configuredFolders?.())));
  if (plan.refusals.length > 0) {
    // The contract is a body of `refusals`, not the generic error envelope:
    // the wizard renders the sentences field by field.
    send(response, 400, { refusals: plan.refusals });
    return;
  }
  if (downloadOf(request, url, plan, response)) return;
  send(response, 200, { plan });
}

export async function handleDevice(ctx: StorageRouteContext, segment: string | undefined): Promise<void> {
  const { request, response, method, deps, mounts } = ctx;
  const id = deviceId(segment);
  if (method === "GET") {
    send(response, 200, { device: await deviceView(knownDevice(deps.store, id), mounts) });
    return;
  }
  if (method === "DELETE") {
    const device: StorageDeviceRecord = guarded(() => deps.store.archive(id));
    send(response, 200, { device: await deviceView(device, mounts) });
    return;
  }
  requireMethod(request, response, ["GET", "DELETE"]);
}
