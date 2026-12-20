/**
 * Provider routes.
 *
 * A router module, like `wanted.ts`: `handleProviders` returns
 * true when it handled the request and false otherwise, so `app.ts` mounts it
 * with a few lines and this file knows nothing else about the HTTP surface.
 *
 * The registry is a **port**, not an import. This module imports only the
 * core's error formatter, not the registry: it translates HTTP into calls on a
 * backend that `app.ts` supplies (a `ProviderService`), which keeps the route
 * testable with a stub and keeps the dependency pointing one way. The backend's
 * refusals are recognised by their stable `code` — the registry's error classes
 * all carry one — and mapped to a status here.
 *
 * Two rules hold on every path:
 *
 * - **A secret is never echoed.** Reads carry masks computed at write time; a
 *   test result carries a scrubbed message; a request body's secret is handed
 *   to the core and never serialised back.
 * - **A secret never reaches a URL, an error message or a log.** The router
 *   logs nothing, reads bodies only through `readJson`, and the error envelope
 *   it returns is the core's own message, which names a field rather than a
 *   value.
 *
 * Delete is an archive: a decision, a grab or an event that names a provider id
 * must keep resolving, so the row survives as a tombstone with its secret gone.
 * There is no unpurge request; removing the row would orphan history.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { messageOf } from "@freebootarr/core";
import {
  BODY_OBJECT_MESSAGE,
  HttpError,
  booleanParam,
  isRecord,
  objectBody,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "./http.js";

const KINDS = ["download-client", "site"] as const;
type ProviderKind = (typeof KINDS)[number];

/**
 * What the router needs. `ProviderService` satisfies it structurally; a test
 * passes an object literal.
 */
export interface ProviderBackend {
  list(filter: { kind?: ProviderKind | undefined; includeArchived?: boolean | undefined }): unknown;
  get(id: string): unknown;
  create(input: unknown): unknown;
  update(id: string, input: unknown): unknown;
  setEnabled(id: string, enabled: boolean): unknown;
  archive(id: string): unknown;
  test(id: string): Promise<unknown>;
  implementations(kind?: ProviderKind): unknown;
}

export interface ProviderDeps {
  readonly backend: ProviderBackend;
}

function kindParam(url: URL): ProviderKind | undefined {
  const raw = queryValue(url, "kind");
  if (raw === undefined) return undefined;
  const match = KINDS.find((kind) => kind === raw);
  if (match === undefined) {
    throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`, { field: "kind" });
  }
  return match;
}

export function providerId(segment: string | undefined): string {
  if (segment === undefined || segment.length === 0) {
    throw new HttpError(400, "a provider id is required", { field: "id" });
  }
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "the provider id is not valid percent-encoding", { field: "id" });
  }
  if (id.length === 0) throw new HttpError(400, "a provider id is required", { field: "id" });
  return id;
}

/**
 * The one mapping from a registry refusal to an HTTP answer.
 *
 * `validation` keeps the per-field details, because the whole point of the
 * refusal is that a form can highlight the input. The other codes are the
 * category; the message is the registry's, which never contains a value.
 */
export function providerFailure(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof TypeError || error instanceof RangeError) {
    return new HttpError(400, error.message);
  }

  const code = isRecord(error) && typeof error.code === "string" ? error.code : null;
  const details = isRecord(error) && isRecord(error.details) ? error.details : undefined;
  const message = messageOf(error);

  switch (code) {
    case "validation":
      return new HttpError(400, message, details);
    case "duplicate":
    case "archived":
    case "unavailable-implementation":
      return new HttpError(409, message, details);
    case "not-found":
      return new HttpError(404, message, details);
    case "invalid-config":
      return new HttpError(400, message, details);
    case "secret-unreadable":
      // 422: the request is well formed and the row exists, but it cannot be
      // used until the operator re-enters the secret.
      return new HttpError(422, message, details);
    default:
      return new HttpError(500, "internal error");
  }
}

function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw providerFailure(error);
  }
}

export async function handleProviders(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: ProviderDeps,
): Promise<boolean> {
  const { backend } = deps;

  if (path === "/api/providers/implementations") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const implementations = guarded(() => backend.implementations(kindParam(url)));
    send(response, 200, { implementations });
    return true;
  }

  if (path === "/api/providers") {
    if (method === "GET") {
      const kind = kindParam(url);
      const includeArchived = booleanParam(url, "includeArchived") === true;
      const providers = guarded(() => backend.list({ kind, includeArchived }));
      send(response, 200, {
        providers,
        count: Array.isArray(providers) ? providers.length : 0,
      });
      return true;
    }

    if (method === "POST") {
      const body = objectBody(await readJson(request), BODY_OBJECT_MESSAGE, { field: "body" });
      const provider = guarded(() => backend.create(body));
      send(response, 201, { provider });
      return true;
    }

    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const actionPath = /^\/api\/providers\/([^/]+)\/(enable|disable|test)$/.exec(path);
  if (actionPath !== null) {
    const id = providerId(actionPath[1]);

    if (actionPath[2] === "test") {
      if (!requireMethod(request, response, ["POST"])) return true;
      const result = await backend.test(id);
      if (isRecord(result) && result.code === "not-found") {
        throw new HttpError(404, messageOf(result.message));
      }
      send(response, 200, { result });
      return true;
    }

    if (!requireMethod(request, response, ["POST"])) return true;
    const provider = guarded(() => backend.setEnabled(id, actionPath[2] === "enable"));
    send(response, 200, { provider });
    return true;
  }

  const providerPath = /^\/api\/providers\/([^/]+)$/.exec(path);
  if (providerPath === null) {
    // `/api/providers/...` is ours even when the shape is unknown; a 404 here
    // is more honest than letting the parent answer for a typo'd sub-route.
    if (path.startsWith("/api/providers/")) {
      throw new HttpError(404, "not found");
    }
    return false;
  }

  const id = providerId(providerPath[1]);

  if (method === "GET") {
    const provider = guarded(() => backend.get(id));
    if (provider === null) throw new HttpError(404, `provider ${id} does not exist`, { providerId: id });
    send(response, 200, { provider });
    return true;
  }

  if (method === "PATCH") {
    const body = objectBody(await readJson(request), BODY_OBJECT_MESSAGE, { field: "body" });
    const provider = guarded(() => backend.update(id, body));
    send(response, 200, { provider });
    return true;
  }

  if (method === "DELETE") {
    const provider = guarded(() => backend.archive(id));
    send(response, 200, { archived: true, provider });
    return true;
  }

  requireMethod(request, response, ["GET", "PATCH", "DELETE"]);
  return true;
}
