/**
 * The Server-Sent Events frame parser.
 *
 * Kept apart from the client because chunk boundaries are the whole problem: a
 * network read can split a line, a frame or a multi-byte character, so this
 * class holds a partial line between `push` calls and the client decodes with
 * `TextDecoder({ stream: true })`.
 *
 * A frame with no `data:` line is a directive (`retry:`, a bare `id:`), not an
 * event; the SSE specification does not dispatch it and neither does this.
 */

export interface SseFrame {
  /** `event:` name, or `message` when the server sent none. */
  event: string;
  /** The `data:` lines joined with a newline. */
  data: string;
  id?: string;
  /** The `retry:` reconnect hint in milliseconds, when present. */
  retryMs?: number;
}

interface Pending {
  event?: string;
  data: string[];
  id?: string;
  retryMs?: number;
}

/**
 * How large one frame may grow before it is discarded.
 *
 * A chunk boundary cannot bound a frame: a server that never sends the newline
 * that ends a line would otherwise append to this buffer for as long as the
 * connection stays open. 1 MiB is well above any frame this API sends — the
 * largest is one event document — and small enough that a bad stream cannot
 * exhaust the process that prints it. `EventSource` fails a connection whose
 * line buffer overflows; this parser drops the frame and keeps reading, so a
 * single runaway frame does not cost the rest of the feed.
 */
export const SSE_MAX_FRAME_CHARS = 1024 * 1024;

export class SseParser {
  private buffer = "";
  private pending: Pending = { data: [] };
  /** Set after a dropped frame: the rest of that line is not a field. */
  private skipping = false;
  private dropped = 0;

  /** Frames discarded for exceeding the cap; the reader reports the count. */
  get droppedFrames(): number {
    return this.dropped;
  }

  /** Feed one decoded chunk; returns every frame it completed. */
  push(chunk: string): readonly SseFrame[] {
    const frames: SseFrame[] = [];
    let rest = chunk;
    if (this.skipping) {
      const newline = rest.indexOf("\n");
      if (newline === -1) return frames;
      rest = rest.slice(newline + 1);
      this.skipping = false;
    }
    this.buffer += rest;

    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline === -1) break;
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.line(line, frames);
    }

    if (this.buffer.length > SSE_MAX_FRAME_CHARS) {
      this.buffer = "";
      this.pending = { data: [] };
      this.skipping = true;
      this.dropped += 1;
    }

    return frames;
  }

  /** Flush a final line and a frame that arrived without its blank separator. */
  end(): readonly SseFrame[] {
    const frames: SseFrame[] = [];
    if (this.buffer.length > 0) {
      let line = this.buffer;
      this.buffer = "";
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.line(line, frames);
    }
    this.dispatch(frames);
    return frames;
  }

  private line(line: string, frames: SseFrame[]): void {
    if (line.length === 0) {
      this.dispatch(frames);
      return;
    }
    // A comment is what the server's heartbeat is; it is deliberately invisible.
    if (line.startsWith(":")) return;

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    switch (field) {
      case "event":
        this.pending.event = value;
        break;
      case "data":
        this.pending.data.push(value);
        break;
      case "id":
        this.pending.id = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.pending.retryMs = Number(value);
        break;
      default:
        break;
    }
  }

  private dispatch(frames: SseFrame[]): void {
    const pending = this.pending;
    this.pending = { data: [] };
    if (pending.data.length === 0) return;

    frames.push({
      event: pending.event ?? "message",
      data: pending.data.join("\n"),
      ...(pending.id === undefined ? {} : { id: pending.id }),
      ...(pending.retryMs === undefined ? {} : { retryMs: pending.retryMs }),
    });
  }
}
