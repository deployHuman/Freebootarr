/**
 * Which network to offer a person before they have typed anything.
 *
 * A scan form that opens empty asks the user to know their own subnet, which is
 * exactly the knowledge nobody keeps in their head. Four sources know better, in
 * descending order of how much they mean:
 *
 * 1. **The address this page was opened on.** A browser that reached the server at
 *    `192.168.1.50:8484` typed that address, and it is a LAN address even when a
 *    published port means the server only ever sees a forwarded connection. This
 *    is the strongest signal because the person demonstrably reaches it.
 * 2. **A router that answered.** The one active signal, and the one that survives
 *    a container published on a loopback port: `gateway.ts` connects to the
 *    addresses home routers ship with, and an answer places the LAN even when
 *    this process holds only a `172.x` address. It is supplied by the caller
 *    rather than gathered here, so this module stays a test over data.
 * 3. **The peer address of the request.** Works when the request arrives
 *    unprejudiced; inside a bridge container it is usually the Docker gateway, so
 *    it is checked against the container ranges before being believed.
 * 4. **The server's own private interface.** In a bridge container that is
 *    `172.17.0.0/16`-shaped: a real network, but our own — scanning it finds the
 *    host and nothing else.
 *
 * Below all four is the **common home network** list: fixed ranges derived from
 * the same router addresses, offered as a picker when nothing answered. It is a
 * shortlist, not a guess, and the person still chooses it.
 *
 * The rule the module exists for: **a suggestion says where it came from.** A
 * pre-filled target a person cannot account for is worse than an empty box,
 * because they will scan a stranger's range believing the server knows something.
 * So every candidate carries its source and a sentence, and the caller shows the
 * sentence.
 *
 * Nothing here reads the network: `os.networkInterfaces()` and the request are
 * gathered by the route and passed in, and a router answer arrives as data, so
 * every rule below is a test over data.
 */

import { GATEWAY_CANDIDATES, type GatewayAnswer } from "./gateway.js";

/** The narrowest range a scan of a home LAN should offer. */
const MAX_PREFIX = 24;

export const SCAN_TARGET_SOURCES = [
  /** The address the dashboard was opened on. */
  "opened-on",
  /** A known router address that answered when the caller asked. */
  "gateway",
  /** The peer address of this request. */
  "request-peer",
  /** This process's own private interface. */
  "own-interface",
] as const;
export type ScanTargetSource = (typeof SCAN_TARGET_SOURCES)[number];

export interface ScanTargetCandidate {
  /** A `/24`-bounded private range, e.g. `192.168.1.0/24`. */
  readonly target: string;
  readonly source: ScanTargetSource;
  /** One sentence a person can read under the field. */
  readonly detail: string;
  /**
   * False when this range is the container's own network rather than the LAN the
   * person is on: scanning it finds the host and nothing else.
   */
  readonly useful: boolean;
}

export interface ScanTargetInput {
  /** The `Host` header, which may carry a port. */
  readonly hostHeader?: string | undefined;
  /** `request.socket.remoteAddress`, which may be an IPv6-mapped IPv4 literal. */
  readonly peerAddress?: string | undefined;
  /** `os.networkInterfaces()`, flattened: the addresses this process holds. */
  readonly interfaces?: readonly { readonly address: string; readonly internal: boolean }[] | undefined;
  /**
   * The best answer a router probe got, when one was run.
   *
   * It is optional so the passive route keeps its old shape: without a probe the
   * candidate list is exactly what the request and the interfaces say.
   */
  readonly gateway?: GatewayAnswer | undefined;
  /**
   * Every router that answered, so a network found through its own address can
   * be scanned alongside the one the person came from. The single `gateway`
   * above stays for callers that only kept the best answer.
   */
  readonly gateways?: readonly GatewayAnswer[] | undefined;
}

/** One range the picker may offer, and why a person might recognise it. */
export interface ScanTargetChoice {
  readonly target: string;
  /** Which routers or systems usually hold that range. */
  readonly label: string;
}

/** Docker's own default address pools, which are never the user's LAN. */
const CONTAINER_RANGES: readonly (readonly number[])[] = [
  [172, 17],
  [172, 18],
  [172, 19],
  [172, 20],
  [10, 88],
];

function octets(text: string): number[] | null {
  const parts = text.trim().split(".");
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return numbers;
}

/**
 * The IPv4 literal in a value that may be a URL host, an `IP:port`, a bracketed
 * literal or an IPv6-mapped address (`::ffff:192.168.1.5`).
 *
 * Deliberately narrow: it returns null rather than guessing, because a hostname
 * tells us nothing about a subnet and inventing one would be a lie the person
 * cannot see.
 */
export function ipv4Of(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  const text = mapped === null ? trimmed.replace(/^\[|\]$/g, "") : (mapped[1] ?? "");
  const withoutPort = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(text)?.[1];
  if (withoutPort === undefined) return null;
  return octets(withoutPort) === null ? null : withoutPort;
}

function isPrivate(parts: readonly number[]): boolean {
  const [first, second] = parts;
  if (first === undefined || second === undefined) return false;
  if (first === 10) return true;
  if (first === 192 && second === 168) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  return false;
}

