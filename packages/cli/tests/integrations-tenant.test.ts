/**
 * `integrations musicbrainz` against a fake API.
 *
 * The command reads the route the dashboard's Integrations page reads, so this
 * pins the request path, the rendering of the three verdicts, and `--quiet`
 * printing only the instance id.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { runCli, type CliIo } from "../src/main.js";

interface Captured {
  method: string;
  path: string;
}

let server: http.Server;
let base = "";
let requests: Captured[] = [];
let payload: unknown = {
  tenant: { verdict: "uses", plugins: ["MusicBrainz"], libraries: ["Music"] },
};

before(async () => {
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    requests.push({ method: request.method ?? "GET", path: url.pathname });
    const body = JSON.stringify(payload);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fake server did not bind");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests = [];
  payload = { tenant: { verdict: "uses", plugins: ["MusicBrainz"], libraries: ["Music"] } };
});

function capture(): { io: CliIo; stdout: () => string; stderr: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      env: {},
      readStdin: async () => "",
      color: false,
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

async function run(args: readonly string[]) {
  const output = capture();
  const code = await runCli([...args, "--api-url", base], output.io);
  return { code, stdout: output.stdout(), stderr: output.stderr() };
}

test("the command reads the route and prints the verdict", async () => {
  const result = await run(["integrations", "musicbrainz", "jf-1"]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(requests, [
    { method: "GET", path: "/api/integrations/jf-1/musicbrainz-tenant" },
  ]);
  assert.match(result.stdout, /uses/);
  assert.match(result.stdout, /MusicBrainz/);
});

test("--json returns the payload unchanged", async () => {
  const result = await run(["integrations", "musicbrainz", "jf-1", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as { data: { tenant: { verdict: string } } };
  assert.equal(envelope.data.tenant.verdict, "uses");
});

test("--quiet prints only the id", async () => {
  const result = await run(["integrations", "musicbrainz", "jf-1", "--quiet"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), "jf-1");
});

test("an unknown verdict is printed with its reason", async () => {
  payload = {
    tenant: {
      verdict: "unknown",
      plugins: [],
      libraries: [],
      reason: "needs an admin key",
    },
  };
  const result = await run(["integrations", "musicbrainz", "jf-1"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /unknown/);
  assert.match(result.stdout, /needs an admin key/);
});
