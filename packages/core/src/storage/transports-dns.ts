/**
 * DNS name decoding shared by the NBSTAT and mDNS decoders: label walking with
 * compression pointers skipped (NBSTAT) or followed (mDNS), bounded against
 * pointer loops.
 */

export const DNS_HEADER_BYTES = 12;

/** The offset after one encoded name; pointers are skipped, not followed. */
export function skipDnsName(buffer: Buffer, start: number): number | null {
  let offset = start;
  for (let hops = 0; hops < 128; hops += 1) {
    if (offset >= buffer.length) return null;
    const length = buffer.readUInt8(offset);
    if ((length & 0xc0) === 0xc0) {
      return offset + 1 < buffer.length ? offset + 2 : null;
    }
    if ((length & 0xc0) !== 0) return null;
    if (length === 0) return offset + 1;
    offset += 1 + length;
    if (offset > buffer.length) return null;
  }
  return null;
}

export interface DnsName {
  readonly name: string;
  readonly next: number;
}

/** A name with compression pointers followed, bounded against pointer loops. */
export function readDnsName(buffer: Buffer, start: number): DnsName | null {
  const labels: string[] = [];
  let offset = start;
  let next = -1;
  let total = 0;
  for (let hops = 0; hops < 128; hops += 1) {
    if (offset >= buffer.length) return null;
    const length = buffer.readUInt8(offset);
    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= buffer.length) return null;
      if (next === -1) next = offset + 2;
      const pointer = ((length & 0x3f) << 8) | buffer.readUInt8(offset + 1);
      if (pointer >= buffer.length) return null;
      offset = pointer;
      continue;
    }
    if ((length & 0xc0) !== 0) return null;
    if (length === 0) {
      if (next === -1) next = offset + 1;
      return { name: labels.join("."), next };
    }
    const labelStart = offset + 1;
    const labelEnd = labelStart + length;
    if (labelEnd > buffer.length) return null;
    total += length + 1;
    if (total > 255) return null;
    labels.push(buffer.subarray(labelStart, labelEnd).toString("latin1"));
    offset = labelEnd;
  }
  return null;
}
