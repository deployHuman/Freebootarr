import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

import { CONFIG } from "../src/config/index.js";
import {
  backoffDelay,
  createHttpClient,
  HttpError,
  readCappedText,
} from "../src/http/index.js";
import { at } from "./support-at.js";

interface RecordedCall {
  readonly url: URL;
  readonly init: RequestInit | undefined;
}

/** A fetch that records what the client tried before answering. */
function recordingFetch(
  handler: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>,
): { readonly calls: RecordedCall[]; fetch(input: string, init?: RequestInit): Promise<Response> } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    async fetch(input, init) {
      const url = new URL(input);
      calls.push({ url, init });
      return handler(url, init);
    },
  };
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function isKind(kind: string): (error: unknown) => boolean {
  return (error) => HttpError.is(error) && error.kind === kind;
}

async function startStreamingServer(): Promise<{
  readonly baseUrl: string;
  nextAbort(): Promise<boolean>;
  close(): Promise<void>;
}> {
  const aborts: boolean[] = [];
  const waiting: ((aborted: boolean) => void)[] = [];

  const server = createServer((_request, response) => {
    response.on("error", () => undefined);
    // No content-length: Node uses chunked encoding, which is the case a
    // header-driven cap cannot see.
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.on("close", () => {
      const aborted = !response.writableEnded;
      const resolve = waiting.shift();
      if (resolve === undefined) aborts.push(aborted);
      else resolve(aborted);
    });

    const chunk = Buffer.alloc(8 * 1024, 7);
    const total = 4 * 1024 * 1024;
    let written = 0;
    const pump = (): void => {
      while (written < total) {
        written += chunk.byteLength;
        if (!response.write(chunk)) {
          response.once("drain", pump);
          return;
        }
      }
      response.end();
    };
    pump();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the streaming fixture did not bind a port");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    nextAbort: () =>
      new Promise<boolean>((resolve) => {
        const queued = aborts.shift();
        if (queued !== undefined) resolve(queued);
        else waiting.push(resolve);
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test("the origin lock refuses another host and a metadata address with no request made", async () => {
  const recorder = recordingFetch(() => new Response("should never be seen"));
  const client = createHttpClient({
    baseUrl: "https://tracker.test/api",
    fetch: (input, init) => recorder.fetch(input, init),
  });

  for (const url of [
    "https://evil.test/steal",
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:9000/admin",
    "http://[::1]/admin",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://metadata/latest/",
  ]) {
    await assert.rejects(client.request({ url }), isKind("blocked-host"), `${url} must be refused`);
  }
  assert.equal(recorder.calls.length, 0, "a refused origin must not reach the socket");

  // Being listed explicitly does not make a metadata host fetchable.
  const allowlisted = createHttpClient({
    baseUrl: "https://tracker.test/api",
    allowOrigins: ["http://169.254.169.254", "http://127.0.0.1:9000"],
    fetch: (input, init) => recorder.fetch(input, init),
  });
  for (const url of [
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:9000/admin",
  ]) {
    await assert.rejects(
      allowlisted.request({ url }),
      isKind("blocked-host"),
      `${url} must be refused even when allowlisted`,
    );
  }
  assert.equal(recorder.calls.length, 0);
});

test("the configured origin is allowed, loopback or not, and relative paths resolve", async () => {
  const recorder = recordingFetch(
    () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  const client = createHttpClient({
    baseUrl: "http://127.0.0.1:9117/api",
    fetch: (input, init) => recorder.fetch(input, init),
  });

  assert.deepEqual(await client.getJson("caps"), { ok: true });
  assert.deepEqual(await client.getJson("http://127.0.0.1:9117/api?t=search"), { ok: true });
  assert.deepEqual(
    recorder.calls.map((call) => call.url.pathname),
    ["/api/caps", "/api"],
  );
});

test("every request carries the product user agent unless overridden", async () => {
  const recorder = recordingFetch(() => new Response("ok"));
  const client = createHttpClient({ baseUrl: "https://tracker.test", fetch: (input, init) => recorder.fetch(input, init) });
  await client.getText("/x");
  await client.getText("/x", { headers: { "user-agent": "Fixture/9" } });

  assert.equal(headerOf(recorder.calls[0]?.init, "user-agent"), CONFIG.http.userAgentProduct.default);
  assert.equal(headerOf(recorder.calls[1]?.init, "user-agent"), "Fixture/9");
});

test("redirects are followed manually, bounded, and re-checked at every hop", async () => {
  const chain = recordingFetch((url) => {
    const step = Number(url.pathname.slice(1));
    return new Response(null, {
      status: 302,
      headers: { location: `/${step + 1}` },
    });
  });
  const client = createHttpClient({
    baseUrl: "https://tracker.test",
    maxRedirects: 2,
    fetch: (input, init) => chain.fetch(input, init),
  });

  await assert.rejects(client.request({ url: "/0" }), isKind("redirect-limited"));
  assert.equal(chain.calls.length, 3, "the initial request plus two hops, then stop");

  const short = recordingFetch((url) =>
    url.pathname === "/start"
      ? new Response(null, { status: 307, headers: { location: "/end" } })
      : new Response("arrived"),
  );
  const follower = createHttpClient({
    baseUrl: "https://tracker.test",
    maxRedirects: 2,
    fetch: (input, init) => short.fetch(input, init),
  });
  assert.equal((await follower.request({ url: "/start" })).text(), "arrived");
  assert.deepEqual(
    short.calls.map((call) => call.url.pathname),
    ["/start", "/end"],
  );

  const offOrigin = recordingFetch(
    () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/caps" },
      }),
  );
  const guarded = createHttpClient({
    baseUrl: "https://tracker.test",
    maxRedirects: 2,
    fetch: (input, init) => offOrigin.fetch(input, init),
  });
  await assert.rejects(guarded.request({ url: "/start" }), isKind("blocked-host"));
  assert.equal(offOrigin.calls.length, 1, "the off-origin hop is refused before it is sent");

  // An allowlisted hop is followed, but a credential meant for the API host
  // does not travel with it.
  const crossOrigin = recordingFetch((url) =>
    url.pathname === "/start"
      ? new Response(null, { status: 307, headers: { location: "https://cdn.test/file" } })
      : new Response("arrived"),
  );
  const patient = createHttpClient({
    baseUrl: "https://tracker.test",
    allowOrigins: ["https://cdn.test"],
    fetch: (input, init) => crossOrigin.fetch(input, init),
  });
  assert.equal(
    (await patient.request({ url: "/start", headers: { authorization: "Bearer secret" } })).text(),
    "arrived",
  );
  assert.equal(headerOf(crossOrigin.calls[0]?.init, "authorization"), "Bearer secret");
  assert.equal(headerOf(crossOrigin.calls[1]?.init, "authorization"), null);
});

test("a hostname suffix admits a provider's numbered CDN and nothing that merely looks like it", async () => {
  const recorder = recordingFetch(() => new Response("image"));
  const client = createHttpClient({
    baseUrl: "https://api.test",
    allowOrigins: ["https://image.test"],
    allowOriginSuffixes: [".archive.test"],
    fetch: (input, init) => recorder.fetch(input, init),
  });

  // The exact origin and any subdomain of the suffix are admitted; a name that
  // only ends with the same letters is not.
  await client.request({ url: "https://image.test/poster.jpg" });
  await client.request({ url: "https://ia801504.us.archive.test/front-500" });
  await client.request({ url: "https://archive.test/front-500" });
  assert.equal(recorder.calls.length, 3);

  for (const url of [
    "https://notarchive.test/file",
    "https://archive.test.evil.test/file",
  ]) {
    await assert.rejects(client.request({ url }), isKind("blocked-host"), url);
  }
  assert.equal(recorder.calls.length, 3, "a refused suffix must not reach the socket");

  // The option itself is validated, so a caller cannot write a bare domain and
  // silently admit every host that ends with those letters.
  assert.throws(() => createHttpClient({ allowOriginSuffixes: ["archive.test"] }), TypeError);
});

test("a scheme that is not http or https is unsupported", async () => {
  const recorder = recordingFetch(() => new Response("ok"));
  const client = createHttpClient({ baseUrl: "https://tracker.test", fetch: (input, init) => recorder.fetch(input, init) });

  await assert.rejects(client.request({ url: "ftp://tracker.test/feed" }), isKind("unsupported"));
  await assert.rejects(client.request({ url: "file:///etc/passwd" }), isKind("unsupported"));
  assert.equal(recorder.calls.length, 0);

  const redirected = recordingFetch(
    () =>
      new Response(null, {
        status: 301,
        headers: { location: "ftp://tracker.test/feed" },
      }),
  );
  const follower = createHttpClient({ baseUrl: "https://tracker.test", fetch: (input, init) => redirected.fetch(input, init) });
  await assert.rejects(follower.request({ url: "/feed" }), isKind("unsupported"));
  assert.equal(redirected.calls.length, 1);
});

test("401 and 403 are auth, and the status survives", async () => {
  for (const status of [401, 403]) {
    const client = createHttpClient({
      baseUrl: "https://tracker.test",
      retries: 0,
      fetch: async () => new Response("denied", { status }),
    });
    await assert.rejects(
      client.request({ url: "/api?apikey=secret" }),
      (error: unknown) =>
        HttpError.is(error) && error.kind === "auth" && error.status === status,
    );
  }
});

test("429 is rate-limited with the retry hint in milliseconds", async () => {
  const seconds = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 0,
    fetch: async () => new Response("slow down", { status: 429, headers: { "retry-after": "30" } }),
  });
  await assert.rejects(
    seconds.request({ url: "/api" }),
    (error: unknown) =>
      HttpError.is(error) &&
      error.kind === "rate-limited" &&
      error.status === 429 &&
      error.retryAfterMs === 30_000,
  );

  const at = 2_000_000_000_000;
  const dated = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 0,
    now: () => at - 5_000,
    fetch: async () =>
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": new Date(at).toUTCString() },
      }),
  });
  await assert.rejects(
    dated.request({ url: "/api" }),
    (error: unknown) => HttpError.is(error) && error.retryAfterMs === 5_000,
  );
});

