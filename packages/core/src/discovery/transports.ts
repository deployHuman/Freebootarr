/**
 * The two transports a probe speaks.
 *
 * HTTP with `fetch` (GET or a JSON POST) and a raw SCGI socket for rTorrent's
 * XML-RPC. Both are bounded by the configured timeout and the same body prefix,
 * both never throw for a host answer, and both reject only on the caller's abort
 * — a timeout is an observation, a cancellation is nobody waiting.
 */

import { createConnection } from "node:net";

import { CONFIG } from "../config/index.js";
import { readCappedText } from "../http/index.js";
import type { PortState } from "./backends/types.js";
import { BODY_PREFIX_BYTES } from "./types.js";
import type { ProbeObservation } from "./types.js";

/**
 * What the sweep needs from outside, so a test can supply it.
 *
 * Both transports take the caller's signal as a trailing argument. A caller
 * abort is a rejection, not an observation: a timeout is "the host did not
 * answer", while a cancel is "nobody is waiting for the answer any more".
 */
export interface ScanOperations {
  /** One HTTP probe. Resolves `{open:false}` rather than throwing. */
  probeHttp?(
    this: void,
    url: string,
    timeoutMs: number,
    signal?: AbortSignal,
    request?: { readonly method: "GET" | "POST"; readonly body?: string },
  ): Promise<ProbeObservation>;
  /** One SCGI exchange. Resolves `{open:false}` rather than throwing. */
  probeScgi?(
    this: void,
    host: string,
    port: number,
    body: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<ProbeObservation>;
  /**
   * One TCP connect, for liveness and the built-in port backend. This is the
   * same primitive the gateway probe uses; a test supplies it so no socket is
   * opened.
   */
  probeConnect?(
    this: void,
    host: string,
    port: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<PortState>;
}

/** A socket error's code, so "refused" and "reset" stay different words. */
function failureCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return "unreachable";
}

/**
 * One HTTP probe. The per-probe timer and the caller's signal share the request
 * controller, but only the caller's abort is a rejection: a timer that fires is
 * still the `timeout` observation a scan reports.
 */
export const defaultProbeHttp = async (
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  request: { readonly method: "GET" | "POST"; readonly body?: string } = { method: "GET" },
): Promise<ProbeObservation> => {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: request.method,
      redirect: "manual",
      signal: controller.signal,
      headers: {
        accept: "application/json, text/html;q=0.9, */*;q=0.1",
        ...(request.body === undefined
          ? {}
          : { "content-type": "application/json; charset=utf-8" }),
      },
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    // A prefix, not the body: the shared reader cancels the stream at the cap
    // instead of allocating whatever a stranger decides to send. The label
    // carries no URL, because a probe path may hold a query string.
    const text = await readCappedText(response, BODY_PREFIX_BYTES, "discovery probe");
    const headers: Record<string, string> = {};
    for (const name of [
      "server",
      "x-transmission-session-id",
      "www-authenticate",
      "content-type",
      "location",
    ]) {
      const value = response.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    return { open: true, status: response.status, body: text, headers };
  } catch (error) {
    // The controller aborts for two different reasons. A caller abort must not
    // be reported as a timeout; the scan is ending, not the host answering.
    signal?.throwIfAborted();
    const code =
      typeof error === "object" && error !== null && "name" in error
        ? String((error as { name?: unknown }).name)
        : "";
    return { open: false, failure: code === "AbortError" ? "timeout" : "unreachable" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
};

/**
 * Frame an SCGI request.
 *
 * The protocol (python.ca/scgi/protocol.txt, §3) is a netstring of NUL-separated
 * name/value pairs — `CONTENT_LENGTH` first and `SCGI=1` mandatory — then `,`
 * and the body. The length prefix counts **the pairs only**, not the body, and
 * the body's length is the `CONTENT_LENGTH` header's job.
 *
 * The four headers are the minimum rTorrent's server accepts; the request method
 * and content type are what make the body parse as XML-RPC rather than a form.
 */
export function scgiRequest(body: string): Buffer {
  const bodyBytes = Buffer.from(body, "utf8");
  const headers: readonly (readonly [string, string])[] = [
    ["CONTENT_LENGTH", String(bodyBytes.length)],
    ["SCGI", "1"],
    ["REQUEST_METHOD", "POST"],
    ["CONTENT_TYPE", "text/xml"],
  ];
  const pairsText = headers.map(([name, value]) => `${name}\0${value}\0`).join("");
  const pairs = Buffer.from(pairsText, "utf8");
  return Buffer.concat([
    Buffer.from(`${pairs.length}:`, "ascii"),
    pairs,
    Buffer.from(",", "ascii"),
    bodyBytes,
  ]);
}

/**
 * One SCGI exchange: connect, send the framed XML-RPC call, read a bounded reply.
 *
 * Bounded in both directions on purpose. The request is a fixed method call; the
 * reply is capped at `CONFIG.http.maxJsonBytes` — the same bound the shared HTTP
 * client puts on a JSON document — and the socket is given the configured
 * discovery timeout. A reply that never closes is cut off by the same timer that
 * bounds a silent host.
 *
 * **Never throws.** A refused connection, a half-open socket, a garbage reply and
 * an oversized one are all `{open:false}` or an unidentified body; none of them
 * is an exception a scan has to catch. The one rejection is the caller's own
 * abort — the sweep must be able to say "stopped" instead of inventing a host
 * answer — and it destroys the socket before it rejects.
 */
export function probeScgi(
  host: string,
  port: number,
  body: string,
  timeoutMs: number = CONFIG.discovery.timeoutMs.default,
  signal?: AbortSignal,
): Promise<ProbeObservation> {
  const maxBytes = CONFIG.http.maxJsonBytes.default;
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let text = "";
    let received = 0;
    let settled = false;
    const socket = (() => {
      try {
        return createConnection({ host, port });
      } catch {
        return null;
      }
    })();
    if (socket === null) {
      resolve({ open: false, failure: "unreachable" });
      return;
    }

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const reason: unknown = signal?.reason;
      reject(reason instanceof Error ? reason : new DOMException("This operation was aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (observation: ProbeObservation): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(observation);
    };
    // An SCGI response is a CGI response: headers, a blank line, then the body.
    // The probe sees the body, as it would from the HTTP transport; a reply with
    // no blank line is kept whole, because then it is a stranger's garbage, not
    // a document whose headers we can recognise.
    const captured = (): string => {
      const split = /\r?\n\r?\n/.exec(text);
      return (split === null ? text : text.slice(split.index + split[0].length)).slice(
        0,
        BODY_PREFIX_BYTES,
      );
    };
    const answer = (): ProbeObservation =>
      received > 0 ? { open: true, body: captured() } : { open: false, failure: "closed" };

    socket.setTimeout(timeoutMs, () => {
      finish(
        received > 0
          ? { open: true, body: captured(), failure: "timeout" }
          : { open: false, failure: "timeout" },
      );
    });
    socket.on("connect", () => {
      socket.write(scgiRequest(body));
    });
    socket.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > maxBytes) {
        finish({ open: true, body: captured(), failure: "body-over-cap" });
        return;
      }
      text += chunk.toString("utf8");
      // A complete XML-RPC answer is the end, whether or not the peer closes:
      // a server that keeps the connection open must not cost the timeout.
      if (text.includes("</methodResponse>")) {
        finish({ open: true, body: captured() });
      }
    });
    socket.on("end", () => finish(answer()));
    socket.on("close", () => finish(answer()));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      finish(
        received > 0
          ? { open: true, body: captured(), failure: failureCode(error) }
          : { open: false, failure: failureCode(error) },
      );
    });
  });
}
