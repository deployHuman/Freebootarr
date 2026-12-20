/**
 * SMB2 NEGOTIATE: the NetBIOS-framed request, the response decoder and the TCP
 * probe to port 445.
 */

import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";

import { abortReason, failureCode } from "./errors.js";
import type { SmbNegotiateObservation } from "./observations.js";

const SMB_PORT = 445;
const MAX_TCP_REPLY_BYTES = 8_192;

export interface Smb2Negotiate {
  readonly dialect: string;
  readonly serverGuid: string;
  readonly securityMode: number;
}

const SMB2_MAGIC = Buffer.from([0xfe, 0x53, 0x4d, 0x42]);
const SMB2_DIALECTS: ReadonlyMap<number, string> = new Map<number, string>([
  [0x0202, "2.0.2"],
  [0x0210, "2.1"],
  [0x0300, "3.0"],
  [0x0302, "3.0.2"],
  [0x0311, "3.1.1"],
]);
/**
 * The dialects the probe offers. SMB 3.1.1 is deliberately absent: a client that
 * names it must also send a negotiate context list (preauth integrity,
 * encryption, compression), and offering 3.1.1 without one is answered
 * `STATUS_INVALID_PARAMETER` — measured against both NAS appliances on the
 * owner's network, 2026-12-07. A fingerprint needs the dialect and the server
 * GUID, and 3.0.2 supplies both; the decoder still reads 3.1.1 when a server
 * answers it.
 */
const SMB2_DIALECT_VALUES: readonly number[] = [0x0202, 0x0210, 0x0300, 0x0302];

function formatGuid(bytes: Buffer): string {
  const head = (value: number, width: number): string =>
    value.toString(16).padStart(width, "0");
  return [
    head(bytes.readUInt32LE(0), 8),
    head(bytes.readUInt16LE(4), 4),
    head(bytes.readUInt16LE(6), 4),
    bytes.subarray(8, 10).toString("hex"),
    bytes.subarray(10, 16).toString("hex"),
  ].join("-");
}

/**
 * A NEGOTIATE response: magic, command 0, then the body's SecurityMode at 2,
 * DialectRevision at 4 and ServerGuid at 8 (MS-SMB2 2.2.4; the four fields
 * before the GUID are 2 bytes each). A known dialect becomes its SMB name, an
 * unknown revision stays `"unknown"`, and anything that is not a response
 * returns `null`.
 */
export function decodeSmb2Negotiate(buffer: Buffer): Smb2Negotiate | null {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length < 64 + 24) return null;
    if (!buffer.subarray(0, 4).equals(SMB2_MAGIC)) return null;
    if (buffer.readUInt16LE(12) !== 0) return null; // command NEGOTIATE
    const body = 64;
    const structureSize = buffer.readUInt16LE(body);
    // A NEGOTIATE request's StructureSize is 36; the response's is 65, so a
    // smaller value is not a response this decoder should read.
    if (structureSize < 64) return null;
    const securityMode = buffer.readUInt16LE(body + 2);
    const dialectRevision = buffer.readUInt16LE(body + 4);
    return {
      dialect: SMB2_DIALECTS.get(dialectRevision) ?? "unknown",
      serverGuid: formatGuid(buffer.subarray(body + 8, body + 24)),
      securityMode,
    };
  } catch {
    return null;
  }
}

/** The four dialects the plan negotiates, framed in a NetBIOS session service header. */
function smb2NegotiateRequest(): Buffer {
  const header = Buffer.alloc(64);
  SMB2_MAGIC.copy(header, 0);
  header.writeUInt16LE(64, 4); // StructureSize
  header.writeUInt16LE(1, 6); // CreditCharge
  header.writeUInt32LE(0, 8); // Status
  header.writeUInt16LE(0, 12); // Command NEGOTIATE
  header.writeUInt16LE(1, 14); // CreditRequest
  header.writeUInt32LE(0, 16); // Flags
  header.writeUInt32LE(0, 20); // NextCommand
  header.writeBigUInt64LE(0n, 24); // MessageId
  header.writeUInt32LE(0, 32); // ProcessId
  header.writeUInt32LE(0, 36); // TreeId
  header.writeBigUInt64LE(0n, 40); // SessionId
  const body = Buffer.alloc(36 + SMB2_DIALECT_VALUES.length * 2);
  body.writeUInt16LE(36, 0); // StructureSize
  body.writeUInt16LE(SMB2_DIALECT_VALUES.length, 2); // DialectCount
  body.writeUInt16LE(0x0001, 4); // SecurityMode: signing enabled
  body.writeUInt32LE(0, 8); // Capabilities
  randomBytes(16).copy(body, 12); // ClientGuid
  body.writeBigUInt64LE(0n, 28); // ClientStartTime
  SMB2_DIALECT_VALUES.forEach((dialect, index) => {
    body.writeUInt16LE(dialect, 36 + index * 2);
  });
  const message = Buffer.concat([header, body]);
  const frame = Buffer.alloc(4 + message.length);
  frame.writeUInt32BE(message.length, 0);
  message.copy(frame, 4);
  return frame;
}

/** The SMB2 message inside one NetBIOS session service frame, or `null`. */
function readNbssFrame(buffer: Buffer): Buffer | null {
  if (buffer.length < 4) return null;
  const length = buffer.readUInt32BE(0) & 0x00ffffff;
  if (length === 0 || length > MAX_TCP_REPLY_BYTES) return null;
  if (buffer.length < 4 + length) return null;
  return buffer.subarray(4, 4 + length);
}

/** TCP 445, one NEGOTIATE, decode the reply. A TCP refusal is `{open:false}`. */
export async function probeSmbNegotiate(
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
  /** Test-only override; the scan always uses 445. */
  port: number = SMB_PORT,
): Promise<SmbNegotiateObservation> {
  signal?.throwIfAborted();
  try {
    return await new Promise<SmbNegotiateObservation>((resolve, reject) => {
      let settled = false;
      let connected = false;
      let received = Buffer.alloc(0);
      let socket: ReturnType<typeof createConnection> | null = null;
      const finish = (observation: SmbNegotiateObservation): void => {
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
      const failed = (failure: string): SmbNegotiateObservation => ({
        open: connected,
        failure,
        ...(connected ? { detail: "connected, but no SMB2 NEGOTIATE answer" } : {}),
      });

      try {
        socket = createConnection({ host, port });
      } catch (error) {
        finish({ open: false, failure: failureCode(error) });
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      socket.setTimeout(timeoutMs, () => finish(failed("timeout")));
      socket.once("connect", () => {
        if (settled) return;
        connected = true;
        socket.write(smb2NegotiateRequest());
      });
      socket.on("data", (chunk: Buffer) => {
        if (settled) return;
        received = Buffer.concat([received, chunk]);
        if (received.length < 4) return;
        const declared = received.readUInt32BE(0) & 0x00ffffff;
        if (declared > MAX_TCP_REPLY_BYTES) {
          finish(failed("body-over-cap"));
          return;
        }
        const frame = readNbssFrame(received);
        if (frame === null) return;
        const negotiate = decodeSmb2Negotiate(frame);
        finish(
          negotiate === null
            ? { open: true, detail: "connected, but the reply was not an SMB2 NEGOTIATE response" }
            : { open: true, dialect: negotiate.dialect, serverGuid: negotiate.serverGuid },
        );
      });
      socket.once("error", (error: Error) => finish(failed(failureCode(error))));
      socket.once("end", () => finish(failed("closed")));
      socket.once("close", () => finish(failed("closed")));
    });
  } finally {
    signal?.throwIfAborted();
  }
}
