/**
 * Remaining route group: notifications, media, import, held files, recovery,
 * event cleanup and definitions.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { MountedHandlers } from "./types.js";

type MiscHandlers = Pick<
  MountedHandlers,
  | "notifications"
  | "media"
  | "importRoutes"
  | "held"
  | "recovery"
  | "eventCleanup"
  | "definitions"
>;

export async function handleMiscRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  actor: string,
  handlers: MiscHandlers,
): Promise<boolean> {
  if (await handlers.notifications(request, response, url, path, method)) return true;
  if (await handlers.media(request, response, url, path, method)) return true;
  if (await handlers.importRoutes(request, response, url, path, method, { actor })) return true;
  if (await handlers.held(request, response, url, path, method)) return true;
  if (await handlers.recovery(request, response, url, path, method, actor)) return true;
  if (await handlers.eventCleanup(request, response, url, path, method, actor)) return true;
  if (await handlers.definitions(request, response, url, path, method)) return true;

  return false;
}
