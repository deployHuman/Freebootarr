/**
 * Failure classification shared by the storage transports.
 *
 * `failureCode` walks the cause chain for a socket code so "refused" and
 * "reset" stay different words, and `abortReason` answers the value a rejected
 * promise carries when a caller's signal aborted.
 */

/** A socket error's code, so "refused" and "reset" stay different words. */
export function failureCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== "object" || current === null) break;
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && record.code.length > 0) return record.code;
    current = record.cause;
  }
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name)
      : "";
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  return "unreachable";
}

export function abortReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new DOMException("This operation was aborted", "AbortError");
}
