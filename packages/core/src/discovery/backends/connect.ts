/**
 * The built-in backend: one TCP connect per host and port.
 *
 * A connect is the unprivileged SYN check: an open port completes the handshake,
 * a closed one answers with a reset, and a dropped packet is `unknown`. The
 * backend owns the two bounds — a global in-flight pool and a per-host cap — so
 * one device never sees the whole budget at once. It emits every port it tried;
 * a timeout is `unknown`, never `closed`, and the sweep decides what an unknown
 * means rather than the transport.
 */

import { createConnection } from "node:net";

import { CONFIG } from "../../config/index.js";
import { ObservationQueue } from "./queue.js";
import type { PortObservation, PortScanBackend, PortScanRequest, PortState } from "./types.js";

/** One TCP connect, classified. A caller abort rejects; a timeout is `unknown`. */
export type PortConnect = (
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<PortState>;

/**
 * The default connect. `ECONNREFUSED` is proof of a live host on a closed port;
 * `EHOSTUNREACH`, a timer and everything else are `unknown`, because Docker's
 * NAT turns an absent host's ARP failure into `ECONNREFUSED` after about three
 * seconds — the caller's short timeout cuts that before it can be mistaken for
 * a reset from the target.
 */
export const defaultPortConnect: PortConnect = (host, port, timeoutMs, signal) => {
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
      resolve("unknown");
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

    const finish = (state: PortState): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(state);
    };

    socket.setTimeout(timeoutMs, () => finish("unknown"));
    socket.once("connect", () => finish("open"));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      finish(error.code === "ECONNREFUSED" ? "closed" : "unknown");
    });
  });
};

export interface ConnectBackendOptions {
  /** How many connects may be in flight across the whole sweep. */
  readonly concurrency?: number | undefined;
  /** How many may go to one host at once. */
  readonly perHost?: number | undefined;
  /** Injectable for tests and for a future transport. */
  readonly connect?: PortConnect | undefined;
}

/** The built-in backend, with the catalogue's ports supplied by the caller. */
export function createConnectBackend(options: ConnectBackendOptions = {}): PortScanBackend {
  const concurrency = Math.max(1, options.concurrency ?? CONFIG.discovery.probes.default);
  const perHost = Math.max(1, options.perHost ?? CONFIG.discovery.perHost.default);
  const connect = options.connect ?? defaultPortConnect;

  return {
    id: "connect",
    async available(): Promise<string | null> {
      return null;
    },
    scan(request: PortScanRequest): AsyncIterable<PortObservation> {
      return scanConnect(request, concurrency, perHost, connect);
    },
  };
}

async function* scanConnect(
  request: PortScanRequest,
  concurrency: number,
  perHost: number,
  connect: PortConnect,
): AsyncIterable<PortObservation> {
  const queue = new ObservationQueue();
  const deadline = Date.now() + Math.max(1, request.deadlineMs);
  let active = 0;
  const activeOnHost = new Map<string, number>();
  const waiters: Array<() => void> = [];
  const wake = (): void => {
    for (const waiter of waiters.splice(0)) waiter();
  };
  const acquire = async (host: string): Promise<void> => {
    while (active >= concurrency || (activeOnHost.get(host) ?? 0) >= perHost) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    active += 1;
    activeOnHost.set(host, (activeOnHost.get(host) ?? 0) + 1);
  };
  const release = (host: string): void => {
    active -= 1;
    const left = (activeOnHost.get(host) ?? 1) - 1;
    if (left <= 0) activeOnHost.delete(host);
    else activeOnHost.set(host, left);
    wake();
  };

  const tasks: Promise<void>[] = [];
  for (const host of request.hosts) {
    for (const port of request.ports) {
      tasks.push(
        (async () => {
          await acquire(host);
          try {
            request.signal?.throwIfAborted();
            if (Date.now() >= deadline) {
              queue.push({ host, port, state: "unknown", detail: "deadline" });
              return;
            }
            const state = await connect(host, port, request.timeoutMs, request.signal);
            queue.push({ host, port, state });
          } finally {
            release(host);
          }
        })(),
      );
    }
  }

  void Promise.all(tasks).then(
    () => queue.close(),
    (error: unknown) => queue.fail(error),
  );
  yield* queue;
}
