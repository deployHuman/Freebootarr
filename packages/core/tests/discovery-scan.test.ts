/**
 * The transport and the ranker.
 *
 * The SCGI cases run against a real `node:net` server on loopback: framing that
 * is only asserted against a mock proves nothing about a socket. The failure
 * cases — refused, silent, garbage, oversized — each have their own test because
 * each one used to be a way for a probe to hang or throw.
 */

import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { test } from "node:test";

import { CONFIG } from "../src/config/index.js";
import { APP_PROBES } from "../src/discovery/catalogue.js";
import { runScan, scanHost, scanNetwork } from "../src/discovery/scan.js";
import { defaultProbeHttp, probeScgi } from "../src/discovery/transports.js";
import type { ProbeObservation } from "../src/discovery/types.js";

function answer(spec: Partial<ProbeObservation> & { status?: number }): ProbeObservation {
  return {
    open: spec.open ?? true,
    status: spec.status ?? 200,
    body: spec.body ?? "",
    headers: spec.headers ?? {},
  };
}

function probeOf(id: string) {
  const found = APP_PROBES.find((probe) => probe.id === id);
  assert.ok(found, `the catalogue is missing ${id}`);
  return found;
}

const RTORRENT_CALL = probeOf("rtorrent").path;
const RTORRENT_REPLY =
  '<?xml version="1.0" encoding="UTF-8"?><methodResponse><params><param>' +
  "<value><string>0.9.8</string></value></param></params></methodResponse>";