test("a 5xx is retried up to the limit and then unreachable", async () => {
  const sleeps: number[] = [];
  const recorder = recordingFetch(() => new Response("down", { status: 503 }));
  const client = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 2,
    random: () => 0.5,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetch: (input, init) => recorder.fetch(input, init),
  });

  await assert.rejects(
    client.request({ url: "/api" }),
    (error: unknown) => HttpError.is(error) && error.kind === "unreachable" && error.status === 503,
  );
  assert.equal(recorder.calls.length, 3, "one attempt plus two retries");
  assert.deepEqual(sleeps, [
    CONFIG.http.backoffBaseMs.default,
    CONFIG.http.backoffBaseMs.default * 2,
  ]);
});

test("a 429 honours Retry-After exactly, capped at five minutes", async () => {
  const sleeps: number[] = [];
  let call = 0;
  const once = recordingFetch(() => {
    call += 1;
    return call === 1
      ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } })
      : new Response("recovered");
  });
  const client = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetch: (input, init) => once.fetch(input, init),
  });
  assert.equal((await client.request({ url: "/api" })).text(), "recovered");
  assert.deepEqual(sleeps, [2_000], "the server's two seconds are obeyed, not the backoff curve");

  const other = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetch: async () => new Response("no", { status: 429, headers: { "retry-after": "600" } }),
  });
  sleeps.length = 0;
  await assert.rejects(other.request({ url: "/api" }), isKind("rate-limited"));
  assert.deepEqual(sleeps, [5 * 60_000], "a ten minute demand is capped at five");
});

