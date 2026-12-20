/**
 * Anonymous SMB share enumeration: an SMB2 session, the IPC$ pipe and `srvsvc`.
 *
 * `smbclient -L //host -N` lists the shares on the measured TrueNAS and Synology
 * appliances because both grant an anonymous session and answer
 * `NetrShareEnum`. This module reproduces that exchange with sockets and no
 * dependency: SMB2 `NEGOTIATE`, `SESSION_SETUP` with an anonymous NTLMSSP token,
 * `TREE_CONNECT` to `\\host\IPC$`, `CREATE` on the `srvsvc` named pipe, a
 * DCE/RPC bind to the SRVSVC interface and `NetrShareEnum` (opnum 15) at level 1.
 *
 * What it does not do, and the scan relies on it:
 *
 * - It never sends a credential. The NTLMSSP authenticate message carries an
 *   empty domain and user, zero-length LM and NT responses and the anonymous
 *   negotiate flag; that is a public session, not a login. No password, hash or
 *   account name is read from anywhere.
 * - A server that refuses the public session is a refusal. It is never retried
 *   with a guessed or configured credential, and a refusal never becomes an
 *   empty share list that looks like data.
 * - It reads no file and mounts nothing. The one thing it asks for is the share
 *   list. Every read is bounded, and the whole exchange shares one timer that is
 *   cleared when the socket is disposed.
 *
 * Every failure resolves an observation; the one rejection is the caller's own
 * abort, matching the storage transports.
 */

import { abortReason, failureCode } from "./errors.js";
import { randomBytes } from "node:crypto";
import { createConnection, type Socket } from "node:net";

/** One share as `NetrShareEnum` reports it, after IPC$/printers are dropped. */
export interface SmbShare {
  readonly name: string;
  readonly comment?: string;
  readonly disk: boolean;
  readonly readOnly?: boolean;
}

/** What one anonymous share list attempt produced. */
export interface SmbSharesObservation {
  readonly open: boolean;
  readonly shares: readonly SmbShare[];
  readonly failure?: string;
  readonly detail?: string;
}

const SMB_PORT = 445;
const SMB2_HEADER_BYTES = 64;
const SMB2_MAGIC = Buffer.from([0xfe, 0x53, 0x4d, 0x42]);
const SMB2_FLAGS_SERVER_TO_REDIR = 0x00000001;
const SMB2_STATUS_SUCCESS = 0x00000000;
const SMB2_STATUS_PENDING = 0x00000103;
const SMB2_STATUS_MORE_PROCESSING_REQUIRED = 0xc0000016;
const SMB2_NEGOTIATE_SIGNING_REQUIRED = 0x0002;
const SMB2_COMMAND_NEGOTIATE = 0;
const SMB2_COMMAND_SESSION_SETUP = 1;
const SMB2_COMMAND_TREE_CONNECT = 3;
const SMB2_COMMAND_CREATE = 5;
const SMB2_COMMAND_CLOSE = 6;
const SMB2_COMMAND_READ = 8;
const SMB2_COMMAND_WRITE = 9;
/**
 * The dialects offered. 3.1.1 is deliberately absent for the reason the
 * negotiate probe documents: offering it without a negotiate context list is
 * answered `STATUS_INVALID_PARAMETER`, measured against both appliances.
 */
const SMB2_DIALECT_VALUES: readonly number[] = [0x0202, 0x0210, 0x0300, 0x0302];

/** A stranger's frame, a pipe reply and a share list are all bounded. */
const MAX_SMB_FRAME_BYTES = 262_144;
const MAX_READ_BYTES = 65_536;
const MAX_RPC_STUB_BYTES = 262_144;
const MAX_SHARE_ENTRIES = 4_096;
const MAX_NDR_STRING_BYTES = 32_768;
const MAX_DCE_FRAGMENTS = 64;
/** A request/response client has no reason to queue replies; a flood is refused. */
const MAX_BUFFERED_FRAMES = 8;

const DCE_VERSION = 5;
const DCE_PTYPE_REQUEST = 0;
const DCE_PTYPE_RESPONSE = 2;
const DCE_PTYPE_FAULT = 3;
const DCE_PTYPE_BIND = 11;
const DCE_PTYPE_BIND_ACK = 12;
const DCE_PFC_FIRST_FRAG = 0x01;
const DCE_PFC_LAST_FRAG = 0x02;
const DCE_FLAGS = DCE_PFC_FIRST_FRAG | DCE_PFC_LAST_FRAG;
const DCE_DATA_REPRESENTATION = Buffer.from([0x10, 0x00, 0x00, 0x00]);
const SRVSVC_ABSTRACT_SYNTAX = Buffer.from(
  "c84f324b7016d30112785a47bf6ee18803000000",
  "hex",
);
const NDR_TRANSFER_SYNTAX = Buffer.from("045d888aeb1cc9119fe808002b10486002000000", "hex");
const NETR_SHARE_ENUM_OPNUM = 15;
const NETR_SHARE_ENUM_LEVEL = 1;