interface ScgiRequest {
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Parse one SCGI request out of a buffer, or null while it is still incomplete. */
function parseScgi(buffer: Buffer): ScgiRequest | null {
  const colon = buffer.indexOf(0x3a);
  if (colon <= 0) return null;
  const length = Number(buffer.subarray(0, colon).toString("ascii"));
  if (!Number.isInteger(length) || length < 0) return null;
  const start = colon + 1;
  const end = start + length;
  if (buffer.length < end + 1 || buffer[end] !== 0x2c) return null;

  const pairs = buffer.subarray(start, end).toString("utf8").split("\0");
  const headers: Record<string, string> = {};
  for (let index = 0; index + 1 < pairs.length; index += 2) {
    const name = pairs[index];
    const value = pairs[index + 1];
    if (name === undefined || name.length === 0) continue;
    headers[name] = value ?? "";
  }
  const contentLength = Number(headers.CONTENT_LENGTH);
  if (!Number.isInteger(contentLength) || contentLength < 0) return null;
  if (buffer.length < end + 1 + contentLength) return null;
  const body = buffer.subarray(end + 1, end + 1 + contentLength).toString("utf8");
  return { headers, body };
}

interface ScgiServer {
  readonly port: number;
  readonly received: Promise<ScgiRequest>;
  close(): Promise<void>;
}

/** A one-shot SCGI server: records the request, then answers (or stays silent). */
async function startScgiServer(reply: string | null): Promise<ScgiServer> {
  let settle: (request: ScgiRequest) => void = () => undefined;
  const received = new Promise<ScgiRequest>((resolve) => {
    settle = resolve;
  });
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = Buffer.alloc(0);
    let answered = false;
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const request = parseScgi(buffer);
      if (request === null || answered) return;
      answered = true;
      settle(request);
      if (reply === null) return;
      socket.write(`Status: 200 OK\r\nContent-Type: text/xml\r\n\r\n${reply}`);
      socket.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the test server has no port");
  return {
    port: address.port,
    received,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("SCGI sends the protocol's framing and accepts a version reply as proof", async () => {
  const server = await startScgiServer(RTORRENT_REPLY);
  try {
    const observation = await probeScgi("127.0.0.1", server.port, RTORRENT_CALL, 2_000);
    const request = await server.received;

    assert.equal(observation.open, true);
    assert.equal(observation.failure, undefined);
    assert.match(observation.body ?? "", /<string>0\.9\.8<\/string>/);

    // The four headers the protocol document requires, and nothing guessed.
    assert.deepEqual(request.headers, {
      CONTENT_LENGTH: String(Buffer.byteLength(RTORRENT_CALL, "utf8")),
      SCGI: "1",
      REQUEST_METHOD: "POST",
      CONTENT_TYPE: "text/xml",
    });
    assert.equal(request.body, RTORRENT_CALL);

    assert.deepEqual(probeOf("rtorrent").identify(observation), {
      app: "rtorrent",
      seen: "system.client_version answered 0.9.8 over SCGI",
      strength: "confirm",
    });
  } finally {
    await server.close();
  }
});

test("a refused connection is a failure, not an exception", async () => {
  const server = await startScgiServer(null);
  const port = server.port;
  await server.close();

  const observation = await probeScgi("127.0.0.1", port, RTORRENT_CALL, 1_000);
  assert.equal(observation.open, false);
  assert.equal(observation.failure, "ECONNREFUSED");
});

test("a socket that accepts and says nothing is the configured timeout", async () => {
  const server = await startScgiServer(null);
  try {
    const observation = await probeScgi("127.0.0.1", server.port, RTORRENT_CALL, 150);
    assert.equal(observation.open, false);
    assert.equal(observation.failure, "timeout");
    assert.equal(probeOf("rtorrent").identify(observation), null);
  } finally {
    await server.close();
  }
});

test("a garbage reply is an open port with no identity, which is only 'possible'", async () => {
  const server = await startScgiServer("not xml at all");
  try {
    const observation = await probeScgi("127.0.0.1", server.port, RTORRENT_CALL, 1_000);
    assert.equal(observation.open, true);
    assert.equal(observation.body, "not xml at all");
    assert.equal(probeOf("rtorrent").identify(observation), null);

    const found = await scanHost("192.168.1.50", {
      ports: [5000],
      operations: {
        async probeHttp() {
          return { open: false, failure: "ECONNREFUSED" };
        },
        async probeScgi() {
          return observation;
        },
      },
    });
    assert.deepEqual(found.candidates, [], "a reply that names nothing names no app");
    assert.deepEqual(found.answers, [{ host: "192.168.1.50", port: 5000 }]);
  } finally {
    await server.close();
  }
});

test("an oversized reply stops at the configured byte cap and is not identified", async () => {
  const oversized = Buffer.alloc(CONFIG.http.maxJsonBytes.default + 1_024, 0x20).toString("utf8");
  const server = await startScgiServer(oversized);
  try {
    const observation = await probeScgi("127.0.0.1", server.port, RTORRENT_CALL, 5_000);
    assert.equal(observation.open, true);
    assert.equal(observation.failure, "body-over-cap");
    assert.ok((observation.body ?? "").length <= 4_096, "the stored body stays at the HTTP transport's 4 KiB");
    assert.equal(probeOf("rtorrent").identify(observation), null);
  } finally {
    await server.close();
  }
});

test("scanHost sends the probe's XML-RPC body over SCGI and confirms on the reply", async () => {
  const seen: { host: string; port: number; body: string }[] = [];
  const found = await scanHost("192.168.1.50", {
    ports: [5000],
    operations: {
      async probeHttp() {
        return { open: false, failure: "ECONNREFUSED" };
      },
      async probeScgi(host, port, body) {
        seen.push({ host, port, body });
        return { open: true, body: RTORRENT_REPLY };
      },
    },
  });

  assert.deepEqual(seen, [{ host: "192.168.1.50", port: 5000, body: RTORRENT_CALL }]);
  const rtorrent = found.candidates.find((candidate) => candidate.app === "rtorrent");
  assert.ok(rtorrent);
  assert.equal(rtorrent.confidence, "confirmed");
  assert.equal(rtorrent.evidence.length, 1, "the version reply is the identification");
  assert.deepEqual(found.answers, [], "5000 was named, so it is a candidate, not an answer");
});

test("a manager is confirmed on v1 after v3 says 404, and the port counts once", async () => {
  const urls: string[] = [];
  const found = await scanHost("192.168.1.50", {
    ports: [9696],
    operations: {
      async probeHttp(url) {
        urls.push(url);
        if (url.endsWith("/api/v1/system/status")) {
          return answer({ body: JSON.stringify({ appName: "Prowlarr", version: "1.30.2.4931" }) });
        }
        if (url.endsWith("/api/v3/system/status")) return answer({ status: 404, body: "" });
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  assert.deepEqual(urls, [
    "http://192.168.1.50:9696/api/v3/system/status",
    // The 404 above is the one case worth a retry under the app's own prefix.
    "http://192.168.1.50:9696/prowlarr/api/v3/system/status",
    "http://192.168.1.50:9696/api/v1/system/status",
    "http://192.168.1.50:9696/login",
  ]);
  const prowlarr = found.candidates.find((candidate) => candidate.app === "prowlarr");
  assert.ok(prowlarr);
  assert.equal(prowlarr.confidence, "confirmed");
  assert.equal(prowlarr.evidence.length, 1, "one body named the product");
  assert.match(prowlarr.evidence[0]?.seen ?? "", /named Prowlarr/);
});

test("an Emby answer is labelled Emby, and no evidence entry claims Jellyfin", async () => {
  const found = await scanHost("192.168.1.50", {
    ports: [8096],
    operations: {
      async probeHttp() {
        return answer({ body: JSON.stringify({ ProductName: "Emby Server", Version: "4.8.0" }) });
      },
    },
  });

  const emby = found.candidates.find((candidate) => candidate.app === "emby");
  assert.ok(emby);
  assert.equal(emby.label, "Emby");
  assert.equal(emby.kind, "media-server");
  assert.equal(emby.confidence, "confirmed");
  assert.ok(
    emby.evidence.every((entry) => entry.app === "emby"),
    "the evidence must name the app the body chose, never Jellyfin",
  );
});

interface SilentHttpServer {
  readonly port: number;
  close(): Promise<void>;
}

/** An HTTP server that accepts and never answers, like a blackholed host. */
async function startSilentHttpServer(): Promise<SilentHttpServer> {
  const sockets = new Set<Socket>();
  const server = createHttpServer(() => undefined);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the test server has no port");
  return {
    port: address.port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("a pre-aborted signal sends no probe at all", async () => {
  const controller = new AbortController();
  controller.abort();
  const probes: string[] = [];

  await assert.rejects(
    runScan("192.168.1.50", {
      hosts: ["192.168.1.50"],
      signal: controller.signal,
      operations: {
        async probeHttp(url) {
          probes.push(url);
          return { open: false, failure: "ECONNREFUSED" };
        },
        async probeScgi(host) {
          probes.push(`${host}:scgi`);
          return { open: false, failure: "ECONNREFUSED" };
        },
      },
    }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );

  assert.deepEqual(probes, [], "a scan that was stopped before it started touches nothing");
});

test("a mid-scan abort stops further probes and rejects as an abort", async () => {
  const controller = new AbortController();
  const probes: string[] = [];
  const seenSignals: (AbortSignal | undefined)[] = [];
  let stopped = false;
  const stopAfterFirst = (): void => {
    if (stopped) return;
    stopped = true;
    controller.abort();
  };

  await assert.rejects(
    scanNetwork(["192.168.1.50"], {
      signal: controller.signal,
      operations: {
        async probeConnect(_host, port) {
          return port === 8080 ? "open" : "closed";
        },
        async probeHttp(url, _timeoutMs, signal) {
          probes.push(url);
          seenSignals.push(signal);
          stopAfterFirst();
          return { open: false, failure: "ECONNREFUSED" };
        },
        async probeScgi(host, port, _body, _timeoutMs, signal) {
          probes.push(`${host}:${port}:scgi`);
          seenSignals.push(signal);
          stopAfterFirst();
          return { open: false, failure: "ECONNREFUSED" };
        },
      },
    }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );

  assert.equal(probes.length, 1, "the probe that was in flight is the only one sent");
  assert.equal(
    seenSignals[0],
    controller.signal,
    "the caller's signal reaches the transport, so a real fetch or socket can be destroyed",
  );
});

test("a service installed under its own name is found through its prefix", async () => {
  const sabUrls: string[] = [];
  const sab = await scanHost("192.168.1.50", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        sabUrls.push(url);
        if (url.endsWith("/sabnzbd/api?mode=version&output=json")) {
          return answer({ body: JSON.stringify({ version: "5.1.3" }) });
        }
        if (url.endsWith(":8080/api?mode=version&output=json")) {
          return answer({ status: 404, body: "not found" });
        }
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });
  const sabnzbd = sab.candidates.find((candidate) => candidate.app === "sabnzbd");
  assert.ok(sabnzbd, "the prefixed API named it");
  assert.equal(sabnzbd.confidence, "confirmed");
  assert.match(sabnzbd.evidence[0]?.seen ?? "", /under \/sabnzbd/);
  assert.equal(sabnzbd.basePath, "/sabnzbd");
  assert.ok(sabUrls.includes("http://192.168.1.50:8080/sabnzbd/api?mode=version&output=json"));

  const arrUrls: string[] = [];
  const arr = await scanHost("192.168.1.50", {
    ports: [8989],
    operations: {
      async probeHttp(url) {
        arrUrls.push(url);
        if (url.endsWith("/sonarr/api/v3/system/status")) {
          return answer({ body: JSON.stringify({ appName: "Sonarr", version: "4.0" }) });
        }
        return answer({ status: 404, body: "not found" });
      },
    },
  });
  const sonarr = arr.candidates.find((candidate) => candidate.app === "sonarr");
  assert.ok(sonarr, "the prefixed API named it");
  assert.match(sonarr.evidence[0]?.seen ?? "", /\(under \/sonarr\)/);
  assert.ok(arrUrls.includes("http://192.168.1.50:8989/sonarr/api/v3/system/status"));

  // A page that answers 200 without naming anything is not a prefix hint: the
  // retry is for a 404 or a redirect, so a stranger's page costs one request.
  const delugeUrls: string[] = [];
  await scanHost("192.168.1.50", {
    ports: [8112],
    operations: {
      async probeHttp(url) {
        delugeUrls.push(url);
        return answer({ body: "<html><title>Welcome</title></html>" });
      },
    },
  });
  assert.deepEqual(
    delugeUrls,
    ["http://192.168.1.50:8112/json", "http://192.168.1.50:8112/"],
    "no retry under /deluge for a page that simply answered",
  );
});

test("a JSON-RPC probe is sent as a POST with its body, and the reply names the app", async () => {
  const server = createHttpServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      const sent = JSON.parse(body) as { method?: string };
      const result =
        sent.method === "aria2.getVersion"
          ? { version: "1.36.0" }
          : sent.method === "JSONRPC.Ping"
            ? "pong"
            : null;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: 1, jsonrpc: "2.0", result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  try {
    const observation = await defaultProbeHttp(
      `http://127.0.0.1:${address.port}/jsonrpc`,
      1_000,
      undefined,
      { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"JSONRPC.Ping"}' },
    );
    assert.equal(observation.open, true);
    assert.equal(probeOf("kodi").identify(observation)?.app, "kodi");
    assert.equal(
      probeOf("kodi").verb,
      "POST",
      "the catalogue sends the ping the way Kodi documents it",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("each JSON-RPC client is identified by its own reply, over its own port", async () => {
  const requests: { url: string; method?: string | undefined; body?: string | undefined }[] = [];
  const reply = (body: unknown) => answer({ body: JSON.stringify(body), headers: {} });

  const aria = await scanHost("192.168.1.50", {
    ports: [6800],
    operations: {
      async probeHttp(url, _timeoutMs, _signal, request) {
        requests.push({ url, method: request?.method, body: request?.body });
        return reply({
          id: "freebootarr",
          jsonrpc: "2.0",
          result: ["aria2.addUri", "aria2.getVersion", "system.listMethods"],
        });
      },
    },
  });
  assert.equal(aria.candidates[0]?.app, "aria2");
  assert.equal(aria.candidates[0]?.confidence, "confirmed");

  const kodi = await scanHost("192.168.1.50", {
    ports: [8080],
    operations: {
      async probeHttp(url, _timeoutMs, _signal, request) {
        requests.push({ url, method: request?.method, body: request?.body });
        if (url.endsWith("/jsonrpc")) return reply({ id: 1, jsonrpc: "2.0", result: "pong" });
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });
  assert.deepEqual(
    kodi.candidates.map((candidate) => candidate.app),
    ["kodi"],
  );

  const deluge = await scanHost("192.168.1.50", {
    ports: [8112],
    operations: {
      async probeHttp(url, _timeoutMs, _signal, request) {
        requests.push({ url, method: request?.method, body: request?.body });
        if (url.endsWith("/json")) {
          return reply({ result: null, error: { message: "Not authenticated", code: 1 }, id: 1 });
        }
        return answer({ body: "<html><title>Deluge</title></html>" });
      },
    },
  });
  assert.equal(deluge.candidates[0]?.app, "deluge");
  assert.equal(deluge.candidates[0]?.confidence, "confirmed");
  assert.equal(deluge.candidates[0]?.evidence.length, 2, "the refusal and the title agree");

  const kodiCall = requests.find((entry) => entry.url.endsWith("/jsonrpc") && entry.body !== undefined);
  assert.equal(kodiCall?.method, "POST", "Kodi's JSON-RPC is a POST body");
  assert.match(kodiCall?.body ?? "", /"method":"JSONRPC\.Ping"/);
  const ariaCall = requests.find((entry) => entry.url.includes(":6800/"));
  assert.equal(ariaCall?.method, "GET", "aria2's listMethods answers a tokenless GET");
  assert.match(ariaCall?.url ?? "", /method=system\.listMethods/);
  assert.equal(
    requests.find((entry) => entry.url.endsWith("/json"))?.body,
    JSON.stringify({ method: "auth.check_session", params: [], id: 1 }),
  );
});

test("the HTTP transport still reports its own timer as a timeout", async () => {
  const server = await startSilentHttpServer();
  try {
    const started = Date.now();
    const observation = await defaultProbeHttp(`http://127.0.0.1:${server.port}/`, 150);
    assert.equal(observation.open, false);
    assert.equal(observation.failure, "timeout");
    assert.ok(Date.now() - started < 1_000, "the probe returned at its own bound");
  } finally {
    await server.close();
  }
});

test("a caller abort rejects the HTTP transport promptly instead of reporting a timeout", async () => {
  const server = await startSilentHttpServer();
  try {
    const controller = new AbortController();
    const started = Date.now();
    const pending = defaultProbeHttp(
      `http://127.0.0.1:${server.port}/`,
      10_000,
      controller.signal,
    );
    setTimeout(() => controller.abort(), 20);

    await assert.rejects(
      pending,
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    assert.ok(Date.now() - started < 2_000, "the request was destroyed, not left to its 10 s timer");
  } finally {
    await server.close();
  }
});

test("a caller abort destroys an in-flight SCGI socket and rejects", async () => {
  const server = await startScgiServer(null);
  try {
    const controller = new AbortController();
    const pending = probeScgi("127.0.0.1", server.port, RTORRENT_CALL, 10_000, controller.signal);
    setTimeout(() => controller.abort(), 20);

    await assert.rejects(
      pending,
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  } finally {
    await server.close();
  }
});

test("a redirect body that echoes the requested path is not an identification", async () => {
  const outcome = await scanHost("192.168.77.62", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        const path = new URL(url).pathname;
        // Every path redirects to the login page, whose body echoes the path.
        return {
          open: true,
          status: 307,
          body: `/login?callbackUrl=${path}`,
          headers: { location: `/login?callbackUrl=${path}` },
        };
      },
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  assert.deepEqual(outcome.candidates, [], "a redirect is a pointer, not the product");
  assert.equal(outcome.answers.length, 1);
  assert.equal(outcome.answers[0]?.status, 307);
});

test("a 200 page that echoes the prefixed path is caught by the control request", async () => {
  const outcome = await scanHost("192.168.77.62", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        const path = new URL(url).pathname;
        if (path.startsWith("/qbittorrent") || path.startsWith("/freebootarr-echo-probe")) {
          // The catch-all renders the path it was asked for, in a title.
          return { open: true, status: 200, body: `<html><title>${path}</title></html>` };
        }
        return { open: true, status: 404, body: `<html><title>not found: ${path}</title></html>` };
      },
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  assert.deepEqual(outcome.candidates, [], "the answer differs only where the path token appears");
  assert.equal(outcome.answers.length, 1);
});

test("a genuine app installed under its own name still identifies", async () => {
  const outcome = await scanHost("192.168.77.62", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        const path = new URL(url).pathname;
        if (path === "/qbittorrent" || path === "/qbittorrent/") {
          return { open: true, status: 200, body: "<html><title>qBittorrent WebUI</title></html>" };
        }
        if (path.startsWith("/freebootarr-echo-probe")) {
          return { open: true, status: 404, body: "<html><title>not found</title></html>" };
        }
        return { open: true, status: 404, body: "<html><title>not found</title></html>" };
      },
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  const found = outcome.candidates.find((candidate) => candidate.app === "qbittorrent");
  assert.ok(found, "the login page under /qbittorrent is the product");
  assert.equal(found.basePath, "/qbittorrent");
  assert.equal(found.confidence, "confirmed");
});
