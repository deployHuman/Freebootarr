import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readJsonStoreFile } from "../src/fs/json-file.js";

test("a store file is stat'ed before it is read", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-json-file-"));
  try {
    const file = path.join(dir, "items.json");
    fs.writeFileSync(file, "{}");
    assert.equal(readJsonStoreFile(file, 2), "{}");
    assert.throws(
      () => readJsonStoreFile(file, 1),
      (error: unknown) =>
        error instanceof RangeError && /may not exceed 1 bytes/.test(error.message),
      "a file past the cap is refused before its bytes are allocated",
    );

    assert.throws(
      () => readJsonStoreFile(path.join(dir, "missing.json")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
      "a missing store is the caller's ENOENT, not a silent empty document",
    );
    assert.throws(
      () => readJsonStoreFile(dir),
      /not a regular file/,
      "a directory named like a store is refused instead of read as one",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
