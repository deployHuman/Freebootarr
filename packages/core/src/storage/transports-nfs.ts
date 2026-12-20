/**
 * ONC RPC over UDP: portmapper GETPORT and mountd EXPORT, with the XDR helpers
 * both replies are read through.
 */

import { randomBytes } from "node:crypto";

import type { NfsExport, NfsObservation } from "./observations.js";
import { udpOne } from "./transports-udp.js";

const PORTMAPPER_PORT = 111;
const MOUNTD_PROGRAM = 100_005;
const MOUNTD_VERSION = 3;
const MOUNTD_EXPORT_PROCEDURE = 5;
const PORTMAPPER_PROGRAM = 100_000;
const PORTMAPPER_VERSION = 2;
const PORTMAPPER_GETPORT_PROCEDURE = 3;
const IPPROTO_UDP = 17;
const MAX_XDR_EXPORTS = 256;
const MAX_XDR_GROUPS = 256;
const MAX_XDR_STRING_BYTES = 4_096;

function paddingFor(length: number): number {
  return (4 - (length % 4)) % 4;
}

function readU32At(buffer: Buffer, offset: number): number | null {
  if (offset < 0 || offset + 4 > buffer.length) return null;
  return buffer.readUInt32BE(offset);
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value >>> 0, 0);
  return bytes;
}

/** An RFC 5531 CALL with AUTH_NULL and no verifier, then the procedure's args. */
function encodeRpcCall(
  xid: number,
  program: number,
  version: number,
  procedure: number,
  args: readonly Buffer[],
): Buffer {
  const head = Buffer.alloc(40);
  head.writeUInt32BE(xid >>> 0, 0);
  head.writeUInt32BE(0, 4); // CALL
  head.writeUInt32BE(2, 8); // RPC version
  head.writeUInt32BE(program, 12);
  head.writeUInt32BE(version, 16);
  head.writeUInt32BE(procedure, 20);
  head.writeUInt32BE(0, 24); // credential flavor: AUTH_NULL
  head.writeUInt32BE(0, 28); // credential length
  head.writeUInt32BE(0, 32); // verifier flavor
  head.writeUInt32BE(0, 36); // verifier length
  return Buffer.concat([head, ...args]);
}

/**
 * The body of an accepted RPC reply, or `null` when the peer denied the call,
 * the reply is a call, the verifier runs off the end, or the accept status is
 * anything but SUCCESS. The xid is the caller's business; the decoders are pure
 * and are given the whole reply.
 */
function acceptedReplyBody(buffer: Buffer): Buffer | null {
  if (buffer.length < 8) return null;
  if (readU32At(buffer, 4) !== 1) return null; // must be REPLY
  if (readU32At(buffer, 8) !== 0) return null; // MSG_ACCEPTED
  const verifierLength = readU32At(buffer, 16);
  if (verifierLength === null || verifierLength > buffer.length) return null;
  const bodyStart = 20 + verifierLength + paddingFor(verifierLength);
  if (bodyStart + 4 > buffer.length) return null;
  if (readU32At(buffer, bodyStart) !== 0) return null; // accept_stat SUCCESS
  return buffer.subarray(bodyStart + 4);
}

/** The portmap GETPORT answer: one u32 port; 0 means "not registered". */
export function decodePortmapperReply(buffer: Buffer): number | null {
  try {
    const body = acceptedReplyBody(buffer);
    if (body === null) return null;
    return readU32At(body, 0);
  } catch {
    return null;
  }
}

function readXdrString(buffer: Buffer, offset: number): { value: string; next: number } | null {
  const length = readU32At(buffer, offset);
  if (length === null || length > MAX_XDR_STRING_BYTES) return null;
  const start = offset + 4;
  const end = start + length;
  if (end > buffer.length) return null;
  const next = end + paddingFor(length);
  if (next > buffer.length) return null;
  return { value: buffer.subarray(start, end).toString("utf8"), next };
}

