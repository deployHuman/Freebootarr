/**
 * TLS certificate read: the one relaxed-verification probe and the DN
 * flattening that turns node's certificate object into a one-line name.
 *
 * **TLS verification is relaxed in exactly one place — `probeTlsCertificate`.**
 * It reads the peer certificate as evidence, never as trust: the connection
 * sends no credential, reads no file and carries no application traffic, and the
 * certificate names the vendor. A later provider connection keeps the shared
 * HTTP client's TLS rules; nothing here changes them.
 */

import { isIP } from "node:net";
import { connect as connectTls } from "node:tls";

import { abortReason, failureCode } from "./errors.js";
import type { TlsObservation } from "./observations.js";

interface DistinguishedNameEntry {
  readonly key: string;
  readonly value: string;
}

/** CN first, then the rest of the usual order, then anything a stranger sent. */
const DN_KEY_ORDER: readonly string[] = [
  "CN",
  "O",
  "OU",
  "L",
  "ST",
  "C",
  "serialNumber",
  "emailAddress",
];

function flattenDnValue(value: unknown): string | undefined {
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => flattenDnValue(item))
      .filter((item): item is string => item !== undefined);
    return parts.length === 0 ? undefined : parts.join("; ");
  }
  // A nested object is not a DN value; dropping it keeps a stranger's structure
  // out of a one-line string.
  return undefined;
}

function formatDistinguishedName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const entries: DistinguishedNameEntry[] = [];
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const flattened = flattenDnValue(raw);
    if (flattened !== undefined) entries.push({ key, value: flattened });
  }
  if (entries.length === 0) return undefined;
  const rank = (key: string): number => {
    const index = DN_KEY_ORDER.indexOf(key);
    return index === -1 ? DN_KEY_ORDER.length : index;
  };
  entries.sort((left, right) => rank(left.key) - rank(right.key) || left.key.localeCompare(right.key));
  return entries
    .map((entry) => `${entry.key}=${entry.value}`)
    .join(", ")
    .slice(0, 512);
}

function certificateField(source: unknown, key: "subject" | "issuer"): unknown {
  if (typeof source !== "object" || source === null || !(key in source)) return undefined;
  return (source as Record<string, unknown>)[key];
}

/**
 * One-line names from node's certificate objects.
 *
 * Never throws: `getPeerCertificate()` hands over whatever the stranger sent,
 * including arrays, numbers and nested objects, and a scan must lose the name,
 * not the host.
 */
export function decodeTlsNames(cert: {
  subject?: unknown;
  issuer?: unknown;
}): { subject?: string; issuer?: string } {
  try {
    const subject = formatDistinguishedName(certificateField(cert, "subject"));
    const issuer = formatDistinguishedName(certificateField(cert, "issuer"));
    return {
      ...(subject === undefined ? {} : { subject }),
      ...(issuer === undefined ? {} : { issuer }),
    };
  } catch {
    return {};
  }
}

/**
 * Connect, read the peer certificate, close.
 *
 * The TLS handshake is the whole exchange: no HTTP request follows, so no
 * credential and no file ever reaches the host. `rejectUnauthorized: false` is
 * what lets a default self-signed appliance certificate be read; it is evidence
 * only, and the shared client's trust rules still govern every later provider
 * connection.
 */
export async function probeTlsCertificate(
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TlsObservation> {
  signal?.throwIfAborted();
  try {
    return await new Promise<TlsObservation>((resolve, reject) => {
      let settled = false;
      // Node refuses an IP address as a TLS ServerName, and the scan's hosts are
      // addresses. SNI is only meaningful for a DNS name; the peer certificate
      // is read either way, so the name is set only when there is one.
      const servername = isIP(host) === 0 ? { servername: host } : {};
      let socket: ReturnType<typeof connectTls> | null = null;
      const finish = (observation: TlsObservation): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        socket?.destroy();
        resolve(observation);
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        socket?.destroy();
        reject(abortReason(signal));
      };
      try {
        socket = connectTls({
          host,
          port,
          rejectUnauthorized: false,
          ...servername,
        });
      } catch (error) {
        finish({ open: false, failure: failureCode(error) });
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      socket.setTimeout(timeoutMs, () => finish({ open: false, failure: "timeout" }));
      socket.once("secureConnect", () => {
        let certificate: unknown = {};
        try {
          certificate = socket?.getPeerCertificate();
        } catch {
          certificate = {};
        }
        const names =
          typeof certificate === "object" && certificate !== null
            ? decodeTlsNames(certificate)
            : {};
        finish({ open: true, ...names });
      });
      socket.once("error", (error: Error) => finish({ open: false, failure: failureCode(error) }));
      socket.once("close", () => finish({ open: false, failure: "closed" }));
    });
  } finally {
    signal?.throwIfAborted();
  }
}
