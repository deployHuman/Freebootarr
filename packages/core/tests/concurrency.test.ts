import assert from "node:assert/strict";
import { test } from "node:test";

import { mapBounded } from "../src/concurrency.js";

test("results keep the input order however the work interleaves", async () => {
  const items = [5, 1, 3, 2, 4];
  const result = await mapBounded(items, 2, async (item) => {
    await new Promise((resolve) => setTimeout(resolve, item));
    return item * 10;
  });
  assert.deepEqual(result, [50, 10, 30, 20, 40]);
});

test("no more than the limit runs at once", async () => {
  let active = 0;
  let peak = 0;
  await mapBounded(Array.from({ length: 40 }, (_, i) => i), 4, async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    return 0;
  });
  assert.ok(peak <= 4, `peak concurrency was ${peak}`);
  assert.ok(peak > 1, "the work really ran in parallel");
});

test("a limit of zero still makes progress, and an empty list is free", async () => {
  assert.deepEqual(await mapBounded([1, 2], 0, async (n) => n + 1), [2, 3]);
  assert.deepEqual(await mapBounded([], 4, async (n) => n), []);
});

test("a rejection stops the queue and surfaces the original error", async () => {
  const seen: number[] = [];
  await assert.rejects(
    () =>
      mapBounded(Array.from({ length: 20 }, (_, i) => i), 2, async (n) => {
        seen.push(n);
        if (n === 1) throw new Error("boom");
        return n;
      }),
    /boom/,
  );
  assert.ok(seen.length < 20, "the rest of the list was not attempted");
});
