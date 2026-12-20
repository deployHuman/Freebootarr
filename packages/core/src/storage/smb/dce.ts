/**
 * DCE/RPC over the srvsvc pipe: bind and request frames, fragment reassembly,
 * the bind ack, and the level-1 `NetrShareEnum` request and reply. The share
 * decoder drops IPC$ and printers and never throws on a stranger's bytes.
 */

import {
  MAX_DCE_FRAGMENTS,
  MAX_NDR_STRING_BYTES,
  MAX_RPC_STUB_BYTES,
  MAX_SHARE_ENTRIES,
} from "./limits.js";
import type { SmbShare } from "./types.js";

const DCE_VERSION = 5;
const DCE_PTYPE_REQUEST = 0;
export const DCE_PTYPE_RESPONSE = 2;
export const DCE_PTYPE_FAULT = 3;
const DCE_PTYPE_BIND = 11;
export const DCE_PTYPE_BIND_ACK = 12;
const DCE_PFC_FIRST_FRAG = 0x01;
const DCE_PFC_LAST_FRAG = 0x02;
const DCE_FLAGS = DCE_PFC_FIRST_FRAG | DCE_PFC_LAST_FRAG;
const DCE_DATA_REPRESENTATION = Buffer.from([0x10, 0x00, 0x00, 0x00]);
const SRVSVC_ABSTRACT_SYNTAX = Buffer.from(
  "c84f324b7016d30112785a47bf6ee18803000000",
  "hex",
);
const NDR_TRANSFER_SYNTAX = Buffer.from("045d888aeb1cc9119fe808002b10486002000000", "hex");
export const NETR_SHARE_ENUM_OPNUM = 15;
const NETR_SHARE_ENUM_LEVEL = 1;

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

export function dceBind(callId: number): Buffer {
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

export function dceRequest(callId: number, opnum: number, stub: Buffer): Buffer {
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
export function encodeNetrShareEnumRequest(): Buffer {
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
