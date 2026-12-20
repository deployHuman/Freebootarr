/**
 * `GET /api/setup/network` says which range to scan before anyone types one, and
 * `POST /api/setup/network/detect` asks the router for the same answer.
 *
 * Worth an e2e even though the derivation is a pure function with its own spec:
 * the part that cannot be unit-tested is which of the request's three signals this
 * server hands it. `Host`, the peer socket and the host's interfaces are read here
 * and nowhere else, so a wiring mistake looks like a working feature until a
 * person opens the page and sees an empty box.
 *
 * The router check runs against an injected transport. Answering from the real
 * list would make the spec depend on whichever LAN the machine running it is on,
 * and would probe devices the test never named.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";

import { callJson, startE2eApp, type E2eApp } from "./e2e-support.js";

/**
 * `fetch` refuses to set a `Host` header — it is a forbidden header name — so a
 * request made through it always carries the real address and the strongest
 * signal cannot be exercised at all. `node:http` allows it, and this is the only
 * way to prove the route reads what a browser actually typed.
 */
function withHost(base: string, host: string, method = "GET"): Promise<{ status: number; body: string }> {
  const url = new URL("/api/setup/network", base);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { hostname: url.hostname, port: url.port, path: url.pathname, method, headers: { host } },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

interface NetworkBody {
  readonly target: string | null;
  readonly source: string | null;
  readonly useful: boolean;
  readonly detail: string | null;
  readonly candidates: readonly {
    readonly target: string;
    readonly source: string;
    readonly useful: boolean;
  }[];
  readonly commonTargets: readonly { readonly target: string; readonly label: string }[];
}

interface DetectionBody extends NetworkBody {
  readonly targets?: readonly { readonly target: string; readonly source: string }[];
  readonly probed: readonly string[];
  readonly answers: readonly { readonly host: string; readonly port: number; readonly via: string }[];
  readonly gateway: { readonly host: string; readonly port: number; readonly via: string } | null;
  readonly summary: string;
  readonly durationMs: number;
}

let app: E2eApp;

before(async () => {
  app = await startE2eApp({
    app: {
      setup: {
        // One known router address opens its web UI; everything else is silent, so
        // the answer is deterministic and no real LAN is touched.
        gatewayConnect: async (host, port) => (host === "192.168.1.1" && port === 80 ? "open" : null),
      },
    },
  });
});

after(async () => {
  await app.close();
});

test("the Host header the browser typed becomes the offered range", async () => {
  const answer = await withHost(app.base, "192.168.1.50:8484");
  assert.equal(answer.status, 200);
  const body = JSON.parse(answer.body) as NetworkBody;
  assert.equal(body.target, "192.168.1.0/24");
  assert.equal(body.source, "opened-on");
  assert.equal(body.useful, true);
  assert.match(body.detail ?? "", /opened this page on/);
  assert.ok(body.candidates.length >= 1);
  assert.equal(body.commonTargets[0]?.target, "192.168.1.0/24");
  assert.ok(
    body.commonTargets.every((choice) => /^(\d{1,3}\.){3}0\/24$/.test(choice.target)),
    "every offered network is a /24 range",
  );
});

test("a loopback host never offers a scan of nothing", async () => {
  const answer = await withHost(app.base, "127.0.0.1:8484");
  assert.equal(answer.status, 200);
  const body = JSON.parse(answer.body) as NetworkBody;
  assert.notEqual(body.target, "127.0.0.0/24");
  for (const candidate of body.candidates) {
    assert.notEqual(candidate.target, "127.0.0.0/24");
  }
});

test("the route is a read", async () => {
  const answer = await callJson(app, "/api/setup/network", { method: "POST" });
  assert.equal(answer.status, 405);
});

test("checking the router without consent is a refusal, not a probe", async () => {
  const answer = await callJson(app, "/api/setup/network/detect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(answer.status, 400);
  assert.match(String(answer.body.error?.message ?? ""), /consent/);
});

test("an answer from the router's address becomes the offered range", async () => {
  const answer = await callJson(app, "/api/setup/network/detect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ consent: true }),
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));

  const body = answer.body as DetectionBody;
  assert.equal(body.gateway?.host, "192.168.1.1");
  assert.equal(body.target, "192.168.1.0/24");
  assert.equal(body.source, "gateway");
  assert.equal(body.useful, true);
  // The machine running the spec may hold its own LAN address, so the sentence
  // can name more than one network; the router and its range must be in it.
  assert.match(body.summary, /192\.168\.1\.0\/24/);
  assert.match(body.summary, /192\.168\.1\.1/);
  assert.equal(body.candidates[0]?.source, "gateway");
  assert.match(body.detail ?? "", /192\.168\.1\.0\/24/);

  // A report says what it touched, not only what it found.
  assert.ok(body.probed.includes("192.168.1.1:80"));
  assert.equal(
    body.probed.includes("192.168.1.1:443"),
    false,
    "an open port ends that host's probe",
  );
  assert.ok(body.durationMs >= 0);
  assert.equal(body.commonTargets[0]?.target, "192.168.1.0/24");
});

test("the router check is not reachable as a read", async () => {
  const answer = await callJson(app, "/api/setup/network/detect");
  assert.equal(answer.status, 405);
});

test("every router that answered becomes a network one click scans", async () => {
  const multi = await startE2eApp({
    app: {
      setup: {
        gatewayConnect: async (host, port) =>
          port === 80 && (host === "192.168.1.1" || host === "10.0.0.1") ? "open" : null,
      },
    },
  });
  try {
    const answer = await callJson(multi, "/api/setup/network/detect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ consent: true }),
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const body = answer.body as DetectionBody;
    const targets = (body.targets ?? []).map((entry) => entry.target);
    // The machine running the spec may hold its own LAN address, which is a
    // legitimate candidate; the router answers must be there and nothing repeats.
    assert.ok(targets.includes("192.168.1.0/24"), JSON.stringify(targets));
    assert.ok(targets.includes("10.0.0.0/24"), JSON.stringify(targets));
    assert.equal(new Set(targets).size, targets.length, "no network is scanned twice");
    assert.equal(
      body.targets?.[0]?.source,
      "gateway",
      "the router evidence is the first target when nothing else answered",
    );
    assert.match(body.summary, /Found \d+ networks/);
  } finally {
    await multi.close();
  }
});
