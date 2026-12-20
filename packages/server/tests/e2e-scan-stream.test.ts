/**
 * The scan progress stream through the real app.
 *
 * A dashboard that asks for `application/x-ndjson` must get the target's host
 * count, a line per completed host and the final report on the same request.
 * The plain JSON body is the CLI contract and must not change. The sweep itself
 * is injected so this spec never touches a network.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { startE2eApp, type E2eApp } from "./e2e-support.js";

interface StreamLine {
  readonly type: "started" | "progress" | "report" | "error";
  readonly [key: string]: unknown;
}

const JELLYFIN = {
  host: "192.168.1.50",
  port: 8096,
  app: "jellyfin",
  label: "Jellyfin",
  kind: "media-server",
  evidence: [{ app: "jellyfin", seen: "Jellyfin Server", strength: "confirm" }],
  confidence: "confirmed",
} as const;

let app: E2eApp;

before(async () => {
  app = await startE2eApp({
    setup: () => ({
      setup: {
        scan: async (_target, options = {}) => {
          options.onProbe?.({
            phase: "ports",
            hostsDone: 0,
            hostsTotal: 254,
            probesDone: 1,
            probesTotal: 254,
            host: "192.168.1.1",
            port: 8080,
          });
          options.onProgress?.({
            phase: "identify",
            hostsDone: 1,
            hostsTotal: 254,
            host: "192.168.1.1",
            found: [JELLYFIN],
            answers: [{ host: "192.168.1.1", port: 8080, status: 400 }],
          });
          options.onProgress?.({
            phase: "identify",
            hostsDone: 2,
            hostsTotal: 254,
            host: "192.168.1.2",
            found: [],
            answers: [],
          });
          options.onProgress?.({
            phase: "identify",
            hostsDone: 254,
            hostsTotal: 254,
            host: "192.168.1.254",
            found: [],
            answers: [],
          });
          return {
            targets: typeof _target === "string" ? [_target] : [..._target],
            hosts: options.hosts ?? [],
            ports: [8096],
            candidates: [JELLYFIN],
            answers: [{ host: "192.168.1.1", port: 8080, status: 400 }],
            probes: (options.hosts?.length ?? 0) * 1,
            durationMs: 5,
            backend: "connect",
            liveHosts: ["192.168.1.1", "192.168.1.2"],
            silentHosts: [],
            requested: (options.hosts?.length ?? 0) * 1,
            reported: (options.hosts?.length ?? 0) * 1,
            unknownPorts: 0,
            attempted: (options.hosts?.length ?? 0) * 1,
            notReported: 0,
            thorough: options.thorough === true,
            phases: { portsMs: 1, identifyMs: 1 },
          };
        },
      },
    }),
  });
});

after(async () => {
  await app.close();
});

function linesOf(text: string): readonly StreamLine[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as StreamLine);
}

test("a streamed scan names the target, ticks, and ends in the report", async () => {
  const response = await fetch(`${app.base}/api/setup/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ consent: true, target: "192.168.1.0/24" }),
  });

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/x-ndjson/);

  const lines = linesOf(await response.text());
  assert.deepEqual(
    lines.map((line) => line.type),
    ["started", "probing", "progress", "progress", "report"],
    "the current port and both the first and final identification ticks are written",
  );

  const started = lines[0];
  assert.equal(started?.hosts, 254);
  assert.equal(started?.ports, 16);
  assert.equal(started?.timeoutMs, 1_500);
  assert.equal(started?.backend, "connect");
  assert.equal(started?.thorough, false);
  assert.ok(typeof started?.concurrency === "number");
  assert.ok(typeof started?.probes === "number");

  const probing = lines[1];
  assert.equal(probing?.phase, "ports");
  assert.equal(probing?.host, "192.168.1.1");
  assert.equal(probing?.port, 8080);
  assert.equal(probing?.done, 1);

  const first = lines[2];
  assert.equal(first?.phase, "identify");
  assert.equal(first?.done, 1);
  assert.equal(first?.total, 254);
  assert.equal(first?.host, "192.168.1.1");
  assert.equal(first?.found, 1, "the finding is counted");
  assert.equal((first?.candidates as readonly { app?: string }[])[0]?.app, "jellyfin");
  assert.deepEqual(first?.answers, [{ host: "192.168.1.1", port: 8080, status: 400 }]);

  const last = lines[3];
  assert.equal(last?.done, 254, "the final host reaches the total");
  assert.equal(last?.found, 1, "an empty tick does not lose an earlier finding");

  const report = lines[4]?.report as {
    hosts?: string[];
    candidates?: unknown[];
    answers?: unknown[];
    probes?: number;
    backend?: string;
    silentHosts?: string[];
    hint?: string | null;
  };
  assert.equal(report.hosts?.length, 254);
  assert.equal(report.candidates?.length, 1);
  assert.deepEqual(report.answers, [{ host: "192.168.1.1", port: 8080, status: 400 }]);
  assert.equal(report.probes, 254);
  assert.equal(report.backend, "connect");
  assert.deepEqual(report.silentHosts, []);
  assert.equal(report.hint, null);
});

test("a caller that does not ask for a stream still gets one JSON body", async () => {
  const response = await fetch(`${app.base}/api/setup/scan`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ consent: true, target: "192.168.1.0/24" }),
  });

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const body = (await response.json()) as {
    hosts: string[];
    candidates: unknown[];
    hint: string | null;
  };
  assert.equal(body.hosts.length, 254);
  assert.equal(body.candidates.length, 1);
  assert.equal(body.hint, null);
});

test("a public target is refused as a normal 400 before a stream starts", async () => {
  const response = await fetch(`${app.base}/api/setup/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ consent: true, target: "8.8.8.0/24" }),
  });

  assert.equal(response.status, 400);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const body = (await response.json()) as { error?: { message?: string } };
  assert.match(String(body.error?.message), /not a private address/);
});