const NTLMSSP_SIGNATURE = Buffer.from("4e544c4d53535000", "hex");
const NTLMSSP_TYPE_ONE = 1;
const NTLMSSP_TYPE_THREE = 3;
/** Version 6.1, build 0, NTLMSSP revision 15 — what Samba's client sends. */
const NTLMSSP_VERSION = Buffer.from([0x06, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0f]);
/**
 * UNICODE, REQUEST_TARGET, SIGN, NTLM, ALWAYS_SIGN, EXTENDED_SESSIONSECURITY,
 * VERSION, 128 and KEY_EXCH. The authenticate message swaps in ANONYMOUS and
 * drops EXTENDED_SESSIONSECURITY, which is exactly the token `-N` sends.
 */
const NTLMSSP_NEGOTIATE_FLAGS = 0x62088215;
const NTLMSSP_ANONYMOUS_FLAGS = 0x62008a15;
const SPNEGO_OID = Buffer.from("2b0601050502", "hex");
const NTLMSSP_OID = Buffer.from("2b06010401823702020a", "hex");

const SMB2_CREATE_OPTIONS_NON_DIRECTORY = 0x00000040;
const SMB2_IMPERSONATION = 0x00000002;
const SMB2_FILE_SHARE_READ_WRITE = 0x00000003;
const SMB2_FILE_OPEN = 0x00000001;
/** Read and write data on a pipe, read attributes, read control, synchronize. */
const SMB2_PIPE_ACCESS = 0x0002019f;
const SMB2_FILE_ATTRIBUTE_NORMAL = 0x00000080;

const STATUS_NAMES: ReadonlyMap<number, string> = new Map([
  [0xc0000022, "STATUS_ACCESS_DENIED"],
  [0xc000006d, "STATUS_LOGON_FAILURE"],
  [0xc00000cc, "STATUS_BAD_NETWORK_NAME"],
  [0xc000000d, "STATUS_INVALID_PARAMETER"],
  [0xc00000bb, "STATUS_NOT_SUPPORTED"],
  [0xc0000120, "STATUS_CANCELLED"],
  [0xc0000203, "STATUS_USER_SESSION_DELETED"],
]);

function statusName(status: number): string {
  const value = status >>> 0;
  return STATUS_NAMES.get(value) ?? `0x${value.toString(16).padStart(8, "0")}`;
}

/** An answer the exchange cannot use, already in the caller's words. */
class SmbRefusal extends Error {
  readonly failure: string;
  readonly detail: string;

  constructor(failure: string, detail: string) {
    super(detail);
    this.name = "SmbRefusal";
    this.failure = failure;
    this.detail = detail;
  }
}

/* -------------------------------------------------------------------------- */
/* SMB2 messages                                                               */
/* -------------------------------------------------------------------------- */

interface Smb2Response {
  readonly command: number;
  readonly status: number;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly body: Buffer;
}

/** One request with a zeroed signature: this client never signs a message. */
function smb2Frame(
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

function decodeSmb2Response(frame: Buffer): Smb2Response | null {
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

function negotiateBody(): Buffer {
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

function sessionSetupBody(securityBuffer: Buffer): Buffer {
  const body = Buffer.alloc(24 + securityBuffer.length);
  body.writeUInt16LE(25, 0); // StructureSize
  body.writeUInt16LE(0x0001, 4); // SecurityMode: signing enabled
  body.writeUInt16LE(24 + SMB2_HEADER_BYTES, 12); // SecurityBufferOffset
  body.writeUInt16LE(securityBuffer.length, 14); // SecurityBufferLength
  securityBuffer.copy(body, 24);
  return body;
}

function treeConnectBody(path: string): Buffer {
  const encoded = Buffer.from(path, "utf16le");
  const body = Buffer.alloc(8 + encoded.length);
  body.writeUInt16LE(9, 0); // StructureSize
  body.writeUInt16LE(8 + SMB2_HEADER_BYTES, 4); // PathOffset
  body.writeUInt16LE(encoded.length, 6); // PathLength
  encoded.copy(body, 8);
  return body;
}

function createBody(name: string): Buffer {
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

function closeBody(fileId: Buffer): Buffer {
  const body = Buffer.alloc(24);
  body.writeUInt16LE(24, 0); // StructureSize
  fileId.copy(body, 8);
  return body;
}

function writeBody(fileId: Buffer, data: Buffer, offset: number): Buffer {
  const body = Buffer.alloc(48 + data.length);
  body.writeUInt16LE(49, 0); // StructureSize
  body.writeUInt16LE(48 + SMB2_HEADER_BYTES, 2); // DataOffset
  body.writeUInt32LE(data.length, 4); // Length
  body.writeBigUInt64LE(BigInt(offset), 8);
  fileId.copy(body, 16);
  data.copy(body, 48);
  return body;
}

function readBody(fileId: Buffer, length: number): Buffer {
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

/* -------------------------------------------------------------------------- */
/* NTLMSSP and SPNEGO                                                          */
/* -------------------------------------------------------------------------- */

/** A DER tag with a definite length; the payloads here are all short. */
function der(tag: number, content: Buffer): Buffer {
  const length = content.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([tag, length]), content]);
  const bytes: number[] = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff);
  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), content]);
}

