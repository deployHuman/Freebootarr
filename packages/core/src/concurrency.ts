/**
 * Bounded fan-out, in order.
 *
 * `Promise.all(items.map(work))` is the shortest way to read a directory and the
 * fastest way to open every file in a collection at once. This runs at most
 * `limit` calls in flight and returns results in the input's order, so a caller
 * that pairs them with the input keeps its alignment.
 *
 * A rejection stops new work and is rethrown once the in-flight calls settle, so
 * a failed read does not leave tasks running behind it.
 */
export async function mapBounded<Input, Output>(
  items: readonly Input[],
  limit: number,
  work: (item: Input, index: number) => Promise<Output>,
): Promise<Output[]> {
  const width = Math.max(1, Math.floor(limit));
  const results = new Array<Output>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;

  async function worker(): Promise<void> {
    for (;;) {
      if (failure !== null) return;
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) continue;
      try {
        results[index] = await work(item, index);
      } catch (error) {
        failure = { error };
        return;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, () => worker()),
  );
  if (failure !== null) throw (failure as { error: unknown }).error;
  return results;
}
