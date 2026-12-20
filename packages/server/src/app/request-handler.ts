/**
 * The outermost middleware: the access line and the error-to-response boundary.
 *
 * Every thrown value becomes a JSON error envelope here, and the access line is
 * written once per request whether it finished or the client hung up.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { messageOf, type Logger } from "@freebootarr/core";
import { HttpError, isRecord, send } from "../http.js";
import type { Handler } from "./types.js";

export function createRequestHandler(
  log: ((line: string) => void) | undefined,
  logger: Logger,
  serve: Handler,
): Handler {
  return (request: IncomingMessage, response: ServerResponse) => {
    // `url.pathname` only: a query string can carry a key, and the access line
    // records that a request happened, not what it asked for.
    let path = "/";
    try {
      path = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      // Keep the default; a malformed target still gets its access line.
    }
    const method = request.method ?? "GET";
    const startedAt = Date.now();

    let recorded = false;
    const access = (): void => {
      if (recorded) return;
      recorded = true;
      logger.info("request served", {
        method,
        path,
        status: response.statusCode,
        ms: Date.now() - startedAt,
      });
    };
    // `finish` is the normal end; `close` covers a client that hung up first,
    // and the flag keeps one request from producing two lines.
    response.once("finish", access);
    response.once("close", access);

    return serve(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) {
        // A route may name the verbs in `details.allow` instead of writing the
        // 405 itself; the caller still gets the header the contract promises.
        if (isRecord(error.details) && typeof error.details.allow === "string") {
          response.setHeader("allow", error.details.allow);
        }
        send(response, error.status, {
          error: {
            message: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
          },
        });
        return;
      }
      if (error instanceof TypeError || error instanceof RangeError) {
        send(response, 400, { error: { message: error.message } });
        return;
      }
      log?.(
        error instanceof Error ? (error.stack ?? error.message) : messageOf(error),
      );
      send(response, 500, { error: { message: "internal error" } });
    });
  };
}