/**
 * The NTLMSSP negotiate message: no domain and no workstation, only the flags
 * and a version. It names no user; it asks what the server supports.
 */
function ntlmsspNegotiate(): Buffer {
  const message = Buffer.alloc(40);
  NTLMSSP_SIGNATURE.copy(message, 0);
  message.writeUInt32LE(NTLMSSP_TYPE_ONE, 8);
  message.writeUInt32LE(NTLMSSP_NEGOTIATE_FLAGS, 12);
  // DomainNameFields and WorkstationFields: empty, at the end of the message.
  message.writeUInt32LE(40, 20);
  message.writeUInt32LE(40, 28);
  NTLMSSP_VERSION.copy(message, 32);
  return message;
}

/**
 * The authenticate message for a public session: empty domain, empty user, a
 * zero-length LM response and a zero-length NT response. The ANONYMOUS flag is
 * what turns it into "no credential", which is the token `-N` sends.
 *
 * A session key and a zeroed MIC are laid out where the protocol expects them
 * even though neither can authenticate anything: Samba's parser validates the
 * shape of an authenticate message with `KEY_EXCH` set against the field
 * lengths, and measured against the TrueNAS it refuses a shorter token with
 * `STATUS_INVALID_PARAMETER`. The key is random and unused; the MIC is zero
 * because an anonymous message has no challenge response to bind it to.
 */
function ntlmsspAuthenticateAnonymous(): Buffer {
  // The version and the MIC fill the fixed part up to 88; the session key is
  // the only payload, and every field points at it the way Samba's client does.
  const payload = 64 + NTLMSSP_VERSION.length + 16;
  const message = Buffer.alloc(payload + 16);
  NTLMSSP_SIGNATURE.copy(message, 0);
  message.writeUInt32LE(NTLMSSP_TYPE_THREE, 8);
  // LM, NT, domain, user and workstation are empty; the session key is 16 bytes.
  for (let offset = 12; offset < 60; offset += 8) {
    const length = offset === 52 ? 16 : 0;
    message.writeUInt16LE(length, offset);
    message.writeUInt16LE(length, offset + 2);
    message.writeUInt32LE(payload, offset + 4);
  }
  message.writeUInt32LE(NTLMSSP_ANONYMOUS_FLAGS, 60);
  NTLMSSP_VERSION.copy(message, 64);
  // The MIC at 72 stays zero: there is no challenge response to bind it to.
  // The session key at 88 is random only so it is not a constant.
  randomBytes(16).copy(message, payload);
  return message;
}

function spnegoNegTokenInit(token: Buffer): Buffer {
  const mechTypes = der(0xa0, der(0x30, der(0x06, NTLMSSP_OID)));
  const mechToken = der(0xa2, der(0x04, token));
  const negotiation = der(0x30, Buffer.concat([mechTypes, mechToken]));
  return der(0x60, Buffer.concat([der(0x06, SPNEGO_OID), der(0xa0, negotiation)]));
}

function spnegoNegTokenResp(token: Buffer): Buffer {
  return der(0xa1, der(0x30, der(0xa2, der(0x04, token))));
}

/* -------------------------------------------------------------------------- */
/* DCE/RPC                                                                     */
/* -------------------------------------------------------------------------- */

function dceHeader(ptype: number, callId: number, bodyLength: number): Buffer {
  const header = Buffer.alloc(16);
  header.writeUInt8(DCE_VERSION, 0);
  header.writeUInt8(0, 1);
  header.writeUInt8(ptype, 2);
  header.writeUInt8(DCE_FLAGS, 3);
  DCE_DATA_REPRESENTATION.copy(header, 4);
  header.writeUInt16LE(16 + bodyLength, 8); // frag_length
  header.writeUInt16LE(0, 10); // auth_length
  header.writeUInt32LE(callId, 12);
  return header;
}

function dceBind(callId: number): Buffer {
  const body = Buffer.alloc(4 + 4 + 4 + 4 + 20 + 20);
  body.writeUInt16LE(0x10b8, 0); // max_xmit_frag
  body.writeUInt16LE(0x10b8, 2); // max_recv_frag
  body.writeUInt32LE(0, 4); // assoc_group
  body.writeUInt8(1, 8); // num_ctx_items
  body.writeUInt16LE(0, 12); // context_id
  body.writeUInt8(1, 14); // num_transfer_syntaxes
  SRVSVC_ABSTRACT_SYNTAX.copy(body, 16);
  NDR_TRANSFER_SYNTAX.copy(body, 36);
  return Buffer.concat([dceHeader(DCE_PTYPE_BIND, callId, body.length), body]);
}

