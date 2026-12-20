/**
 * Plain HTTP: the one unauthenticated GET kept for fingerprinting.
 */

import { readCappedText } from "../http/index.js";
import { failureCode } from "./errors.js";
import type { HttpObservation } from "./observations.js";

const MAX_HTTP_BODY_BYTES = 8_192;

function storageUrl(host: string, port: number, path: string): string {
  const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const suffix = path.length === 0 ? "/" : path.startsWith("/") ? path : `/${path}`;
  return `http://${authority}:${port}${suffix}`;
}

/**
 * A plain HTTP GET with no credential and a manual redirect, keeping the four
 * headers a fingerprint reads. HTTPS pages are not fetched here — the measured
 * Synology API answers on plain 5000, and 443/5001 are certificate reads.
 */
export async function probeStorageHttp(
  host: string,
  port: number,
  path: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<HttpObservation> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(storageUrl(host, port, path), {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { accept: "text/html, application/json;q=0.9, */*;q=0.1" },
    });
    let body = "";
    let bodyReleased = false;
    try {
      signal?.throwIfAborted();
      try {
        body = await readCappedText(response, MAX_HTTP_BODY_BYTES, "storage probe");
      } catch {
        // `readCappedText` releases the reader on every path; the body is done.
        bodyReleased = true;
        signal?.throwIfAborted();
        body = "";
      }
      bodyReleased = true;
      const headers: Record<string, string> = {};
      for (const name of ["server", "location", "content-type", "www-authenticate"]) {
        const value = response.headers.get(name);
        if (value !== null) headers[name] = value;
      }
      return { open: true, status: response.status, body, headers };
    } finally {
      // A caller abort between the headers and the read would otherwise leave
      // the response body unconsumed, holding its socket until the fetch is GC'd.
      if (!bodyReleased) await response.body?.cancel().catch(() => undefined);
    }
  } catch (error) {
    signal?.throwIfAborted();
    return { open: false, failure: failureCode(error) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    signal?.throwIfAborted();
  }
}
