/**
 * One level of the folder picker, through the real app.
 *
 * The listing is injected: a route spec must never read this host's
 * `/proc/mounts` or wait on a share, and the claim being tested is what the
 * route *asks for*, not what a particular machine has mounted. The recorded
 * query is therefore the subject — a path, a search term, the system-folder
 * switch and the configured root all have to arrive in one object, because that
 * object is what the production route hands to `listFolder`.
 *
 * The configured root goes in through the real `PATCH /api/settings`, for the
 * same reason `e2e-setup-storage` does it: "what the setting holds" is only
 * proven when it is read from where the wizard writes it.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { CONFIG, type FolderListing, type FolderQuery } from "@freebootarr/core";

import {
  callJson,
  patchJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

/** What the injected listing answers unless a test replaces it. */
const ORIGINS: FolderListing = {
  path: "/",
  parent: null,
  origins: true,
  entries: [
    {
      name: "truenas",
      path: "/mnt/nas",
      mount: true,
      ephemeral: false,
      writable: true,
      source: "//192.168.77.71/Filmer",
      fstype: "cifs",
      share: { protocol: "smb", host: "192.168.77.71", name: "Filmer" },
    },
  ],
  total: 1,
  truncated: false,
  unreadable: null,
};

let app: E2eApp;
/**
 * The two bounds the route resolves from `setup.*`. Read from the shipped spec
 * rather than typed again, so changing a default does not fail this test.
 */
const FOLDER_TIMEOUT_MS = CONFIG.setup.folderTimeoutMs.default;
const FOLDER_MAX_ENTRIES = CONFIG.setup.folderMaxEntries.default;
/** Every query the route built, in call order. */
let asked: FolderQuery[] = [];
let answer: (query: FolderQuery) => Promise<FolderListing> = async () => ORIGINS;

before(async () => {
  app = await startE2eApp({
    setup: () => ({
      setup: {
        folders: async (query) => {
          asked.push(query);
          return answer(query);
        },
      },
    }),
  });
});

after(async () => {
  await app.close();
});

test("no path asks for the origin listing and answers it untouched", async () => {
  asked = [];
  answer = async () => ORIGINS;

  const response = await callJson(app, "/api/setup/folders");

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual((response.body as { listing: FolderListing }).listing, ORIGINS);
  assert.deepEqual(
    asked,
    [{ timeoutMs: FOLDER_TIMEOUT_MS, maxEntries: FOLDER_MAX_ENTRIES }],
    "a request without a path carries no path, and still carries the bounds",
  );
});

test("path and query are passed through as sent", async () => {
  asked = [];

  const response = await callJson(
    app,
    "/api/setup/folders?path=/mnt/nas/filmer&query=alien",
  );

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(asked, [
    { path: "/mnt/nas/filmer", query: "alien", timeoutMs: FOLDER_TIMEOUT_MS, maxEntries: FOLDER_MAX_ENTRIES },
  ]);
});

test("showSystem=1 arrives as a boolean", async () => {
  asked = [];

  const response = await callJson(app, "/api/setup/folders?showSystem=1");

  assert.equal(response.status, 200, JSON.stringify(response.body));
  // The bounds travel with the query because the route resolves them: the
  // reader is a pure module and must not open the database to find out how long
  // it may wait.
  assert.deepEqual(asked, [
    { showSystem: true, timeoutMs: FOLDER_TIMEOUT_MS, maxEntries: FOLDER_MAX_ENTRIES },
  ]);
});

test("a refused path is a 400 that keeps the sentence", async () => {
  asked = [];
  answer = async () => {
    throw new RangeError("path must be an absolute path");
  };

  const response = await callJson(app, "/api/setup/folders?path=relative");

  assert.equal(response.status, 400);
  assert.equal((response.body as { error: { message: string } }).error.message, "path must be an absolute path");
  assert.deepEqual(
    asked,
    [{ path: "relative", timeoutMs: FOLDER_TIMEOUT_MS, maxEntries: FOLDER_MAX_ENTRIES }],
    "the route asks before it refuses",
  );
});

test("the listing route is a GET only", async () => {
  const response = await callJson(app, "/api/setup/folders", { method: "POST" });

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
});

test("the configured library root arrives in configured", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "import.library_root", value: "/mnt/nas/Filmer" }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));

  asked = [];
  answer = async () => ORIGINS;
  const response = await callJson(app, "/api/setup/folders");

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(asked[0]?.configured, "/mnt/nas/Filmer");
});
