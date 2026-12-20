/**
 * The routes and guards that run before the router modules.
 *
 * Health, the scrape endpoint, token minting, the event-stream ticket and the
 * auth-status probe each sit above the blanket guard because they answer a
 * caller who does not yet hold a credential. The origin and token guard then
 * covers every `/api/` route before any router sees the request.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { EVENT_TYPE, appendEvent, effectiveSettings, userVersion } from "@freebootarr/core";
import { callerOf } from "../auth.js";
import { ticketAdmitsStream } from "../events/ticket.js";
import {
  HEADER_CONTENT_LENGTH,
  HEADER_CONTENT_TYPE,
  HttpError,
  requireMethod,
  send,
} from "../http.js";
import { mutationOriginRefusal } from "../origin.js";
import type { AppDeps } from "./composition.js";
import type { MountedHandlers } from "./types.js";

type PublicDeps = Pick<AppDeps, "auth" | "authEnabled" | "eventsTickets" | "tokens">;
type GuardDeps = Pick<AppDeps, "auth" | "authEnabled" | "eventsTickets">;
type PublicHandlers = Pick<MountedHandlers, "metrics" | "tokens" | "eventsTicket" | "authStatus">;

export async function handlePublicRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: PublicDeps,
  handlers: PublicHandlers,
): Promise<boolean> {
  if (path === "/health") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { ok: true, schema: userVersion() });
    return true;
  }

  // The scrape endpoint is mounted before the blanket guard because it carries
  // its own: it is opt-in, and with authentication on it asks the same token
  // authority every `/api` route does.
  if (handlers.metrics(request, response, url, { auth: deps.auth })) return true;

  // Token routes come first and guard themselves per route: the one that mints
  // the first token cannot require a token, so a blanket guard in front of them
  // would make the feature unreachable on a fresh install.
  if (await handlers.tokens(request, response, url, path, method, deps.tokens)) return true;

  // Also before the blanket guard: that guard derives scope from the method, so
  // it would check a ticket mint as `write` and refuse a read-only token the
  // right to stream rows it may already poll. The route guards itself with
  // `read` for the same reason.
  if (
    handlers.eventsTicket(request, response, url, path, method, {
      tickets: deps.eventsTickets,
      auth: deps.auth,
    })
  ) {
    return true;
  }

  // The status route answers before a client knows whether it needs a key, so
  // it sits above the blanket guard exactly like the ticket mint above it. It
  // obeys the same switch and never names a token the caller does not own.
  if (
    handlers.authStatus(request, response, url, path, method, {
      auth: deps.auth,
      enabled: deps.authEnabled,
      tokens: deps.tokens.store,
    })
  ) {
    return true;
  }

  return false;
}

/**
 * Applies the origin and token guard to `/api/` routes.
 *
 * Returns false when the guard already wrote a refusal, so the caller must stop
 * the request; throws the origin refusal through the error boundary.
 */
export function guardApiRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: GuardDeps,
): boolean {
  if (!path.startsWith("/api/")) return true;

  // The guard sits here, above every `/api/` route, and that placement is the
  // whole point. It used to sit further down, next to the router modules, which
  // left every hand-written route — features, settings, decisions, events, logs,
  // plugins, diagnostics — answering without a token even with auth switched on.
  // A guard that covers the routes added after it is not a guard.
  //
  // Only `/api/`: the dashboard is a static shell and must load before anyone
  // can paste a token into it. The guard resolves a fine grant from
  // `ROUTE_SCOPES` (logs, settings, plugins, tokens) and otherwise falls back to
  // this method scope: GET and HEAD read; everything else writes. The fallback
  // is what keeps a token minted before fine scopes existed working.

  // Before the credential check: a cross-site write must be refused whether or
  // not this deployment requires a token, because the token window is the one
  // an attacker would otherwise use. See `origin.ts` for why each check is
  // there and which one the other two back up.
  const refusal = mutationOriginRefusal({
    method,
    host: typeof request.headers.host === "string" ? request.headers.host : null,
    origin: typeof request.headers.origin === "string" ? request.headers.origin : null,
    secFetchSite:
      typeof request.headers["sec-fetch-site"] === "string"
        ? request.headers["sec-fetch-site"]
        : null,
    hasBody:
      Number(request.headers[HEADER_CONTENT_LENGTH] ?? 0) > 0 ||
      request.headers["transfer-encoding"] !== undefined,
    contentType:
      typeof request.headers[HEADER_CONTENT_TYPE] === "string"
        ? request.headers[HEADER_CONTENT_TYPE]
        : null,
    baseUrl: effectiveSettings().general.base_url,
    allowBinary: path === "/api/backup/state/import",
  });
  if (refusal !== null) {
    appendEvent({
      type: EVENT_TYPE.authOriginRefused,
      actor: "core:auth",
      payload: {
        code: refusal.code,
        method,
        path,
        origin: typeof request.headers.origin === "string" ? request.headers.origin : null,
      },
    });
    throw new HttpError(403, refusal.message, { code: refusal.code });
  }

  const scope = method === "GET" || method === "HEAD" ? "read" : "write";
  // One exception, in one place: `GET /api/events/stream` with a valid ticket,
  // because EventSource cannot send an Authorization header. The ticket is
  // spent here, so nothing else can reuse it.
  const streamAdmitted = ticketAdmitsStream(
    deps.eventsTickets,
    url,
    path,
    method,
    deps.authEnabled(),
  );
  if (!streamAdmitted && !deps.auth.guard(request, response, url, scope)) return false;
  return true;
}

export function resolveActor(
  request: IncomingMessage,
  path: string,
  authEnabled: () => boolean,
): string {
  return path.startsWith("/api/") ? callerOf(request, authEnabled).actor : "ui:local";
}
