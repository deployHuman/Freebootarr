/**
 * NDJSON backpressure: a stalled reader costs one pending frame, not the run.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { ServerResponse } from "node:http";

import { writeNdjsonLine } from "../src/ndjson.js";

class FakeResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  allow = true;
  readonly chunks: string[] = [];

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return this.allow;
  }
}

function fakeResponse(): FakeResponse {
  return new FakeResponse();
}

test("a stalled reader keeps only the newest pending line until drain", () => {
  const response = fakeResponse();
  writeNdjsonLine(response as unknown as ServerResponse, { type: "started" });

  response.allow = false;
  for (let index = 0; index < 50; index += 1) {
    writeNdjsonLine(response as unknown as ServerResponse, { type: "progress", index });
  }
  writeNdjsonLine(response as unknown as ServerResponse, { type: "report", ok: true });
  assert.equal(response.chunks.length, 2, "the started line and the frame that filled the socket buffer");
  assert.match(response.chunks[0] ?? "", /started/);
  assert.match(response.chunks[1] ?? "", /progress.*0/);

  response.allow = true;
  response.emit("drain");
  assert.equal(response.chunks.length, 3, "one coalesced pending frame, not fifty");
  assert.match(response.chunks[2] ?? "", /report/);
});

test("a closed response drops later lines", () => {
  const response = fakeResponse();
  response.destroyed = true;
  writeNdjsonLine(response as unknown as ServerResponse, { type: "progress" });
  assert.equal(response.chunks.length, 0);
});