function isContainerRange(parts: readonly number[]): boolean {
  return CONTAINER_RANGES.some(
    (prefix) => parts[0] === prefix[0] && parts[1] === prefix[1],
  );
}

/** The `/24` a private address belongs to, or null for anything else. */
export function networkOf(address: string): string | null {
  const parts = octets(address);
  if (parts === null || !isPrivate(parts)) return null;
  const [first, second, third] = parts;
  return `${first}.${second}.${third}.0/${MAX_PREFIX}`;
}

function candidateOf(
  address: string | null,
  source: ScanTargetSource,
  detail: (target: string, container: boolean) => string,
): ScanTargetCandidate | null {
  if (address === null) return null;
  const target = networkOf(address);
  if (target === null) return null;
  const parts = octets(address) ?? [];
  const container = isContainerRange(parts);
  return { target, source, detail: detail(target, container), useful: !container };
}

function gatewayCandidateOf(answer: GatewayAnswer): ScanTargetCandidate | null {
  const target = networkOf(answer.host);
  if (target === null) return null;
  return {
    target,
    source: "gateway",
    detail:
      answer.via === "open"
        ? `${answer.host}:${answer.port} answered, so your devices are on ${target}.`
        : `${answer.host} refused port ${answer.port}, so a device is there — ` +
          `your devices are on ${target}.`,
    useful: true,
  };
}

/**
 * Every range worth offering, best first, deduped by target.
 *
 * A loopback address is skipped entirely: `127.0.0.0/24` is a real range and a
 * scan of it is a scan of nothing, so offering it would be a button that cannot
 * succeed.
 */
export function suggestScanTargets(input: ScanTargetInput): readonly ScanTargetCandidate[] {
  const found: ScanTargetCandidate[] = [];

  const openedOn = candidateOf(
    ipv4Of(input.hostHeader),
    "opened-on",
    (target, container) =>
      container
        ? `You opened this on ${target}, which is Docker's own network — the only device on it is this server. ` +
          "The range to scan is the one your own computer is on: check its address (ipconfig on Windows, " +
          "ifconfig or ip a on Linux and macOS) and scan that /24 instead."
        : `You opened this page on ${target}, so that is your network.`,
  );
  if (openedOn !== null && openedOn.target !== null) found.push(openedOn);

  const peer = candidateOf(
    ipv4Of(input.peerAddress),
    "request-peer",
    (target, container) =>
      container
        ? `This request arrived from ${target}, which is Docker's own network rather than your LAN. ` +
          "A published port is forwarded by Docker, so this server never sees the address your browser " +
          "used; enter the /24 your own computer is on (ipconfig, ifconfig or ip a)."
        : `This request arrived from ${target}.`,
  );
  if (peer !== null) found.push(peer);

  // A router that answered is active evidence: the range it sits on is real even
  // when this process only holds a container address.
  for (const answer of [
    ...(input.gateway === undefined ? [] : [input.gateway]),
    ...(input.gateways ?? []),
  ]) {
    const candidate = gatewayCandidateOf(answer);
    if (candidate !== null) found.push(candidate);
  }

  for (const entry of input.interfaces ?? []) {
    if (entry.internal) continue;
    const own = candidateOf(
      entry.address,
      "own-interface",
      (target) => `This server holds an address on ${target}.`,
    );
    if (own !== null) found.push(own);
    break;
  }

  const seen = new Set<string>();
  return found.filter((candidate) => {
    if (seen.has(candidate.target)) return false;
    seen.add(candidate.target);
    return true;
  });
}

/**
 * The ranges one scan may include, best evidence first.
 *
 * Only ranges that are actually useful: the container's own network is excluded,
 * and so is anything a request only appeared to come from. The caller caps the
 * list, because every range multiplies the hosts one sweep touches.
 */
export function discoveredScanTargets(
  input: ScanTargetInput,
  limit: number,
): readonly ScanTargetCandidate[] {
  return suggestScanTargets(input)
    .filter((candidate) => candidate.useful)
    .slice(0, Math.max(1, limit));
}

/**
 * The one range to pre-fill, and what to say about it.
 *
 * A useful candidate wins over an earlier useless one, because the container's
 * own range is not what the person came here to scan. When only useless
 * candidates exist the first is still returned — with `useful: false` and its own
 * sentence — so the form is filled rather than empty, and the reason it will find
 * little is on screen instead of discovered.
 */
export function suggestedScanTarget(input: ScanTargetInput): ScanTargetCandidate | null {
  const candidates = suggestScanTargets(input);
  return candidates.find((candidate) => candidate.useful) ?? candidates[0] ?? null;
}

/**
 * The fixed shortlist a person can pick from when nothing could be detected.
 *
 * Derived from the router addresses rather than typed a second time, so the
 * picker cannot offer a network the probe never checks for. Duplicates collapse
 * on the range: `192.168.1.1` and `192.168.1.254` are one network, and the first
 * (more common) label speaks for both.
 */
export function commonScanTargets(): readonly ScanTargetChoice[] {
  const seen = new Set<string>();
  const choices: ScanTargetChoice[] = [];
  for (const candidate of GATEWAY_CANDIDATES) {
    const target = networkOf(candidate.host);
    if (target === null || seen.has(target)) continue;
    seen.add(target);
    choices.push({ target, label: candidate.label });
  }
  return choices;
}
