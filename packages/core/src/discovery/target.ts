/**
 * Which targets a scan may touch.
 *
 * A scan is only allowed to probe an address the person could own: the private
 * ranges, one /24 at most, and the shapes a typo is checked against what they
 * typed. Nothing here knows about ports or products.
 */

import { CONFIG } from "../config/index.js";

/** Signatures never reach a public address, whatever a caller asks for. */
const PRIVATE_RANGES: readonly { readonly prefix: readonly number[]; readonly bits: number }[] = [
  { prefix: [10], bits: 8 },
  { prefix: [172, 16], bits: 12 },
  { prefix: [192, 168], bits: 16 },
  { prefix: [127], bits: 8 },
  { prefix: [169, 254], bits: 16 },
];

function octets(host: string): number[] | null {
  const parts = host.trim().split(".");
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return numbers;
}

/** Whether an address is one the user could plausibly own. */
export function isPrivateAddress(host: string): boolean {
  const parts = octets(host);
  if (parts === null) return false;
  for (const range of PRIVATE_RANGES) {
    const matches = range.prefix.every((value, index) => parts[index] === value);
    if (matches && range.bits >= range.prefix.length * 8) return true;
    // `172.16.0.0/12` is the one range whose second octet is not fixed.
    if (range.prefix[0] === 172 && range.prefix.length === 2 && parts[0] === 172) {
      const second = parts[1];
      if (second !== undefined && second >= 16 && second <= 31) return true;
    }
  }
  return false;
}

/** Why a target is refused, with the private shapes a typo can be checked against. */
function privateRefusal(value: string): RangeError {
  return new RangeError(
    `${value} is not a private address; a scan only touches private networks such as ` +
      "192.168.x.x, 10.x.x.x and 172.16-31.x.x",
  );
}

/**
 * The hosts a scan will touch, from one address or a `/24`-or-smaller prefix.
 *
 * A bare address scans one host. A prefix is capped at `/24` — 254 hosts — because
 * a `/16` is somebody's whole university, and the sweep has no business there. The
 * cap is a constant, not a setting: a scan that can be widened by a setting is a
 * scan that will be.
 */
export function expandHosts(target: string): string[] {
  const trimmed = target.trim();
  const slash = trimmed.indexOf("/");
  if (slash === -1) {
    if (!isPrivateAddress(trimmed)) {
      throw privateRefusal(trimmed);
    }
    return [trimmed];
  }

  const base = trimmed.slice(0, slash);
  const bits = Number(trimmed.slice(slash + 1));
  if (!Number.isInteger(bits) || bits < 24 || bits > 32) {
    throw new RangeError("a scan target must be a /24 or smaller; a wider range is not ours to probe");
  }
  const parts = octets(base);
  if (parts === null) throw new RangeError(`${base} is not an IPv4 address`);
  if (!isPrivateAddress(base)) {
    throw privateRefusal(base);
  }

  const first = parts.slice(0, 3);
  const lastOctet = parts[3] ?? 0;
  if (bits === 32) {
    // A /32 names one device; it is not a network with a broadcast address.
    return [`${first.join(".")}.${lastOctet}`];
  }
  const size = 2 ** (32 - bits);
  // A host in the range may be typed with a host offset (`…/25` at `.130`).
  // The network address is what the range starts from.
  const networkLast = Math.floor(lastOctet / size) * size;
  if (bits === 31) {
    // RFC 3021: both addresses on a /31 are usable.
    return [`${first.join(".")}.${networkLast}`, `${first.join(".")}.${networkLast + 1}`];
  }
  const out: string[] = [];
  for (let offset = 1; offset <= size - 2; offset += 1) {
    out.push(`${first.join(".")}.${networkLast + offset}`);
  }
  return out;
}

/**
 * The hosts a scan will touch, with the configured cap applied.
 *
 * The route calls this before it starts a streamed response, so a wide range is
 * a 400 before the first byte rather than an error in the middle of a stream.
 */
export function scanHosts(target: string): string[] {
  const hosts = expandHosts(target);
  const cap = CONFIG.discovery.maxHosts.default;
  if (hosts.length > cap) {
    throw new RangeError(`a scan covers at most ${cap} hosts; ${hosts.length} were asked for`);
  }
  return hosts;
}

/**
 * The hosts several targets cover, deduped and still bounded.
 *
 * A discovery scan may name more than one network — the one the request came
 * from plus any router that answered — but the bound is per target and on the
 * count, so a caller cannot turn it into a sweep of everything.
 */
export function scanHostsForTargets(targets: readonly string[]): string[] {
  if (targets.length === 0) {
    throw new RangeError("a scan needs at least one target");
  }
  const maxTargets = CONFIG.discovery.maxTargets.default;
  if (targets.length > maxTargets) {
    throw new RangeError(`a scan covers at most ${maxTargets} networks; ${targets.length} were asked for`);
  }
  const seen = new Set<string>();
  const hosts: string[] = [];
  for (const target of targets) {
    for (const host of scanHosts(target)) {
      if (seen.has(host)) continue;
      seen.add(host);
      hosts.push(host);
    }
  }
  return hosts;
}
