/**
 * The LAN HTTPS helper for the authenticated browse transports: one capped,
 * bounded request per device answer.
 */

import https from "node:https";

import { CONFIG, tryParseJson } from "@freebootarr/core";
import {
  HEADER_CONTENT_LENGTH,
  HEADER_CONTENT_TYPE,
  JSON_MIME,
} from "../http.js";

export interface HttpsAnswer {
  readonly status: number;
  readonly text: string;
}

/** The response cap and timeout a device answer shares with the rest of the app. */
const BROWSE_MAX_BYTES = CONFIG.http.maxJsonBytes.default;
const BROWSE_TIMEOUT_MS = CONFIG.discovery.timeoutMs.default;

/**
 * One HTTPS answer, capped and bounded.
 *
 * `rejectUnauthorized` is off for this host only: the certificate is not
 * trusted, it is the device the operator named on this LAN. That is not a
 * relaxation of the app's outbound rules — this request is built here for one
 * saved appliance and carries the credential the operator typed for it.
 */
export function httpsAnswer(
  host: string,
  port: number,
  path: string,
  init: {
    readonly method: "GET" | "POST";
    readonly body?: URLSearchParams;
    readonly headers?: Readonly<Record<string, string>>;
  },
): Promise<HttpsAnswer> {
  return new Promise((resolve, reject) => {
    const payload = init.body?.toString();
    const headers: Record<string, string> = {
      accept: JSON_MIME,
      ...(payload === undefined
        ? {}
        : {
            [HEADER_CONTENT_TYPE]: "application/x-www-form-urlencoded",
            [HEADER_CONTENT_LENGTH]: String(Buffer.byteLength(payload)),
          }),
      ...init.headers,
    };
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (answer: HttpsAnswer): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(answer);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      reject(error);
    };
    const request = https.request(
      {
        host,
        port,
        path,
        method: init.method,
        headers,
        rejectUnauthorized: false,
        timeout: BROWSE_TIMEOUT_MS,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let over = false;
        response.on("data", (chunk: Buffer) => {
          if (over) return;
          size += chunk.length;
          if (size > BROWSE_MAX_BYTES) {
            over = true;
            // Drop the chunks already held before the socket is torn down.
            chunks.length = 0;
            request.destroy(new Error("the device answer exceeded the response bound"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          if (over) return;
          finish({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
        // A truncated or reset answer emits close without end; without these
        // listeners the promise would hang forever and hold the request alive.
        response.on("error", fail);
        response.on("close", () => {
          if (!response.complete) {
            fail(new Error("the device closed the connection mid-answer"));
          }
        });
      },
    );
    // The socket timeout is idle time; this wall clock bounds a slow trickle too.
    timer = setTimeout(
      () => request.destroy(new Error("the device did not answer in time")),
      BROWSE_TIMEOUT_MS,
    );
    timer.unref();
    request.on("timeout", () => request.destroy(new Error("the device did not answer in time")));
    request.on("error", fail);
    request.on("close", () => {
      if (!settled) fail(new Error("the device closed the connection before answering"));
    });
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

export function parseJson(text: string): unknown {
  const parsed = tryParseJson(text);
  return parsed.ok ? parsed.value : null;
}
