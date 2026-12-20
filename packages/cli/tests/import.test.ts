/**
 * `import apply` must never print a success envelope for a partial result.
 *
 * The route answers 409 when the bytes landed but the library rows did not, and
 * the shared error mapping already turns that into exit 1. These tests also
 * cover the second line: a server that still answers 200 with
 * `library:unavailable`, or with a "recorded" status that does not cover every
 * placement, must fail the command anyway. Sonarr shipped exactly the other
 * behaviour — files moved, no rows, command reported success (#9385, #8900,
 * #8647) — so the failure is asserted as an exit code, not a log line.
 *
 * A `node:http` fake stands in for the server; `runCli` is imported rather than
 * spawned, so stdout, stderr and the exit code stay observable as values.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { runCli, type CliIo } from "../src/main.js";

const PLACED = { path: "/library/Movies/a.mkv", how: "link", bytes: 1024, adopted: false };
const PLAN = {
  steps: [
    { kind: "link", from: "/downloads/a.mkv", to: "/library/Movies/a.mkv", because: "same device" },
  ],
  refusals: [],
  roots: { downloadRoot: "/downloads", libraryRoot: "/library" },
  summary: { link: 1, copy: 0, move: 0, sidecar: 0, hold: 0, finalize: 0 },
};

interface Reply {
  status?: number;
  body: unknown;
}

let server: http.Server;
let base = "";
let reply: Reply = { body: {} };
let calls = 0;

before(async () => {
  server = http.createServer((request, response) => {
    calls += 1;
    // Drain the body: a request the CLI sent is part of the behaviour under
    // test, even though these cases only assert on the answer.
    request.resume();
    request.on("end", () => {
      const payload = JSON.stringify(reply.body);
      response.writeHead(reply.status ?? 200, {
        "content-type": "application/json; charset=utf-8",
      });
      response.end(payload);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  calls = 0;
});

function capture(): {
  io: CliIo;
  stdout: () => string;
  stderr: () => string;
} {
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

async function apply(): Promise<{ code: number; stdout: string; stderr: string }> {
  const output = capture();
  const code = await runCli(
    [
      "import",
      "apply",
      "--file",
      "a.mkv",
      "--download-root",
      "/downloads",
      "--library-root",
      "/library",
      "--decision",
      "42",
      "--json",
      "--api-url",
      base,
    ],
    output.io,
  );
  return { code, stdout: output.stdout(), stderr: output.stderr() };
}

interface Envelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { message: string; status: number };
}

function envelope(text: string): Envelope {
  return JSON.parse(text) as Envelope;
}

test("a recorded apply exits 0 and reports the import row", async () => {
  reply = {
    body: {
      applied: true,
      dryRun: false,
      importId: "import-1",
      importState: "committed",
      plan: PLAN,
      placed: [PLACED],
      refused: [],
      recording: {
        status: "recorded",
        entries: [{ id: 7, path: PLACED.path, created: true }],
      },
    },
  };

  const result = await apply();
  assert.equal(result.code, 0, result.stderr);
  assert.equal(calls, 1);
  const body = envelope(result.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.data?.importState, "committed");
  assert.equal(body.data?.importId, "import-1");
});

test("a 409 placed-but-unrecorded apply exits 1 and prints no success envelope", async () => {
  reply = {
    status: 409,
    body: {
      error: {
        message:
          "the files were placed but not recorded (library-row-missing): " +
          "placed but not recorded: no library row for /library/Movies/a.mkv",
        code: "library-row-missing",
      },
      applied: true,
      dryRun: false,
      importId: "import-1",
      importState: "failed",
      plan: PLAN,
      placed: [PLACED],
      refused: [],
      recording: {
        status: "failed",
        reason: "placed but not recorded: no library row for /library/Movies/a.mkv",
      },
    },
  };

  const result = await apply();
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 409);
  assert.match(body.error?.message ?? "", /library-row-missing/);
  assert.match(body.error?.message ?? "", /a\.mkv/);
});

test("a 200 that reports no library row still exits 1", async () => {
  // An older server: the route says 200 and the JSON admits the gap.
  reply = {
    body: {
      applied: true,
      dryRun: false,
      plan: PLAN,
      placed: [PLACED],
      refused: [],
      recording: {
        status: "unavailable",
        reason: "no decision was supplied",
      },
    },
  };

  const result = await apply();
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  const body = envelope(result.stderr);
  assert.match(body.error?.message ?? "", /placed 1 file\(s\) but recorded no library row/);
  assert.match(body.error?.message ?? "", /unavailable/);
});

test("a recorded status that does not cover every placement exits 1", async () => {
  reply = {
    body: {
      applied: true,
      dryRun: false,
      plan: PLAN,
      placed: [PLACED, { ...PLACED, path: "/library/Movies/b.mkv" }],
      refused: [],
      recording: {
        status: "recorded",
        entries: [{ id: 7, path: PLACED.path, created: true }],
      },
    },
  };

  const result = await apply();
  assert.equal(result.code, 1);
  assert.match(result.stderr, /b\.mkv/);
});

test("a 200 apply that placed nothing is not a success", async () => {
  reply = {
    body: {
      applied: true,
      dryRun: false,
      plan: {
        ...PLAN,
        steps: [],
        refusals: [
          {
            path: "/downloads/a.mkv",
            code: "target-exists",
            message: "the target already holds a different file",
          },
        ],
      },
      placed: [],
      refused: [
        {
          path: "/downloads/a.mkv",
          code: "target-exists",
          message: "the target already holds a different file",
        },
      ],
      recording: { status: "skipped", reason: "nothing was placed" },
    },
  };

  const result = await apply();
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /target-exists/);
});

test("a plan request still prints refusals and exits 0", async () => {
  reply = {
    body: {
      applied: false,
      dryRun: true,
      plan: {
        ...PLAN,
        steps: [],
        refusals: [
          {
            path: "/downloads/a.mkv",
            code: "target-exists",
            message: "the target already holds a different file",
          },
        ],
      },
      placed: [],
      refused: [
        {
          path: "/downloads/a.mkv",
          code: "target-exists",
          message: "the target already holds a different file",
        },
      ],
      recording: { status: "skipped", reason: "a dry run places nothing" },
    },
  };

  const output = capture();
  const code = await runCli(
    [
      "import",
      "plan",
      "--file",
      "a.mkv",
      "--download-root",
      "/downloads",
      "--library-root",
      "/library",
      "--json",
      "--api-url",
      base,
    ],
    output.io,
  );

  // A plan is a report: a refusal in it is an answer, not a failed command.
  assert.equal(code, 0, output.stderr());
  const body = envelope(output.stdout());
  assert.equal(body.ok, true);
  assert.equal(body.data?.applied, false);
});
