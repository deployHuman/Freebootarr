export const FS_TIMED_OUT = Symbol("filesystem-timed-out");

/** A filesystem call cannot be cancelled, but it need not hold up the response. */
export function withFsDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T | typeof FS_TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<typeof FS_TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(FS_TIMED_OUT), timeoutMs);
    timer.unref();
  });
  return Promise.race([work, expiry]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
