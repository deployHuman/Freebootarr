import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { handleLibraryAdopt } from "../src/library-adopt.js";

function request(body: unknown): IncomingMessage {
  const stream = Readable.from([JSON.stringify(body)]);
  return Object.assign(stream, { method: "POST" }) as unknown as IncomingMessage;
}

function response(): { server: ServerResponse; status: () => number | null } {
  let status: number | null = null;
  const server = {
    setHeader() {
      return this;
    },
    writeHead(code: number) {
      status = code;
      return this;
    },
    end() {
      return this;
    },
  } as unknown as ServerResponse;
  return { server, status: () => status };
}

function adoptResult(dryRun: boolean, adopted: number) {
  return {
    scanId: "scan-1",
    dryRun,
    items: [],
    counts: { adopted, wouldAdopt: dryRun ? adopted : 0, alreadyOwned: 0, refused: 0 },
  };
}

test("the adopt route calls its post-adopt hook only after a non-dry apply", async () => {
  const hooked: string[] = [];
  const deps = {
    adopt: async (input: { dryRun?: boolean }) => adoptResult(input.dryRun === true, 1),
    onAdopted: async () => {
      hooked.push("enriched");
    },
  };

  const dry = response();
  assert.equal(
    await handleLibraryAdopt(
      request({ scanId: "scan-1", items: [1] }),
      dry.server,
      "/api/library/adopt",
      "POST",
      deps,
    ),
    true,
  );
  assert.equal(hooked.length, 0, "a dry run must not enrich or write");

  const applied = response();
  assert.equal(
    await handleLibraryAdopt(
      request({ scanId: "scan-1", items: [1], dryRun: false }),
      applied.server,
      "/api/library/adopt",
      "POST",
      deps,
    ),
    true,
  );
  assert.equal(applied.status(), 200);
  assert.deepEqual(hooked, ["enriched"]);
});