test("a GET is retried on a network failure; a mutating timeout is not, and says so", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const failing = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 2,
    random: () => 0.5,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetch: async () => {
      calls += 1;
      throw new TypeError("connection reset");
    },
  });

  await assert.rejects(
    failing.request({ url: "/feed" }),
    (error: unknown) => HttpError.is(error) && error.kind === "unreachable",
  );
  assert.equal(calls, 3);
  assert.equal(sleeps.length, 2);

  calls = 0;
  const timeout = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 2,
    timeoutMs: 10,
    fetch: (_input, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const reason: unknown = init?.signal?.reason;
          reject(reason instanceof Error ? reason : new Error("the request was aborted"));
        });
      });
    },
  });

  await assert.rejects(
    timeout.request({ url: "/api?t=grab", method: "POST", body: "{}" }),
    (error: unknown) =>
      HttpError.is(error) &&
      error.kind === "unreachable" &&
      error.mayHaveLanded === true &&
      /timed out/.test(error.message),
  );
  assert.equal(calls, 1, "a mutating timeout is reported, never retried");
});

test("the byte cap stops mid-stream and cancels the body", async (t) => {
  const big = await startStreamingServer();
  t.after(() => big.close());
  const client = createHttpClient({ baseUrl: big.baseUrl, retries: 0 });

  await assert.rejects(
    client.request({ url: "/big", maxBytes: 4 * 1024 }),
    (error: unknown) => HttpError.is(error) && error.kind === "too-large",
  );
  // `writableEnded === false` means the server was still writing: the client
  // cancelled rather than draining four megabytes into memory.
  const aborted = await Promise.race([
    big.nextAbort(),
    new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 5_000).unref()),
  ]);
  assert.equal(aborted, true, "the body was cancelled, not drained");

  // The cap reads the stream, so a header that understates the body cannot
  // make it stop checking.
  let cancelled = false;
  let emitted = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (emitted >= 64) {
        controller.close();
        return;
      }
      emitted += 1;
      controller.enqueue(new Uint8Array(1_024));
    },
    cancel() {
      cancelled = true;
    },
  });
  const lying = createHttpClient({
    baseUrl: "https://cdn.test",
    retries: 0,
    fetch: async () => new Response(stream, { headers: { "content-length": "10" } }),
  });

  await assert.rejects(
    lying.request({ url: "/big", maxBytes: 4 * 1024 }),
    (error: unknown) => HttpError.is(error) && error.kind === "too-large",
  );
  assert.equal(cancelled, true, "a content-length of ten must not stop the reader checking");
  assert.ok(emitted <= 6, `only the cap's worth was read, got ${emitted} KiB`);
});

