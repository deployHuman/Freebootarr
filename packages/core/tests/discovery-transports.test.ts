/**
 * The HTTP probe, against a faked `fetch`.
 *
 * The SCGI half of the transport is exercised in `discovery-scan.test.ts`
 * against a real socket; what this file pins down is the HTTP body rule. A
 * probe answers "is this host open" from a prefix of whatever a stranger sends,
 * so a body far larger than the prefix must cost only the prefix and a
 * cancelled reader — never an allocation the size of the stranger's answer.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultProbeHttp } from "../src/discovery/transports.js";
import { BODY_PREFIX_BYTES } from "../src/discovery/types.js";

async function withFetch<T>(impl: typeof globalThis.fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("a probe keeps the body prefix and cancels the rest", async () => {
  let cancelled = false;
  let emitted = 0;
  // Finite but far larger than the prefix, so a regression that reads the whole
  // body fails the cancel assertion instead of hanging the file.
  const large = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (emitted >= 512) {
        controller.close();
        return;
      }
      emitted += 1;
      controller.enqueue(new Uint8Array(1_024).fill(0x62));
    },
    cancel() {
      cancelled = true;
    },
  });

  const observation = await withFetch(
    async () =>
      new Response(large, {
        status: 200,
        headers: { "content-type": "text/html", server: "nginx" },
      }),
    () => defaultProbeHttp("http://192.0.2.10/", 1_000),
  );

  assert.equal(observation.open, true, "a longer body is an answer, not a failure");
  assert.equal(observation.status, 200);
  assert.equal(observation.body?.length, BODY_PREFIX_BYTES, "the body is the prefix, in bytes");
  assert.equal(observation.headers?.server, "nginx", "the identifying headers survive");
  assert.equal(cancelled, true, "the unread remainder is cancelled, not drained");
  assert.ok(emitted <= 5, `only the prefix was pulled, got ${emitted} KiB`);
});

test("a short body is kept whole and decoded as utf-8", async () => {
  const observation = await withFetch(
    async () => new Response('{"productName":"SABnzbd"}', { status: 200 }),
    () => defaultProbeHttp("http://192.0.2.10/", 1_000),
  );

  assert.equal(observation.body, '{"productName":"SABnzbd"}');
});

test("a body that breaks mid-read is unreachable, not an open host", async () => {
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16));
    },
    pull(controller) {
      controller.error(new Error("connection reset"));
    },
  });

  const observation = await withFetch(
    async () => new Response(broken, { status: 200 }),
    () => defaultProbeHttp("http://192.0.2.10/", 1_000),
  );

  assert.equal(observation.open, false);
  assert.equal(observation.failure, "unreachable");
});