function dceRequest(callId: number, opnum: number, stub: Buffer): Buffer {
  const body = Buffer.alloc(8 + stub.length);
  body.writeUInt32LE(stub.length, 0); // alloc_hint
  body.writeUInt16LE(0, 4); // context_id
  body.writeUInt16LE(opnum, 6);
  stub.copy(body, 8);
  return Buffer.concat([dceHeader(DCE_PTYPE_REQUEST, callId, body.length), body]);
}

/** One complete DCE/RPC fragment chain, reassembled, or `null` while incomplete. */
export interface DceReply {
  readonly ptype: number;
  readonly callId: number;
  readonly stub: Buffer;
  /** How many bytes of the input the chain occupied. */
  readonly consumed: number;
}

/**
 * Walk a DCE/RPC fragment chain. A bind ack's body follows the common header
 * directly; a response and a fault carry an eight-byte reply header first. The
 * caller sees one `stub`, whether the server answered in one fragment or ten.
 */
export function decodeDceReply(buffer: Buffer): DceReply | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  const chunks: Buffer[] = [];
  let offset = 0;
  let ptype = -1;
  let callId = -1;
  let total = 0;
  for (let index = 0; index < MAX_DCE_FRAGMENTS; index += 1) {
    if (offset + 16 > buffer.length) return null;
    if (buffer.readUInt8(offset) !== DCE_VERSION) return null;
    const fragmentType = buffer.readUInt8(offset + 2);
    const flags = buffer.readUInt8(offset + 3);
    const fragmentLength = buffer.readUInt16LE(offset + 8);
    const authLength = buffer.readUInt16LE(offset + 10);
    const fragmentCallId = buffer.readUInt32LE(offset + 12);
    if (index === 0) {
      ptype = fragmentType;
      callId = fragmentCallId;
    } else if (fragmentType !== ptype || fragmentCallId !== callId) {
      return null;
    }
    if (fragmentLength < 16 || authLength > fragmentLength - 16) return null;
    if (fragmentLength > MAX_RPC_STUB_BYTES) return null;
    if (offset + fragmentLength > buffer.length) return null;
    if (index === 0 && (flags & DCE_PFC_FIRST_FRAG) === 0) return null;
    const replyHeader =
      fragmentType === DCE_PTYPE_RESPONSE || fragmentType === DCE_PTYPE_FAULT ? 8 : 0;
    const start = offset + 16 + replyHeader;
    const end = offset + fragmentLength - authLength;
    if (end < start) return null;
    total += end - start;
    if (total > MAX_RPC_STUB_BYTES) return null;
    chunks.push(buffer.subarray(start, end));
    offset += fragmentLength;
    if ((flags & DCE_PFC_LAST_FRAG) !== 0) {
      return { ptype, callId, stub: Buffer.concat(chunks), consumed: offset };
    }
  }
  return null;
}

export interface DceBindAck {
  readonly accepted: boolean;
  readonly maxXmit: number;
  readonly maxRecv: number;
  readonly secondaryAddress: string;
}

/** The body of a bind ack: transfer sizes, association and the acceptance result. */
export function decodeDceBindAck(stub: Buffer): DceBindAck | null {
  if (!Buffer.isBuffer(stub) || stub.length < 14) return null;
  const maxXmit = stub.readUInt16LE(0);
  const maxRecv = stub.readUInt16LE(2);
  const addressLength = stub.readUInt16LE(8);
  const addressStart = 10;
  if (addressStart + addressLength > stub.length) return null;
  const secondaryAddress = stub
    .subarray(addressStart, addressStart + addressLength)
    .toString("latin1")
    .replace(/\0+$/u, "");
  const results = Math.ceil((addressStart + addressLength) / 4) * 4;
  if (results + 4 > stub.length) return null;
  const resultCount = stub.readUInt8(results);
  const first = results + 4;
  if (resultCount < 1 || first + 4 > stub.length) return null;
  const acceptance = stub.readUInt16LE(first + 2);
  return { accepted: acceptance === 0, maxXmit, maxRecv, secondaryAddress };
}

/** The level-1 `NetrShareEnum` request, in the NDR layout a Samba server parses. */
function encodeNetrShareEnumRequest(): Buffer {
  const stub = Buffer.alloc(40);
  // ServerName is a NULL unique pointer: the call asks the server about itself.
  stub.writeUInt32LE(NETR_SHARE_ENUM_LEVEL, 4); // InfoStruct.Level
  stub.writeUInt32LE(NETR_SHARE_ENUM_LEVEL, 8); // union discriminant
  stub.writeUInt32LE(0x00020000, 12); // Level1 container pointer
  stub.writeUInt32LE(0, 16); // EntriesRead: the request brings no array
  stub.writeUInt32LE(0x00020010, 20); // Buffer pointer
  stub.writeUInt32LE(0, 24); // array max count
  stub.writeUInt32LE(0xffffffff, 28); // PreferredMaximumLength
  stub.writeUInt32LE(0x00020020, 32); // ResumeHandle pointer
  stub.writeUInt32LE(0, 36); // ResumeHandle value
  return stub;
}

