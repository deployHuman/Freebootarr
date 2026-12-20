/**
 * mDNS: the two PTR questions to the multicast group, the response decoder and
 * the UDP probe.
 */

import type { MdnsObservation } from "./observations.js";
import { DNS_HEADER_BYTES, readDnsName } from "./transports-dns.js";
import { udpExchange } from "./transports-udp.js";

const MDNS_ADDRESS = "224.0.0.251";
const MDNS_PORT = 5353;

export interface MdnsAnswer {
  readonly services: readonly string[];
  readonly hostname?: string | undefined;
  readonly addresses: readonly string[];
}

/** One PTR question with mDNS's unicast-response bit set (class 0x8001). */
function mdnsPtrQuery(name: string): Buffer {
  const parts: Buffer[] = [];
  const header = Buffer.alloc(DNS_HEADER_BYTES);
  header.writeUInt16BE(1, 4);
  parts.push(header);
  for (const label of name.split(".").filter((part) => part.length > 0).slice(0, 32)) {
    const bytes = Buffer.from(label, "latin1").subarray(0, 63);
    parts.push(Buffer.from([bytes.length]), bytes);
  }
  parts.push(Buffer.from([0x00]));
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(12, 0); // PTR
  tail.writeUInt16BE(0x8001, 2); // QU + IN
  parts.push(tail);
  return Buffer.concat(parts);
}

/**
 * A DNS response read as evidence: PTR targets name services, the first SRV
 * target names the host, and A records give its addresses.
 *
 * TXT is skipped on purpose — the measured `_device-info._tcp` model is a
 * cosmetic Avahi record and the plan forbids reporting it — and every count,
 * label and pointer is bounded, so a malformed packet is an empty answer.
 */
export function decodeMdnsResponse(buffer: Buffer): MdnsAnswer {
  const empty = (): MdnsAnswer => ({ services: [], addresses: [] });
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length < DNS_HEADER_BYTES) return empty();
    const questionCount = buffer.readUInt16BE(4);
    const answerCount = buffer.readUInt16BE(6);
    const authorityCount = buffer.readUInt16BE(8);
    const additionalCount = buffer.readUInt16BE(10);
    const recordCount = answerCount + authorityCount + additionalCount;
    if (questionCount > 64 || recordCount > 128) return empty();
    let offset = DNS_HEADER_BYTES;
    for (let index = 0; index < questionCount; index += 1) {
      const question = readDnsName(buffer, offset);
      if (question === null || question.next + 4 > buffer.length) return empty();
      offset = question.next + 4;
    }
    const services: string[] = [];
    const addresses: string[] = [];
    let hostname: string | undefined;
    for (let index = 0; index < recordCount; index += 1) {
      const record = readDnsName(buffer, offset);
      if (record === null || record.next + 10 > buffer.length) return empty();
      const type = buffer.readUInt16BE(record.next);
      const dataLength = buffer.readUInt16BE(record.next + 8);
      const dataStart = record.next + 10;
      const dataEnd = dataStart + dataLength;
      if (dataEnd > buffer.length) return empty();
      if (type === 12) {
        const target = readDnsName(buffer, dataStart);
        if (target !== null && target.name.startsWith("_") && !services.includes(target.name)) {
          services.push(target.name);
        }
      } else if (type === 33) {
        if (dataLength >= 7) {
          const target = readDnsName(buffer, dataStart + 6);
          if (target !== null && target.name.length > 0 && hostname === undefined) {
            hostname = target.name;
          }
        }
      } else if (type === 1 && dataLength === 4) {
        const address = `${buffer.readUInt8(dataStart)}.${buffer.readUInt8(dataStart + 1)}.${buffer.readUInt8(dataStart + 2)}.${buffer.readUInt8(dataStart + 3)}`;
        if (!addresses.includes(address)) addresses.push(address);
      }
      offset = dataEnd;
    }
    return {
      services,
      ...(hostname === undefined ? {} : { hostname }),
      addresses,
    };
  } catch {
    return empty();
  }
}

/**
 * Two PTR questions to the mDNS multicast group, both marked unicast-response,
 * and every answer the host sends back before the timer is decoded.
 */
export async function probeMdnsServices(
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<MdnsObservation> {
  signal?.throwIfAborted();
  try {
    const outcome = await udpExchange(
      host,
      MDNS_PORT,
      [
        mdnsPtrQuery("_services._dns-sd._udp.local"),
        mdnsPtrQuery("_smb._tcp.local"),
      ],
      timeoutMs,
      signal,
      { sendTo: MDNS_ADDRESS, matchPort: false },
    );
    if (outcome.replies.length === 0) {
      return {
        open: false,
        failure: outcome.failure ?? "timeout",
        services: [],
        addresses: [],
      };
    }
    const services = new Set<string>();
    const addresses = new Set<string>();
    let hostname: string | undefined;
    for (const reply of outcome.replies) {
      const answer = decodeMdnsResponse(reply.data);
      for (const service of answer.services) services.add(service);
      for (const address of answer.addresses) addresses.add(address);
      if (hostname === undefined && answer.hostname !== undefined) hostname = answer.hostname;
    }
    return {
      open: true,
      services: [...services],
      ...(hostname === undefined ? {} : { hostname }),
      addresses: [...addresses],
    };
  } finally {
    signal?.throwIfAborted();
  }
}