test("getJson caps a parsed body at maxJsonBytes, not at the payload cap", async () => {
  // A JSON body is parsed into objects many times its own size, so the
  // convenience method must not inherit the 16 MiB payload ceiling. This body is
  // small enough for `maxPayloadBytes` and too large for `maxJsonBytes`.
  const body = new Uint8Array(CONFIG.http.maxJsonBytes.default + 1).fill(0x20);
  const client = createHttpClient({
    baseUrl: "https://api.test",
    retries: 0,
    fetch: async () => new Response(body),
  });

  await assert.rejects(client.getJson("/page"), isKind("too-large"));

  // And an explicit cap still wins, which is what an unpaged endpoint relies on.
  const allowed = createHttpClient({
    baseUrl: "https://api.test",
    retries: 0,
    fetch: async () => new Response('{"ok":true}'),
  });
  assert.deepEqual(
    await allowed.getJson("/page", { maxBytes: CONFIG.http.maxPayloadBytes.default }),
    { ok: true },
  );
});

test("a body exactly at the cap is accepted byte for byte, declared or not", async () => {
  const size = 20 * 1024;
  const payload = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) payload[index] = index % 251;

  for (const declared of [true, false]) {
    const client = createHttpClient({
      baseUrl: "https://cdn.test",
      retries: 0,
      fetch: async () =>
        new Response(payload, {
          headers: declared ? { "content-length": String(size) } : {},
        }),
    });

    const response = await client.request({ url: "/exact", maxBytes: size });
    assert.equal(response.bytes.byteLength, size, `declared=${declared}: the result is the body`);
    assert.deepEqual(
      Buffer.from(response.bytes),
      Buffer.from(payload),
      `declared=${declared}: no byte is dropped or duplicated`,
    );
  }
});

test("a body one byte over the cap is refused and its stream is cancelled", async () => {
  const size = 1024;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(size));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const client = createHttpClient({
    baseUrl: "https://cdn.test",
    retries: 0,
    fetch: async () => new Response(stream),
  });

  await assert.rejects(client.request({ url: "/over", maxBytes: size }), isKind("too-large"));
  assert.equal(cancelled, true, "a chunk that would overflow is refused, not copied");
});

