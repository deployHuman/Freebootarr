/**
 * Response bodies: the byte cap, prefix reads and response construction for
 * the outbound HTTP client.
 *
 * The cap is enforced on the stream, not on `content-length`, so a lying
 * header cannot make the process buffer an unbounded body.
 */

import { requirePositiveFiniteNumber } from "../validators.js";
import { HttpError, type HttpResponse } from "./types.js";

/**
 * The fallback signal pair an exchange is still holding open, keyed by the
 * response whose body is not consumed yet.
 *
 * `AbortSignal.any` owns its listeners, so on the supported runtime nothing is
 * ever registered here. On the fallback the pair must outlive `fetch()`: the
 * signal is what cancels a body mid-read, and disposing at header time would
 * silently stop forwarding a caller's abort while the bytes are still arriving.
 * Every path that finishes with a response releases it — `cancelBody` for a
 * body that is discarded, `readCapped` for one that is read.
 */
const BODY_RELEASES = new WeakMap<Response, () => void>();

export function attachBodyRelease(response: Response, release: () => void): void {
  BODY_RELEASES.set(response, release);
}

function releaseBody(response: Response): void {
  const release = BODY_RELEASES.get(response);
  if (release === undefined) return;
  BODY_RELEASES.delete(response);
  release();
}

export function cancelBody(response: Response): void {
  releaseBody(response);
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // The body is irrelevant once the status or headers decided the outcome.
  }
}

/**
 * The first allocation for a body with no declared length. Small on purpose: a
 * small body never pays for a large reservation, and doubling reaches any cap
 * in a handful of steps instead of one allocation per chunk.
 */
const UNDECLARED_BODY_INITIAL_BYTES = 8 * 1024;

/**
 * Enforces `maxBytes` on the stream, so a missing or lying length cannot
 * overrun it.
 *
 * The output is one `Uint8Array` filled as chunks arrive: the declared
 * `content-length` sizes it up front (one allocation, no final copy), an
 * undeclared body grows by doubling up to the cap, and a chunk that would
 * exceed the cap is refused before it is copied rather than after.
 */
export async function readCapped(
  response: Response,
  maxBytes: number,
  label: string,
  status: number,
): Promise<Uint8Array> {
  try {
    return await readCappedBytes(response, maxBytes, label, status);
  } finally {
    // The body is finished either way: read, refused or cut off.
    releaseBody(response);
  }
}

/**
 * What a body longer than the cap means: `refuse` is the client's answer to a
 * document that broke its own bound; `prefix` is a caller that asked for the
 * head of a body and wants the rest cancelled, not reported as a failure.
 */
type CapMode = "refuse" | "prefix";

async function readCappedBytes(
  response: Response,
  maxBytes: number,
  label: string,
  status: number,
  mode: CapMode = "refuse",
): Promise<Uint8Array> {
  const tooLarge = `${label} exceeds ${maxBytes} bytes`;
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  const hasDeclared = Number.isFinite(declared) && declared >= 0;
  if (hasDeclared && declared > maxBytes && mode === "refuse") {
    cancelBody(response);
    throw new HttpError("too-large", tooLarge, { status });
  }

  const body = response.body;
  if (body === null) return new Uint8Array(0);

  let buffer = new Uint8Array(
    hasDeclared ? Math.min(declared, maxBytes) : Math.min(UNDECLARED_BODY_INITIAL_BYTES, maxBytes),
  );
  let total = 0;

  const reader = body.getReader();
  try {
    for (;;) {
      let done: boolean;
      let value: unknown;
      try {
        const chunk = await reader.read();
        done = chunk.done;
        value = chunk.value;
      } catch (cause) {
        // A body cut off mid-stream is a transport failure, not a short answer;
        // without this the caller would see a raw stream error.
        throw new HttpError("unreachable", `${label} was cut off`, { cause, status });
      }
      if (done) break;
      if (!(value instanceof Uint8Array)) continue;
      const needed = total + value.byteLength;
      // Refuse before copying: pushing the chunk and checking afterwards
      // allocates the cap plus one chunk and then throws it away.
      if (needed > maxBytes) {
        // Cancel either way: the socket is freed even though the server has
        // more to say, which is the point of a cap.
        if (mode === "refuse") {
          await reader.cancel().catch(() => undefined);
          throw new HttpError("too-large", tooLarge, { status });
        }
        if (total < maxBytes) {
          const room = maxBytes - total;
          const take = Math.min(room, value.byteLength);
          if (total + take > buffer.byteLength) {
            const grown = new Uint8Array(total + take);
            grown.set(buffer.subarray(0, total));
            buffer = grown;
          }
          buffer.set(value.subarray(0, take), total);
          total += take;
        }
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (needed > buffer.byteLength) {
        let capacity = Math.min(
          Math.max(buffer.byteLength, UNDECLARED_BODY_INITIAL_BYTES),
          maxBytes,
        );
        while (capacity < needed) capacity = Math.min(capacity * 2, maxBytes);
        const grown = new Uint8Array(capacity);
        grown.set(buffer.subarray(0, total));
        buffer = grown;
      }
      buffer.set(value, total);
      total = needed;
      // A prefix is exactly the cap: waiting for one more chunk only to learn
      // the body continues pulls bytes nobody asked for. Cancel now.
      if (mode === "prefix" && total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  // A declared body normally lands exactly on its reservation. An undeclared
  // one can leave up to one doubling of spare capacity, which this view hides:
  // its byteLength is exactly the body's.
  return buffer.byteLength === total ? buffer : buffer.subarray(0, total);
}

/**
 * Reads at most `maxBytes` of a body and cancels the rest.
 *
 * A discovery probe keeps the first few KiB of whatever a stranger answers and
 * throws the remainder away; a longer body is the observation, not a refusal,
 * so `readCapped`'s `too-large` is the wrong answer. The loop still lives here,
 * beside the cap it mirrors: a prefix sliced off `await response.text()` would
 * allocate the whole body first, which is the unbounded read this module exists
 * to prevent.
 */
export async function readCappedText(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<string> {
  const cap = requirePositiveFiniteNumber(maxBytes, "maxBytes");
  try {
    const bytes = await readCappedBytes(response, cap, label, response.status, "prefix");
    return new TextDecoder("utf-8").decode(bytes);
  } finally {
    // The body is finished either way: prefix read, or cut off mid-stream.
    releaseBody(response);
  }
}

export function buildResponse(
  status: number,
  headers: Headers,
  bytes: Uint8Array,
  label: string,
): HttpResponse {
  let text: string | null = null;
  const decode = (): string => {
    text ??= new TextDecoder("utf-8").decode(bytes);
    return text;
  };
  return {
    status,
    headers,
    bytes,
    text: decode,
    json(): unknown {
      const body = decode();
      try {
        return JSON.parse(body) as unknown;
      } catch (cause) {
        throw new HttpError("invalid-response", `${label} answered with invalid json`, {
          cause,
          status,
        });
      }
    },
  };
}
