/**
 * NDJSON progress streams, shared by the routes that offer one.
 *
 * A dashboard that wants to show a long sweep as it runs asks for NDJSON; the
 * plain JSON body is unchanged for the CLI and for any caller that does not opt
 * in. The framing is one JSON value per line.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

/** Whether the caller asked for a progress stream instead of one JSON body. */
export function wantsNdjson(request: IncomingMessage): boolean {
  const accept = request.headers.accept;
  const value = Array.isArray(accept) ? accept.join(",") : (accept ?? "");
  return value.includes("application/x-ndjson");
}

interface StreamState {
  /** The newest line that arrived while the socket was above its high-water mark. */
  pending: string | null;
  waiting: boolean;
}

const streams = new WeakMap<ServerResponse, StreamState>();

/**
 * One NDJSON line, unless the client has already gone away.
 *
 * A progress stream is advisory: when the client stops reading, only the newest
 * line is kept until `drain`, so a stalled reader costs one frame instead of
 * the whole remaining run. The last line written is the final report, so it is
 * the one that survives.
 */
export function writeNdjsonLine(response: ServerResponse, line: unknown): void {
  if (response.destroyed || response.writableEnded) return;
  const frame = `${JSON.stringify(line)}\n`;
  const existing = streams.get(response);
  const state: StreamState = existing ?? { pending: null, waiting: false };
  if (existing === undefined) {
    streams.set(response, state);
    response.once("close", () => {
      state.pending = null;
      state.waiting = false;
      streams.delete(response);
    });
  }
  if (state.waiting) {
    state.pending = frame;
    return;
  }
  if (response.write(frame)) return;
  state.waiting = true;
  const drain = (): void => {
    state.waiting = false;
    const next = state.pending;
    state.pending = null;
    if (next === null || response.destroyed || response.writableEnded) return;
    if (!response.write(next)) {
      state.waiting = true;
      response.once("drain", drain);
    }
  };
  response.once("drain", drain);
}
