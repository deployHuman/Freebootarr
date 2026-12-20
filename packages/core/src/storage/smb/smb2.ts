/**
 * SMB2 framing and the message bodies this client sends: NEGOTIATE,
 * SESSION_SETUP, TREE_CONNECT, CREATE, CLOSE, READ and WRITE, plus the reply
 * decoder. No credential is ever placed in a frame here.
 */

import { randomBytes } from "node:crypto";

export const SMB2_HEADER_BYTES = 64;
const SMB2_MAGIC = Buffer.from([0xfe, 0x53, 0x4d, 0x42]);
const SMB2_FLAGS_SERVER_TO_REDIR = 0x00000001;
export const SMB2_STATUS_SUCCESS = 0x00000000;
export const SMB2_STATUS_PENDING = 0x00000103;
export const SMB2_STATUS_MORE_PROCESSING_REQUIRED = 0xc0000016;
export const SMB2_NEGOTIATE_SIGNING_REQUIRED = 0x0002;
export const SMB2_COMMAND_NEGOTIATE = 0;
export const SMB2_COMMAND_SESSION_SETUP = 1;
export const SMB2_COMMAND_TREE_CONNECT = 3;
export const SMB2_COMMAND_CREATE = 5;
export const SMB2_COMMAND_CLOSE = 6;
export const SMB2_COMMAND_READ = 8;
export const SMB2_COMMAND_WRITE = 9;
/**
 * The dialects offered. 3.1.1 is deliberately absent for the reason the
 * negotiate probe documents: offering it without a negotiate context list is
 * answered `STATUS_INVALID_PARAMETER`, measured against both appliances.
 */
export const SMB2_DIALECT_VALUES: readonly number[] = [0x0202, 0x0210, 0x0300, 0x0302];

const SMB2_CREATE_OPTIONS_NON_DIRECTORY = 0x00000040;
const SMB2_IMPERSONATION = 0x00000002;
const SMB2_FILE_SHARE_READ_WRITE = 0x00000003;
const SMB2_FILE_OPEN = 0x00000001;
/** Read and write data on a pipe, read attributes, read control, synchronize. */
const SMB2_PIPE_ACCESS = 0x0002019f;
const SMB2_FILE_ATTRIBUTE_NORMAL = 0x00000080;

/* -------------------------------------------------------------------------- */
/* SMB2 messages                                                               */
/* -------------------------------------------------------------------------- */

export interface Smb2Response {
  readonly command: number;
  readonly status: number;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly body: Buffer;
}

/** One request with a zeroed signature: this client never signs a message. */
export function smb2Frame(
  command: number,
  messageId: bigint,
  sessionId: bigint,
  treeId: number,
  body: Buffer,
): Buffer {
  const message = Buffer.alloc(SMB2_HEADER_BYTES + body.length);
  SMB2_MAGIC.copy(message, 0);
  message.writeUInt16LE(SMB2_HEADER_BYTES, 4); // StructureSize
  message.writeUInt16LE(1, 6); // CreditCharge
  message.writeUInt16LE(command, 12);
  message.writeUInt16LE(1, 14); // CreditRequest
  message.writeBigUInt64LE(messageId, 24);
  message.writeUInt32LE(treeId, 36);
  message.writeBigUInt64LE(sessionId, 40);
  body.copy(message, SMB2_HEADER_BYTES);
  // The high byte of the NetBIOS session service header is zero: one message.
  const framed = Buffer.alloc(4 + message.length);
  framed.writeUInt32BE(message.length, 0);
  message.copy(framed, 4);
  return framed;
}

export function decodeSmb2Response(frame: Buffer): Smb2Response | null {
  if (!Buffer.isBuffer(frame) || frame.length < SMB2_HEADER_BYTES) return null;
  if (!frame.subarray(0, 4).equals(SMB2_MAGIC)) return null;
  if (frame.readUInt16LE(4) !== SMB2_HEADER_BYTES) return null;
  if ((frame.readUInt32LE(16) & SMB2_FLAGS_SERVER_TO_REDIR) === 0) return null;
  if (frame.readUInt32LE(20) !== 0) return null; // a compound reply is not asked for
  return {
    command: frame.readUInt16LE(12),
    status: frame.readUInt32LE(8),
    sessionId: frame.readBigUInt64LE(40),
    treeId: frame.readUInt32LE(36),
    body: frame.subarray(SMB2_HEADER_BYTES),
  };
}