/**
 * The level-1 `SHARE_INFO_1` list out of a `NetrShareEnum` reply: the level and
 * union tag, the container's entries, then each entry's deferred name and remark
 * string. Strings are conformant-varying, so each is a maximum, an offset and an
 * actual length followed by its UTF-16 code units. A pointer of zero is an
 * absent string, never a read at offset zero.
 *
 * `IPC$` and printers are not shares a storage scan can use, so they are
 * dropped; everything else keeps `disk`, which is the low two bits of the type
 * being zero. Level 1 carries no permission information, so nothing claims
 * read-only.
 */
export function decodeShareEnum1(stub: Buffer): readonly SmbShare[] | null {
  if (!Buffer.isBuffer(stub) || stub.length < 20) return null;
  if (stub.readUInt32LE(0) !== NETR_SHARE_ENUM_LEVEL) return null;
  if (stub.readUInt32LE(4) !== NETR_SHARE_ENUM_LEVEL) return null;
  const entriesRead = stub.readUInt32LE(12);
  if (entriesRead > MAX_SHARE_ENTRIES) return null;
  if (entriesRead === 0) return [];
  if (stub.length < 24) return null;
  const arrayCount = stub.readUInt32LE(20);
  if (arrayCount < entriesRead || arrayCount > MAX_SHARE_ENTRIES) return null;

  const entries: { readonly name: number; readonly type: number; readonly remark: number }[] = [];
  let cursor = 24;
  for (let index = 0; index < entriesRead; index += 1) {
    if (cursor + 12 > stub.length) return null;
    entries.push({
      name: stub.readUInt32LE(cursor),
      type: stub.readUInt32LE(cursor + 4),
      remark: stub.readUInt32LE(cursor + 8),
    });
    cursor += 12;
  }

  const readString = (pointer: number): string | null => {
    if (pointer === 0) return "";
    if (cursor + 12 > stub.length) return null;
    const maximum = stub.readUInt32LE(cursor);
    const start = stub.readUInt32LE(cursor + 4);
    const actual = stub.readUInt32LE(cursor + 8);
    cursor += 12;
    if (maximum > MAX_NDR_STRING_BYTES || actual > maximum || start > maximum - actual) return null;
    const bytes = actual * 2;
    if (cursor + bytes > stub.length) return null;
    const value = stub.subarray(cursor, cursor + bytes).toString("utf16le");
    cursor = Math.ceil((cursor + bytes) / 4) * 4;
    return value.replace(/\0+$/u, "");
  };

  const shares: SmbShare[] = [];
  for (const entry of entries) {
    const name = readString(entry.name);
    if (name === null) return null;
    const remark = readString(entry.remark);
    if (remark === null) return null;
    const type = entry.type >>> 0;
    const baseType = type & 0x00000003;
    if (name.length === 0 || name === "IPC$") continue;
    if (baseType === 1 || baseType === 3) continue; // printer, IPC
    shares.push({
      name,
      ...(remark.length === 0 ? {} : { comment: remark }),
      disk: baseType === 0,
    });
  }
  return shares;
}

/* -------------------------------------------------------------------------- */
/* The exchange                                                               */
/* -------------------------------------------------------------------------- */

interface FrameWaiter {
  resolve(frame: Buffer): void;
  reject(error: unknown): void;
}

interface ConnectWaiter {
  resolve(): void;
  reject(error: unknown): void;
}

/**
 * One SMB2 connection, from the TCP socket to the `srvsvc` reply.
 *
 * The class owns the single timeout: it starts when the connection is made and
 * destroys the socket when it fires, so a server that answers one step and then
 * stalls cannot stretch the exchange. Every method either resolves what the
 * protocol gave or rejects `SmbRefusal`; nothing here throws a socket error.
 */
class SmbSession {
  private socket: Socket | null = null;
  private received = Buffer.alloc(0);
  private frames: Buffer[] = [];
  private frameWaiter: FrameWaiter | null = null;
  private connectWaiter: ConnectWaiter | null = null;
  private failure: { readonly code: string; readonly detail: string } | null = null;
  private aborted = false;
  private connected = false;
  private messageId = 0n;
  private sessionId = 0n;
  private treeId = 0;
  private fileId: Buffer | null = null;
  private maxReadBytes = MAX_READ_BYTES;
  private rpcCallId = 1;
  private readonly deadline: ReturnType<typeof setTimeout>;
  private readonly onAbort: () => void;
  private readonly host: string;
  private readonly port: number;
  private readonly signal: AbortSignal | undefined;

  constructor(
    host: string,
    port: number,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ) {
    this.host = host;
    this.port = port;
    this.signal = signal;
    this.onAbort = (): void => {
      this.aborted = true;
      this.fail("aborted", "the caller aborted the SMB exchange");
    };
    this.deadline = setTimeout(() => {
      this.fail("timeout", "the SMB exchange did not finish inside the timeout");
    }, Math.max(1, timeoutMs));
    this.deadline.unref();
    signal?.addEventListener("abort", this.onAbort, { once: true });
  }

  get isConnected(): boolean {
    return this.connected;
  }