test("readCappedText keeps a prefix, cancels the rest and never fails on length", async () => {
  let cancelled = false;
  let emitted = 0;
  // A body far larger than the prefix. It is finite so a regression that reads
  // everything fails here instead of hanging the file until the runner's
  // timeout; the cancel assertion is what proves the read stopped.
  const large = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (emitted >= 512) {
        controller.close();
        return;
      }
      emitted += 1;
      controller.enqueue(new Uint8Array(1_024).fill(0x61));
    },
    cancel() {
      cancelled = true;
    },
  });

  const text = await readCappedText(new Response(large), 4 * 1_024, "GET /probe");
  assert.equal(text.length, 4 * 1_024, "a longer body is a prefix, not a refusal");
  assert.equal(cancelled, true, "the body past the prefix is cancelled, not drained");
  assert.ok(emitted <= 5, `only the prefix was pulled, got ${emitted} KiB`);

  // A declared length over the prefix is not a refusal either; it only tells
  // the reader that the stream will stop early.
  const declared = new Response(new Uint8Array(2 * 1_024), {
    headers: { "content-length": String(2 * 1_024) },
  });
  assert.equal(
    await readCappedText(declared, 1_024, "GET /declared"),
    "\0".repeat(1_024),
    "the first 1 KiB, decoded",
  );
});

test("a declared length over the cap is refused before the body is read", async () => {
  let cancelled = false;
  // One byte would be accepted if it were read; only the header can make this
  // a refusal, so succeeding at all would mean the reader ran first.
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const client = createHttpClient({
    baseUrl: "https://cdn.test",
    retries: 0,
    fetch: async () =>
      new Response(stream, { headers: { "content-length": String(64 * 1024) } }),
  });

  await assert.rejects(
    client.request({ url: "/declared", maxBytes: 4 * 1024 }),
    isKind("too-large"),
  );
  assert.equal(cancelled, true, "the body is cancelled instead of left open");
});

test("the fallback signal pairing leaves the caller's signal without listeners", async () => {
  const realAny = AbortSignal.any.bind(AbortSignal);
  // The fallback is only reachable on a runtime without `AbortSignal.any`;
  // hiding it here is what makes that path testable on this one.
  Object.defineProperty(AbortSignal, "any", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    const controller = new AbortController();
    let exchanges = 0;
    const client = createHttpClient({
      baseUrl: "https://tracker.test",
      retries: 0,
      timeoutMs: 5_000,
      fetch: async (_input, init) => {
        exchanges += 1;
        if (init?.signal?.aborted === true) throw init.signal.reason;
        if (exchanges % 3 === 1) return new Response("ok");
        if (exchanges % 3 === 2) return new Response("nope", { status: 404 });
        throw new TypeError("offline");
      },
    });

    for (let index = 0; index < 30; index += 1) {
      if (index % 3 === 0) {
        const response = await client.request({ url: "/feed", signal: controller.signal });
        assert.equal(response.text(), "ok");
      } else if (index % 3 === 1) {
        await assert.rejects(
          client.request({ url: "/feed", signal: controller.signal }),
          isKind("invalid-response"),
          "an HTTP error still removes the listeners",
        );
      } else {
        await assert.rejects(
          client.request({ url: "/feed", signal: controller.signal }),
          isKind("unreachable"),
          "a throw still removes the listeners",
        );
      }
      assert.equal(
        getEventListeners(controller.signal, "abort").length,
        0,
        `exchange ${index + 1} left a listener on the caller's signal`,
      );
    }

    controller.abort(new Error("caller gave up"));
    await assert.rejects(
      client.request({ url: "/feed", signal: controller.signal }),
      isKind("unreachable"),
    );
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  } finally {
    Object.defineProperty(AbortSignal, "any", {
      value: realAny,
      configurable: true,
      writable: true,
    });
  }
});

