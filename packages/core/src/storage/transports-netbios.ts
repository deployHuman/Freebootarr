/**
 * NetBIOS NBSTAT: the fixed wildcard query, the RFC 1002 answer decoder and the
 * UDP probe to port 137.
 */

import type { NbstatObservation } from "./observations.js";
import { DNS_HEADER_BYTES, skipDnsName } from "./transports-dns.js";
import { udpOne } from "./transports-udp.js";

const NETBIOS_PORT = 137;

export interface NbstatName {
  readonly name: string;
  readonly suffix: number;
  readonly group: boolean;
}

/** The fixed 50-byte wildcard NBSTAT query: header 12 + name 34 + type/class 4. */
function nbstatRequest(): Buffer {
  const header = Buffer.alloc(DNS_HEADER_BYTES);
  header.writeUInt16BE(0xabcd, 0);
  header.writeUInt16BE(0x0000, 2);
  header.writeUInt16BE(1, 4);
  const name = Buffer.concat([
    Buffer.from([0x20]),
    Buffer.from("CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "ascii"),
    Buffer.from([0x00]),
  ]);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(0x0021, 0);
  tail.writeUInt16BE(0x0001, 2);
  return Buffer.concat([header, name, tail]);
}

/**
 * RFC 1002 §4.2.18: header, the answer's name, a 10-byte RR fixed part, one count
 * byte and 18-byte entries (15-byte name, suffix, flags; 0x8000 is a group).
 *
 * An answer may repeat the question before its own name and may compress that
 * name to a pointer; both are walked, so the count byte lands at offset 56 for
 * the compact reply the plan records and after the question for a fuller one.
 * An unreadable packet is an empty name list, never a throw.
 */
export function decodeNbstatResponse(buffer: Buffer): readonly NbstatName[] {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length < DNS_HEADER_BYTES) return [];
    const questionCount = buffer.readUInt16BE(4);
    const answerCount = buffer.readUInt16BE(6);
    if (answerCount === 0) return [];
    let offset = DNS_HEADER_BYTES;
    for (let index = 0; index < questionCount; index += 1) {
      const afterName = skipDnsName(buffer, offset);
      if (afterName === null || afterName + 4 > buffer.length) return [];
      offset = afterName + 4;
    }
    const afterAnswerName = skipDnsName(buffer, offset);
    if (afterAnswerName === null || afterAnswerName + 10 > buffer.length) return [];
    if (buffer.readUInt16BE(afterAnswerName) !== 0x0021) return [];
    const countOffset = afterAnswerName + 10;
    const count = buffer.readUInt8(countOffset);
    const entriesOffset = countOffset + 1;
    if (entriesOffset + count * 18 > buffer.length) return [];
    const names: NbstatName[] = [];
    for (let index = 0; index < count; index += 1) {
      const start = entriesOffset + index * 18;
      const raw = buffer.subarray(start, start + 15).toString("latin1");
      const nul = raw.indexOf("\0");
      names.push({
        name: (nul === -1 ? raw : raw.slice(0, nul)).trimEnd(),
        suffix: buffer.readUInt8(start + 15),
        group: (buffer.readUInt16BE(start + 16) & 0x8000) !== 0,
      });
    }
    return names;
  } catch {
    return [];
  }
}

/**
 * One wildcard NBSTAT to port 137. A silent host is
 * `{open:false, failure:"timeout"}`, not a rejection.
 */
export async function probeNbstat(
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<NbstatObservation> {
  signal?.throwIfAborted();
  try {
    const answer = await udpOne(host, NETBIOS_PORT, nbstatRequest(), timeoutMs, signal);
    if (answer.reply === undefined) {
      return { open: false, failure: answer.failure ?? "timeout", names: [] };
    }
    return { open: true, names: decodeNbstatResponse(answer.reply) };
  } finally {
    signal?.throwIfAborted();
  }
}
