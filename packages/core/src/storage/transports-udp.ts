/**
 * The shared UDP exchange beneath NBSTAT, mDNS and the NFS portmapper calls.
 * One datagram batch, collect what the target's own address sends back, never
 * reject except on the caller's abort.
 */

import { createSocket, type Socket as DgramSocket } from "node:dgram";

import { abortReason, failureCode } from "./errors.js";

export const MAX_UDP_DATAGRAM_BYTES = 2_048;

/** The most datagrams one short exchange keeps; a flood becomes bounded work. */
export const MAX_UDP_REPLIES = 64;

export interface UdpReply {
  readonly data: Buffer;
  readonly from: string;
}

export interface UdpOutcome {
  readonly replies: readonly UdpReply[];
  readonly failure?: string | undefined;
}

export interface UdpOptions {
  /** Stop after the first answer (one RPC exchange) instead of waiting out the timer. */
  readonly untilFirst?: boolean | undefined;
  /** Where the query goes when it is not the host itself (mDNS multicast). */
  readonly sendTo?: string | undefined;
  /** A mDNS unicast reply may leave from an ephemeral port; match the address only. */
  readonly matchPort?: boolean | undefined;
}

/**
 * Send one or more datagrams and collect what the target's own address sends
 * back before the timer fires. Never rejects except on the caller's abort.
 */
export function udpExchange(
  host: string,
  port: number,
  payloads: readonly Buffer[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
  options: UdpOptions = {},
): Promise<UdpOutcome> {
  const sendTo = options.sendTo ?? host;
  const matchPort = options.matchPort ?? true;
  const untilFirst = options.untilFirst ?? false;
  return new Promise<UdpOutcome>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const replies: UdpReply[] = [];
    let socket: DgramSocket;
    try {
      socket = createSocket({ type: host.includes(":") ? "udp6" : "udp4" });
    } catch (error) {
      resolve({ replies: [], failure: failureCode(error) });
      return;
    }

    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      try {
        socket.close();
      } catch {
        // The socket never bound, or the error already closed it.
      }
    };
    const finish = (failure?: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ replies, ...(failure === undefined ? {} : { failure }) });
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    timer = setTimeout(() => finish("timeout"), Math.max(0, timeoutMs));
    socket.on("message", (message: Buffer, rinfo: { address: string; port: number }) => {
      if (settled) return;
      if (rinfo.address !== host || (matchPort && rinfo.port !== port)) return;
      if (replies.length >= MAX_UDP_REPLIES) return;
      replies.push({
        data: Buffer.from(message.subarray(0, MAX_UDP_DATAGRAM_BYTES)),
        from: rinfo.address,
      });
      if (untilFirst || replies.length >= MAX_UDP_REPLIES) finish();
    });
    socket.on("error", (error: Error) => finish(failureCode(error)));
    for (const payload of payloads) {
      try {
        socket.send(payload, port, sendTo, (error: Error | null) => {
          if (error !== null) finish(failureCode(error));
        });
      } catch (error) {
        finish(failureCode(error));
        break;
      }
    }
  });
}

export interface UdpAnswer {
  readonly reply?: Buffer | undefined;
  readonly failure?: string | undefined;
}

export async function udpOne(
  host: string,
  port: number,
  payload: Buffer,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<UdpAnswer> {
  const outcome = await udpExchange(host, port, [payload], timeoutMs, signal, {
    untilFirst: true,
  });
  const first = outcome.replies[0];
  if (first === undefined) return { failure: outcome.failure ?? "timeout" };
  return { reply: first.data };
}