test("the fallback signal still cancels a body that is being read", async () => {
  const realAny = AbortSignal.any.bind(AbortSignal);
  Object.defineProperty(AbortSignal, "any", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    const controller = new AbortController();
    let cancelled = false;
    const client = createHttpClient({
      baseUrl: "https://tracker.test",
      retries: 0,
      timeoutMs: 5_000,
      fetch: async (_input, init) => {
        // A body that only ends when the signal aborts: exactly the case the
        // early dispose used to break.
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(streamController) {
            signal?.addEventListener("abort", () => {
              cancelled = true;
              streamController.error(new Error("aborted"));
            });
            streamController.enqueue(new TextEncoder().encode("first"));
          },
          cancel() {
            cancelled = true;
          },
        });
        return new Response(stream, { status: 200 });
      },
    });

    const pending = client.request({ url: "/feed", signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The listener has to be there while the body is open…
    assert.equal(
      getEventListeners(controller.signal, "abort").length,
      1,
      "the body read still holds the caller's abort",
    );
    controller.abort(new Error("caller gave up"));

    await assert.rejects(pending, isKind("unreachable"));
    assert.equal(cancelled, true, "the abort reached the response body");
    assert.equal(
      getEventListeners(controller.signal, "abort").length,
      0,
      "and it is released once the body is finished",
    );
  } finally {
    Object.defineProperty(AbortSignal, "any", {
      value: realAny,
      configurable: true,
      writable: true,
    });
  }
});

test("backoffDelay is J-shaped, monotonic and bounded", () => {
  const delays = Array.from({ length: 8 }, (_, index) =>
    backoffDelay(index + 1, { baseMs: 100, maxMs: 1_000, jitterRatio: 0.2, random: () => 0 }),
  );
  assert.deepEqual(delays, [80, 160, 320, 640, 1_000, 1_000, 1_000, 1_000]);

  for (let index = 1; index < delays.length; index += 1) {
    assert.ok(at(delays, index) >= at(delays, index - 1), "a retry never waits less than the one before");
  }
  // J-shaped: every uncapped step roughly doubles.
  for (let index = 1; index < delays.length && at(delays, index) < 1_000; index += 1) {
    assert.ok(at(delays, index) >= at(delays, index - 1) * 1.9);
  }

  assert.equal(
    backoffDelay(40, { baseMs: 100, maxMs: 1_000, jitterRatio: 0.2, random: () => 1 }),
    1_000,
    "jitter is applied before the cap, so the cap holds",
  );
  assert.throws(() => backoffDelay(-1), RangeError);
});

test("no error message carries a query string", async () => {
  const server = createHttpClient({
    baseUrl: "https://indexer.test/api",
    retries: 0,
    fetch: async () => new Response("boom", { status: 500 }),
  });
  await assert.rejects(
    server.request({ url: "/api?t=search&apikey=super-secret" }),
    (error: unknown) => {
      assert.ok(HttpError.is(error));
      assert.equal(error.message.includes("super-secret"), false);
      assert.equal(error.message.includes("apikey"), false);
      assert.equal(error.message.includes("?"), false);
      assert.ok(error.message.includes("/api"));
      return true;
    },
  );

  const offline = createHttpClient({
    baseUrl: "https://indexer.test",
    retries: 0,
    fetch: async () => {
      throw new TypeError("offline");
    },
  });
  await assert.rejects(offline.request({ url: "/api?apikey=super-secret" }), (error: unknown) => {
    assert.ok(HttpError.is(error));
    assert.equal(error.message.includes("super-secret"), false);
    return true;
  });
});

test("getJson on a body that is not json is invalid-response", async () => {
  const client = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 0,
    fetch: async () =>
      new Response("<html>not json</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  });

  await assert.rejects(client.getJson("/feed"), (error: unknown) => {
    assert.ok(HttpError.is(error));
    assert.equal(error.kind, "invalid-response");
    assert.equal(error.status, 200);
    return true;
  });
});

test("a caller signal aborts the exchange without a retry", async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = createHttpClient({
    baseUrl: "https://tracker.test",
    retries: 2,
    sleep: async () => undefined,
    fetch: (_input, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const reason: unknown = init?.signal?.reason;
          reject(reason instanceof Error ? reason : new Error("the request was aborted"));
        });
        controller.abort(new Error("caller gave up"));
      });
    },
  });

  await assert.rejects(
    client.request({ url: "/feed", signal: controller.signal }),
    (error: unknown) => HttpError.is(error) && error.kind === "unreachable",
  );
  assert.equal(calls, 1);
});