  open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.aborted) {
        reject(abortReason(this.signal));
        return;
      }
      this.connectWaiter = { resolve, reject };
      let socket: Socket;
      try {
        socket = createConnection({ host: this.host, port: this.port });
      } catch (error) {
        this.fail(failureCode(error), "the SMB connection could not be opened");
        return;
      }
      this.socket = socket;
      socket.on("data", (chunk: Buffer) => this.onData(chunk));
      socket.once("connect", () => {
        this.connected = true;
        this.takeConnectWaiter()?.resolve();
      });
      socket.on("error", (error: Error) => {
        const code = failureCode(error);
        this.fail(code, `the SMB connection failed (${code})`);
      });
      socket.once("close", () => this.fail("closed", "the SMB connection closed"));
      socket.once("end", () => this.fail("closed", "the SMB connection closed"));
    });
  }

  dispose(): void {
    clearTimeout(this.deadline);
    this.signal?.removeEventListener("abort", this.onAbort);
    this.socket?.destroy();
    this.socket = null;
  }

  async negotiate(): Promise<void> {
    const response = await this.call(SMB2_COMMAND_NEGOTIATE, negotiateBody(), "SMB2 NEGOTIATE");
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the SMB2 NEGOTIATE was refused (${statusName(response.status)})`,
      );
    }
    const body = response.body;
    if (body.length < 64) {
      throw new SmbRefusal("unreadable", "the SMB2 NEGOTIATE reply was short");
    }
    const securityMode = body.readUInt16LE(2);
    if ((securityMode & SMB2_NEGOTIATE_SIGNING_REQUIRED) !== 0) {
      // Signing an anonymous session would need a key this client does not have;
      // the plan calls that a refusal with a sentence, not a failed scan.
      throw new SmbRefusal(
        "refused",
        "the server requires SMB signing; no anonymous session was attempted",
      );
    }
    const dialect = body.readUInt16LE(4);
    if (!SMB2_DIALECT_VALUES.includes(dialect)) {
      throw new SmbRefusal(
        "refused",
        `the server chose an SMB2 dialect this client did not offer (0x${dialect.toString(16)})`,
      );
    }
    const maxRead = body.readUInt32LE(32);
    if (maxRead > 0) this.maxReadBytes = Math.min(maxRead, MAX_READ_BYTES);
  }

  async authenticateAnonymous(): Promise<void> {
    let response = await this.call(
      SMB2_COMMAND_SESSION_SETUP,
      sessionSetupBody(spnegoNegTokenInit(ntlmsspNegotiate())),
      "SMB2 SESSION_SETUP",
    );
    if (response.status === SMB2_STATUS_SUCCESS) {
      this.sessionId = response.sessionId;
      return;
    }
    if (response.status !== SMB2_STATUS_MORE_PROCESSING_REQUIRED) {
      throw new SmbRefusal(
        "refused",
        `the server refused an anonymous SMB session (${statusName(response.status)})`,
      );
    }
    this.sessionId = response.sessionId;
    response = await this.call(
      SMB2_COMMAND_SESSION_SETUP,
      sessionSetupBody(spnegoNegTokenResp(ntlmsspAuthenticateAnonymous())),
      "SMB2 SESSION_SETUP",
    );
    if (response.status === SMB2_STATUS_MORE_PROCESSING_REQUIRED) {
      // A server that wants the empty final token before it completes the
      // anonymous session; sending it repeats no credential.
      response = await this.call(
        SMB2_COMMAND_SESSION_SETUP,
        sessionSetupBody(Buffer.alloc(0)),
        "SMB2 SESSION_SETUP",
      );
    }
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the server refused an anonymous SMB session (${statusName(response.status)})`,
      );
    }
    this.sessionId = response.sessionId;
  }

  async treeConnect(path: string): Promise<void> {
    const response = await this.call(
      SMB2_COMMAND_TREE_CONNECT,
      treeConnectBody(path),
      "SMB2 TREE_CONNECT",
    );
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the server refused a connection to IPC$ (${statusName(response.status)})`,
      );
    }
    this.treeId = response.treeId;
  }

  async openPipe(name: string): Promise<void> {
    const response = await this.call(SMB2_COMMAND_CREATE, createBody(name), "SMB2 CREATE");
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the server refused the ${name} pipe (${statusName(response.status)})`,
      );
    }
    // The file id is the last 16 bytes of the 80-byte CREATE response body.
    const body = response.body;
    if (body.length < 80) {
      throw new SmbRefusal("unreadable", `the ${name} pipe reply carried no file id`);
    }
    this.fileId = Buffer.from(body.subarray(64, 80));
  }

  async closePipe(): Promise<void> {
    const fileId = this.fileId;
    if (fileId === null) return;
    this.fileId = null;
    try {
      await this.call(SMB2_COMMAND_CLOSE, closeBody(fileId), "SMB2 CLOSE");
    } catch {
      // The exchange is over either way; a close is politeness, not evidence.
    }
  }

  async rpcBind(): Promise<void> {
    const callId = this.rpcCallId;
    this.rpcCallId += 1;
    await this.pipeWrite(dceBind(callId));
    const reply = decodeDceReply(await this.readDceMessage());
    if (reply === null || reply.ptype !== DCE_PTYPE_BIND_ACK) {
      throw new SmbRefusal("unreadable", "the srvsvc bind was not answered with a bind ack");
    }
    const ack = decodeDceBindAck(reply.stub);
    if (ack === null) {
      throw new SmbRefusal("unreadable", "the srvsvc bind ack was malformed");
    }
    if (!ack.accepted) {
      throw new SmbRefusal("refused", "the server refused the srvsvc DCE/RPC bind");
    }
  }

  async netrShareEnum(): Promise<readonly SmbShare[]> {
    const callId = this.rpcCallId;
    this.rpcCallId += 1;
    await this.pipeWrite(dceRequest(callId, NETR_SHARE_ENUM_OPNUM, encodeNetrShareEnumRequest()));
    const reply = decodeDceReply(await this.readDceMessage());
    if (reply === null) {
      throw new SmbRefusal("unreadable", "the srvsvc reply was not a DCE/RPC message");
    }
    if (reply.callId !== callId) {
      throw new SmbRefusal("unreadable", "the srvsvc reply carried another call id");
    }
    if (reply.ptype === DCE_PTYPE_FAULT) {
      const status = reply.stub.length >= 4 ? reply.stub.readUInt32LE(0) : 0;
      throw new SmbRefusal(
        "refused",
        `srvsvc refused the share enumeration (DCE fault 0x${(status >>> 0).toString(16)})`,
      );
    }
    if (reply.ptype !== DCE_PTYPE_RESPONSE) {
      throw new SmbRefusal("unreadable", "the srvsvc reply was not a DCE/RPC response");
    }
    const shares = decodeShareEnum1(reply.stub);
    if (shares === null) {
      throw new SmbRefusal("unreadable", "the srvsvc reply did not carry a level-1 share list");
    }
    return shares;
  }

  private call(command: number, body: Buffer, what: string): Promise<Smb2Response> {
    return (async (): Promise<Smb2Response> => {
      const messageId = this.messageId;
      this.messageId += 1n;
      await this.write(smb2Frame(command, messageId, this.sessionId, this.treeId, body));
      let response = decodeSmb2Response(await this.nextFrame());
      for (let pending = 0; response !== null && response.status === SMB2_STATUS_PENDING; pending += 1) {
        if (pending >= 4) break;
        response = decodeSmb2Response(await this.nextFrame());
      }
      if (response === null) {
        throw new SmbRefusal("unreadable", `${what}: the reply was not an SMB2 message`);
      }
      if (response.command !== command) {
        throw new SmbRefusal("unreadable", `${what}: the reply was for another command`);
      }
      return response;
    })();
  }

  private write(frame: Buffer): Promise<void> {
    const socket = this.socket;
    if (this.failure !== null) {
      return Promise.reject(new SmbRefusal(this.failure.code, this.failure.detail));
    }
    if (socket === null || !socket.writable) {
      return Promise.reject(new SmbRefusal("closed", "the SMB connection is not writable"));
    }
    return new Promise<void>((resolve, reject) => {
      socket.write(frame, (error) => {
        if (error === undefined || error === null) {
          resolve();
          return;
        }
        reject(new SmbRefusal(failureCode(error), "the SMB request could not be sent"));
      });
    });
  }

  private nextFrame(): Promise<Buffer> {
    const queued = this.frames.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.failure !== null) {
      if (this.aborted) return Promise.reject(abortReason(this.signal));
      return Promise.reject(new SmbRefusal(this.failure.code, this.failure.detail));
    }
    return new Promise<Buffer>((resolve, reject) => {
      this.frameWaiter = { resolve, reject };
    });
  }

  private onData(chunk: Buffer): void {
    if (this.failure !== null) return;
    this.received = Buffer.concat([this.received, chunk]);
    while (this.received.length >= 4) {
      const header = this.received.readUInt32BE(0);
      const type = header >>> 24;
      const length = header & 0x00ffffff;
      if (type !== 0) {
        this.fail("unreadable", "the SMB socket answered with a non-session frame");
        return;
      }
      if (length > MAX_SMB_FRAME_BYTES) {
        this.fail("body-over-cap", "the SMB reply exceeded the frame cap");
        return;
      }
      if (this.received.length < 4 + length) return;
      const frame = this.received.subarray(4, 4 + length);
      this.received = this.received.subarray(4 + length);
      const waiter = this.frameWaiter;
      this.frameWaiter = null;
      if (waiter === null) {
        if (this.frames.length >= MAX_BUFFERED_FRAMES) {
          this.fail("body-over-cap", "the SMB peer sent more replies than the exchange can queue");
          return;
        }
        this.frames.push(frame);
      } else {
        waiter.resolve(frame);
      }
    }
  }

  private fail(code: string, detail: string): void {
    if (this.failure !== null) return;
    this.failure = { code, detail };
    const connect = this.takeConnectWaiter();
    connect?.reject(new SmbRefusal(code, detail));
    const frame = this.frameWaiter;
    this.frameWaiter = null;
    frame?.reject(this.aborted ? abortReason(this.signal) : new SmbRefusal(code, detail));
    this.socket?.destroy();
  }

  private takeConnectWaiter(): ConnectWaiter | null {
    const waiter = this.connectWaiter;
    this.connectWaiter = null;
    return waiter;
  }

  private async pipeWrite(data: Buffer): Promise<void> {
    const fileId = this.fileId;
    if (fileId === null) throw new SmbRefusal("closed", "the srvsvc pipe is not open");
    if (data.length > MAX_RPC_STUB_BYTES) {
      throw new SmbRefusal("body-over-cap", "the srvsvc request exceeded the stub cap");
    }
    const response = await this.call(
      SMB2_COMMAND_WRITE,
      writeBody(fileId, data, 0),
      "SMB2 WRITE",
    );
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the srvsvc pipe write was refused (${statusName(response.status)})`,
      );
    }
    if (response.body.length >= 8) {
      const written = response.body.readUInt32LE(4);
      if (written !== data.length) {
        throw new SmbRefusal("unreadable", "the srvsvc pipe accepted a partial write");
      }
    }
  }

  /** One pipe message, following `DataRemaining` across reads inside the cap. */
  private async pipeRead(): Promise<Buffer> {
    const fileId = this.fileId;
    if (fileId === null) throw new SmbRefusal("closed", "the srvsvc pipe is not open");
    const chunks: Buffer[] = [];
    let total = 0;
    for (let round = 0; round < 8; round += 1) {
      const response = await this.call(
        SMB2_COMMAND_READ,
        readBody(fileId, this.maxReadBytes),
        "SMB2 READ",
      );
      if (response.status !== SMB2_STATUS_SUCCESS) {
        throw new SmbRefusal(
          "refused",
          `the srvsvc pipe read was refused (${statusName(response.status)})`,
        );
      }
      const body = response.body;
      if (body.length < 16) {
        throw new SmbRefusal("unreadable", "the srvsvc pipe read reply was short");
      }
      const dataOffset = body.readUInt8(2);
      const dataLength = body.readUInt32LE(4);
      const remaining = body.readUInt32LE(8);
      const start = dataOffset - SMB2_HEADER_BYTES;
      if (start < 16 || start + dataLength > body.length) {
        throw new SmbRefusal("unreadable", "the srvsvc pipe read carried no usable data");
      }
      if (total + dataLength > MAX_RPC_STUB_BYTES) {
        throw new SmbRefusal("body-over-cap", "the srvsvc reply exceeded the stub cap");
      }
      chunks.push(body.subarray(start, start + dataLength));
      total += dataLength;
      if (remaining === 0 || dataLength === 0) break;
    }
    return Buffer.concat(chunks);
  }

  private async readDceMessage(): Promise<Buffer> {
    let pending = Buffer.alloc(0);
    for (let round = 0; round < MAX_DCE_FRAGMENTS; round += 1) {
      const chunk = await this.pipeRead();
      if (chunk.length === 0) {
        throw new SmbRefusal("closed", "the srvsvc pipe closed without a reply");
      }
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > MAX_RPC_STUB_BYTES) {
        throw new SmbRefusal("body-over-cap", "the srvsvc reply exceeded the stub cap");
      }
      if (decodeDceReply(pending) !== null) return pending;
    }
    throw new SmbRefusal("unreadable", "the srvsvc reply never formed a complete DCE/RPC chain");
  }
}

/* -------------------------------------------------------------------------- */
/* Public entry point                                                          */
/* -------------------------------------------------------------------------- */

/**
 * List a host's shares over an anonymous SMB2 session.
 *
 * Resolves `open: false` when the port refused or timed out, and `open: true`
 * with an empty list and a sentence when the protocol refused the public
 * session. It never retries with a credential and never throws except on the
 * caller's abort.
 */
export async function listSmbSharesAnonymous(
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
  /** Test-only override; the scan always uses 445. */
  port: number = SMB_PORT,
): Promise<SmbSharesObservation> {
  signal?.throwIfAborted();
  const session = new SmbSession(host, port, timeoutMs, signal);
  try {
    await session.open();
    await session.negotiate();
    await session.authenticateAnonymous();
    await session.treeConnect(`\\\\${host}\\IPC$`);
    await session.openPipe("srvsvc");
    await session.rpcBind();
    const shares = await session.netrShareEnum();
    await session.closePipe();
    return { open: true, shares };
  } catch (error) {
    if (signal?.aborted === true) throw abortReason(signal);
    if (error instanceof SmbRefusal) {
      return {
        open: session.isConnected,
        shares: [],
        failure: error.failure,
        detail: error.detail,
      };
    }
    return {
      open: session.isConnected,
      shares: [],
      failure: "unreadable",
      detail: "the SMB exchange could not be read",
    };
  } finally {
    session.dispose();
    signal?.throwIfAborted();
  }
}
