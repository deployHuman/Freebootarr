/**
 * Asking the router which network we are on.
 *
 * The passive signals in `network.ts` fail exactly where this product is usually
 * deployed: a container published on a loopback port never sees the browser's
 * address, and a Proxmox or Docker host hides the LAN behind one NAT hop. The
 * person then gets a container range and a sentence telling them to look up their
 * own subnet — honest, and useless to anyone who does not keep it in their head.
 *
 * There is one thing that still knows the LAN from inside that container: the
 * router. In practice, a bridge container's egress
 * is masqueraded and unrestricted, so a plain TCP connection to the LAN gateway
 * works even though the container holds a `172.x` address.
 *
 * Three deliberate choices:
 *
 * 1. **TCP, not ICMP.** Node has no ICMP without a raw socket and root, and a
 *    router that answers neither ping nor a connect is not detectable by either.
 *    A TCP connect to the web interface needs no privilege, and a *refused*
 *    connection is still evidence: a TCP RST came back, so a host holds that
 *    address.
 * 2. **A fixed list, not a range.** These are the addresses home routers
 *    actually ship with, in rough order of how often. There is no loop over a
 *    subnet and nothing a caller can widen, so "find my router" is not a scan of
 *    the user's network — it is ten connections to ten known addresses.
 * 3. **Every attempt is recorded.** The report lists each `host:port` tried, so a
 *    person can see what was touched even when nothing answered.
 *
 * An answer says the subnet exists, not that the host is the router: the list is
 * made of router addresses, but a printer at one of them is enough to place the
 * LAN. That is the fact a scan target needs.
 */

import { createConnection } from "node:net";

import { CONFIG } from "../config/index.js";

/** One address a home router commonly holds, and the gear it usually belongs to. */
export interface GatewayCandidate {
  readonly host: string;
  readonly label: string;
}

/**
 * The fixed list. Its order is the reporting order, and it is one home for both
 * the probe and the "common home networks" picker: the picker derives its ranges
 * from these addresses, so it cannot offer a network nobody checked for.
 */
export const GATEWAY_CANDIDATES: readonly GatewayCandidate[] = [
  { host: "192.168.1.1", label: "most home routers" },
  { host: "192.168.0.1", label: "D-Link, Netgear, many ISP routers" },
  { host: "192.168.1.254", label: "BT Home Hub, some ISP routers" },
  { host: "192.168.178.1", label: "AVM FRITZ!Box" },
  { host: "192.168.86.1", label: "Google and Nest Wifi" },
  { host: "192.168.68.1", label: "TP-Link Deco and mesh systems" },
  { host: "192.168.50.1", label: "Asus and some mesh systems" },
  { host: "192.168.2.1", label: "Belkin and some ISP routers" },
  { host: "10.0.0.1", label: "Asus, Netgear and pfSense" },
  { host: "10.0.1.1", label: "some ISP routers and mesh systems" },
];

/**
 * The ports a router's own UI answers on. Both are tried because a router that
 * redirects `http` to `https` may still refuse the plain port before it answers.
 */
export const GATEWAY_PORTS: readonly number[] = [80, 443];

/** What one connection proved: the port opened, or the host refused it. */
export type GatewayEvidence = "open" | "refused" | null;

/** One address that answered, with the strongest evidence about it. */
export interface GatewayAnswer {
  readonly host: string;
  readonly port: number;
  /** `open` is a web UI; `refused` is a TCP RST, which still names a live host. */
  readonly via: "open" | "refused";
  readonly label: string;
}

/** One connection, injectable so every rule below is a test over data. */
export type GatewayConnect = (
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<GatewayEvidence>;

export interface GatewayProbeOptions {
  readonly candidates?: readonly GatewayCandidate[] | undefined;
  readonly ports?: readonly number[] | undefined;
  /** Per-connection timeout; defaults to `discovery.timeout_ms`. */
  readonly timeoutMs?: number | undefined;
  /** Hosts probed at once; defaults to `discovery.concurrency`. */
  readonly concurrency?: number | undefined;
  readonly connect?: GatewayConnect | undefined;
  readonly now?: (() => number) | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** The whole probe, including what it touched, so the report is auditable. */
export interface GatewayProbeReport {
  /** Every `host:port` the probe attempted, sorted for a stable report. */
  readonly probed: readonly string[];
  /** Every address that answered, best evidence first. */
  readonly answers: readonly GatewayAnswer[];
  readonly ports: readonly number[];
  readonly durationMs: number;
}

/**
 * One TCP connect, classified.
 *
 * A timer is a "did not answer" observation, not a rejection: only the caller's
 * abort rejects, because a cancellation is nobody waiting for the answer.
 */
export function defaultGatewayConnect(
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<GatewayEvidence> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let settled = false;
    const socket = (() => {
      try {
        return createConnection({ host, port });
      } catch {
        return null;
      }
    })();
    if (socket === null) {
      resolve(null);
      return;
    }

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const reason: unknown = signal?.reason;
      reject(reason instanceof Error ? reason : new DOMException("This operation was aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (evidence: GatewayEvidence): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(evidence);
    };

    socket.setTimeout(timeoutMs, () => finish(null));
    socket.on("connect", () => finish("open"));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      // Only a refusal proves the address is live. `EHOSTUNREACH`, `ETIMEDOUT`
      // and the rest mean the probe learned nothing.
      finish(error.code === "ECONNREFUSED" ? "refused" : null);
    });
  });
}

/**
 * Try each known router address, in parallel across hosts and sequentially across
 * that host's ports.
 *
 * A host stops at the first open port, because that is the strongest answer it
 * can give; a refusal keeps trying the next port in case the other one is the
 * web UI. The returned answers put an open port above a refusal, then the
 * candidate's own order, so the suggestion is stable across runs.
 */
export async function probeGateways(
  options: GatewayProbeOptions = {},
): Promise<GatewayProbeReport> {
  const { signal } = options;
  signal?.throwIfAborted();
  const now = options.now ?? Date.now;
  const started = now();
  const candidates = options.candidates ?? GATEWAY_CANDIDATES;
  const ports = options.ports ?? GATEWAY_PORTS;
  const timeoutMs = options.timeoutMs ?? CONFIG.discovery.timeoutMs.default;
  const connect = options.connect ?? defaultGatewayConnect;
  const limit = Math.max(1, options.concurrency ?? CONFIG.discovery.concurrency.default);

  const probed: string[] = [];
  const answers: GatewayAnswer[] = [];
  let next = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      signal?.throwIfAborted();
      const candidate = candidates[next];
      next += 1;
      if (candidate === undefined) return;

      let refusedPort: number | null = null;
      for (const port of ports) {
        signal?.throwIfAborted();
        probed.push(`${candidate.host}:${port}`);
        const evidence = await connect(candidate.host, port, timeoutMs, signal);
        if (evidence === "open") {
          answers.push({ host: candidate.host, port, via: "open", label: candidate.label });
          refusedPort = null;
          break;
        }
        if (evidence === "refused") refusedPort ??= port;
      }
      if (refusedPort !== null) {
        answers.push({
          host: candidate.host,
          port: refusedPort,
          via: "refused",
          label: candidate.label,
        });
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(1, candidates.length)) }, worker),
  );
  signal?.throwIfAborted();

  const rank = new Map(candidates.map((candidate, index) => [candidate.host, index]));
  answers.sort((left, right) => {
    if (left.via !== right.via) return left.via === "open" ? -1 : 1;
    return (rank.get(left.host) ?? 0) - (rank.get(right.host) ?? 0);
  });

  return {
    probed: [...probed].sort(),
    answers,
    ports,
    durationMs: now() - started,
  };
}