export function negotiateBody(): Buffer {
  const body = Buffer.alloc(36 + SMB2_DIALECT_VALUES.length * 2);
  body.writeUInt16LE(36, 0); // StructureSize
  body.writeUInt16LE(SMB2_DIALECT_VALUES.length, 2); // DialectCount
  body.writeUInt16LE(0x0001, 4); // SecurityMode: signing enabled, not required
  randomBytes(16).copy(body, 12); // ClientGuid
  SMB2_DIALECT_VALUES.forEach((dialect, index) => {
    body.writeUInt16LE(dialect, 36 + index * 2);
  });
  return body;
}

export function sessionSetupBody(securityBuffer: Buffer): Buffer {
  const body = Buffer.alloc(24 + securityBuffer.length);
  body.writeUInt16LE(25, 0); // StructureSize
  body.writeUInt16LE(0x0001, 4); // SecurityMode: signing enabled
  body.writeUInt16LE(24 + SMB2_HEADER_BYTES, 12); // SecurityBufferOffset
  body.writeUInt16LE(securityBuffer.length, 14); // SecurityBufferLength
  securityBuffer.copy(body, 24);
  return body;
}

export function treeConnectBody(path: string): Buffer {
  const encoded = Buffer.from(path, "utf16le");
  const body = Buffer.alloc(8 + encoded.length);
  body.writeUInt16LE(9, 0); // StructureSize
  body.writeUInt16LE(8 + SMB2_HEADER_BYTES, 4); // PathOffset
  body.writeUInt16LE(encoded.length, 6); // PathLength
  encoded.copy(body, 8);
  return body;
}

export function createBody(name: string): Buffer {
  const encoded = Buffer.from(name, "utf16le");
  const body = Buffer.alloc(56 + encoded.length);
  body.writeUInt16LE(57, 0); // StructureSize
  body.writeUInt8(0x02, 2); // SecurityFlags
  body.writeUInt8(0x00, 3); // RequestedOplockLevel: none
  body.writeUInt32LE(SMB2_IMPERSONATION, 4);
  body.writeUInt32LE(SMB2_PIPE_ACCESS, 24);
  body.writeUInt32LE(SMB2_FILE_ATTRIBUTE_NORMAL, 28);
  body.writeUInt32LE(SMB2_FILE_SHARE_READ_WRITE, 32);
  body.writeUInt32LE(SMB2_FILE_OPEN, 36);
  body.writeUInt32LE(SMB2_CREATE_OPTIONS_NON_DIRECTORY, 40);
  body.writeUInt16LE(56 + SMB2_HEADER_BYTES, 44); // NameOffset
  body.writeUInt16LE(encoded.length, 46); // NameLength
  encoded.copy(body, 56);
  return body;
}

export function closeBody(fileId: Buffer): Buffer {
  const body = Buffer.alloc(24);
  body.writeUInt16LE(24, 0); // StructureSize
  fileId.copy(body, 8);
  return body;
}

export function writeBody(fileId: Buffer, data: Buffer, offset: number): Buffer {
  const body = Buffer.alloc(48 + data.length);
  body.writeUInt16LE(49, 0); // StructureSize
  body.writeUInt16LE(48 + SMB2_HEADER_BYTES, 2); // DataOffset
  body.writeUInt32LE(data.length, 4); // Length
  body.writeBigUInt64LE(BigInt(offset), 8);
  fileId.copy(body, 16);
  data.copy(body, 48);
  return body;
}

export function readBody(fileId: Buffer, length: number): Buffer {
  // StructureSize 49 counts the one variable byte that follows the fixed part;
  // a 48-byte body is answered STATUS_INVALID_PARAMETER by the measured server.
  const body = Buffer.alloc(49);
  body.writeUInt16LE(49, 0); // StructureSize
  body.writeUInt8(0x50, 2); // Padding, aligned the way Samba sends it
  body.writeUInt32LE(length, 4);
  body.writeBigUInt64LE(0n, 8);
  fileId.copy(body, 16);
  return body;
}
