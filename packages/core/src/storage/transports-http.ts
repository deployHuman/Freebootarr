/**
 * Plain HTTP: the one unauthenticated GET kept for fingerprinting.
 */

import { boundedProbeHttp } from "../http/index.js";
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
  return boundedProbeHttp({
    url: storageUrl(host, port, path),
    method: "GET",
    timeoutMs,
    headers: { accept: "text/html, application/json;q=0.9, */*;q=0.1" },
    maxBytes: MAX_HTTP_BODY_BYTES,
    label: "storage probe",
    captureHeaders: ["server", "location", "content-type", "www-authenticate"],
    bodyReadFailure: "empty-body",
    classifyFailure: failureCode,
    signal,
  });
}