/** An XDR linked list of strings: a presence flag per node, then a terminator. */
function readXdrStringList(
  buffer: Buffer,
  offset: number,
): { values: readonly string[]; next: number } | null {
  const values: string[] = [];
  let cursor = offset;
  for (let count = 0; count <= MAX_XDR_GROUPS; count += 1) {
    const present = readU32At(buffer, cursor);
    if (present === null) return null;
    cursor += 4;
    if (present === 0) return { values, next: cursor };
    const item = readXdrString(buffer, cursor);
    if (item === null) return null;
    values.push(item.value);
    cursor = item.next;
  }
  return null;
}

/**
 * The mountd EXPORT answer: a list of `(dirpath, groups[])` with 4-byte padding.
 * The measured Synology export (`client "*"`) and TrueNAS export
 * (`192.168.77.0/24`) are the fixtures; an unacceptable reply is `null`.
 */
export function decodeNfsExportReply(buffer: Buffer): readonly NfsExport[] | null {
  try {
    const body = acceptedReplyBody(buffer);
    if (body === null) return null;
    const exports: NfsExport[] = [];
    let offset = 0;
    for (let count = 0; count <= MAX_XDR_EXPORTS; count += 1) {
      const present = readU32At(body, offset);
      if (present === null) return null;
      offset += 4;
      if (present === 0) return exports;
      const path = readXdrString(body, offset);
      if (path === null) return null;
      const clients = readXdrStringList(body, path.next);
      if (clients === null) return null;
      exports.push({ path: path.value, clients: clients.values });
      offset = clients.next;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Portmapper GETPORT for mountd, then MOUNTPROC_EXPORT on that port, over UDP.
 *
 * The two halves are named separately in `detail` because they fail differently:
 * no portmapper is "no RPC here", while a portmapper that answers and a mountd
 * that does not is still an open RPC service with an empty export list.
 */
export async function probeNfs(
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<NfsObservation> {
  signal?.throwIfAborted();
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const remaining = (): number => Math.max(0, deadline - Date.now());
  try {
    const portReply = await udpOne(
      host,
      PORTMAPPER_PORT,
      encodeRpcCall(randomBytes(4).readUInt32BE(0), PORTMAPPER_PROGRAM, PORTMAPPER_VERSION, PORTMAPPER_GETPORT_PROCEDURE, [
        u32(MOUNTD_PROGRAM),
        u32(MOUNTD_VERSION),
        u32(IPPROTO_UDP),
        u32(0),
      ]),
      remaining(),
      signal,
    );
    if (portReply.reply === undefined) {
      return {
        open: false,
        failure: portReply.failure ?? "timeout",
        exports: [],
        detail: "portmapper did not answer",
      };
    }
    const port = decodePortmapperReply(portReply.reply);
    if (port === null) {
      return {
        open: false,
        exports: [],
        detail: "portmapper refused the GETPORT call",
      };
    }
    if (port === 0) {
      return {
        open: true,
        exports: [],
        detail: "portmapper answered; mountd is not registered",
      };
    }
    if (port > 0xffff) {
      return {
        open: true,
        exports: [],
        detail: "portmapper answered; mountd's port was not a UDP port",
      };
    }
    const exportReply = await udpOne(
      host,
      port,
      encodeRpcCall(randomBytes(4).readUInt32BE(0), MOUNTD_PROGRAM, MOUNTD_VERSION, MOUNTD_EXPORT_PROCEDURE, []),
      remaining(),
      signal,
    );
    if (exportReply.reply === undefined) {
      return {
        open: true,
        exports: [],
        ...(exportReply.failure === undefined ? {} : { failure: exportReply.failure }),
        detail: "portmapper answered; mountd did not",
      };
    }
    const exports = decodeNfsExportReply(exportReply.reply);
    if (exports === null) {
      return {
        open: true,
        exports: [],
        detail: "portmapper answered; mountd replied unreadable",
      };
    }
    return {
      open: true,
      exports,
      detail: "portmapper and mountd answered",
    };
  } finally {
    signal?.throwIfAborted();
  }
}
