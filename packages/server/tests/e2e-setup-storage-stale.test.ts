/**
 * A saved device whose mount is gone, named where a person already looks.
 *
 * The folders step asks for a root and `GET /api/setup` calls it good as soon as
 * it is absolute; a path under a vanished CIFS mount is still absolute, so the
 * checklist cannot tell the person why the import fails. The device row can: it
 * remembers the share and the mount plan. This file proves the two places that
 * answer with that knowledge — the roots check and the storage list — from one
 * saved row, over the real app and the real store.
 *
 * Two paths are fixtures rather than either host's:
 *
 * - `/media/movie` is the container path the plan was made for. It is
 *   deliberately absent: a root that exists here would be a different test.
 * - the "still there" root is the harness's own state directory, declared a
 *   mount in a mocked `/proc/mounts`, because a real bind mount needs privileges
 *   — the same shape `e2e-setup.test.ts` uses.
 *
 * Only the mount table the storage routes read is injected; the setup check runs
 * its own local `describeFsPath`, which is the point of it.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import type { FsRootCandidate, StorageDeviceInput, StorageMount } from "@freebootarr/core";

import { callJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

/** The container path the plan was made for; no checkout has a `/media/movie`. */
const CONTAINER_PATH = "/media/movie";
const SHARE = "Filmer";
const DEVICE_ID = "truenas-filmer";

interface SetupBody {
  readonly checks: readonly { readonly id: string; readonly ok: boolean; readonly detail: string }[];
}

interface DeviceListBody {
  readonly devices: readonly { readonly id: string; readonly mountState: string }[];
}

const GONE_PLAN: StorageMount = {
  environment: "linux",
  style: "host-mount",
  hostPath: "/mnt/nas/Filmer",
  containerPath: CONTAINER_PATH,
  share: SHARE,
  auth: "guest",
  plannedAt: "2026-12-07T18:30:00.000Z",
};

function livePlan(path: string): StorageMount {
  return { ...GONE_PLAN, hostPath: "/mnt/nas/live", containerPath: path };
}

/** The mount table `GET /api/storage` compares a saved plan against. */
let roots: FsRootCandidate[] = [];
let app: E2eApp;

before(async () => {
  app = await startE2eApp({ app: { storage: { mounts: async () => roots } } });
});

after(async () => {
  await app.close();
});

function candidate(path: string, overrides: Partial<FsRootCandidate> = {}): FsRootCandidate {
  return { path, mount: true, ephemeral: false, writable: true, children: [], ...overrides };
}

function deviceBody(id: string, mount?: StorageMount): StorageDeviceInput & { id: string } {
  return {
    id,
    name: "TrueNAS",
    vendor: "truenas",
    host: "192.168.77.71",
    addresses: ["192.168.77.71"],
    protocols: ["smb"],
    shares: [{ protocol: "smb", name: SHARE, access: "anonymous" }],
    evidence: [{ seen: `SMB shares listed 1: ${SHARE}`, strength: "confirm" }],
    confidence: "confirmed",
    ...(mount === undefined ? {} : { mount }),
  };
}

function rootsCheckOf(body: SetupBody): { ok: boolean; detail: string } {
  const found = body.checks.find((check) => check.id === "roots");
  assert.ok(found !== undefined, "the report is missing the roots check");
  return found;
}

function deviceOf(body: DeviceListBody, id: string): { mountState: string } {
  const found = body.devices.find((device) => device.id === id);
  assert.ok(found !== undefined, `the list is missing ${id}`);
  return found;
}

async function setRoots(path: string): Promise<void> {
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.download_root", value: path },
      { key: "import.library_root", value: path },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
}

test("a root whose saved mount is gone is named, and the check still passes", async () => {
  await setRoots(CONTAINER_PATH);

  // The same request with no device saved: this is the answer the sentence is
  // appended to, and the `ok` it must not change.
  const baseline = await callJson(app, "/api/setup");
  const before = rootsCheckOf(baseline.body as SetupBody);
  assert.equal(before.ok, true);
  assert.equal(before.detail.includes("the mount is gone"), false);

  const saved = await postJson(app, "/api/storage", deviceBody(DEVICE_ID, GONE_PLAN));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.device.mount.share, SHARE, "the share round-trips through mount_json");

  const answered = await callJson(app, "/api/setup");
  const after = rootsCheckOf(answered.body as SetupBody);
  assert.equal(after.ok, before.ok, "the diagnosis is a sentence, never a new failure");
  assert.equal(
    after.detail,
    "The download root and effective library roots are set and absolute. " +
      'This root came from TrueNAS "Filmer"; the mount is gone. ' +
      "Re-check it on the storage page or mount it again.",
  );
});

test("a root that is still a writable mount is not accused of being gone", async (t) => {
  // The state directory exists and is writable; the mock is what makes it a
  // mount, so `describeFsPath` sees the durable path a bind mount would be.
  const live = app.stateDir;
  const table = ["/", live]
    .map((target) => `fixture ${target.replaceAll(" ", "\\040")} ext4 rw 0 0\n`)
    .join("");
  const readFile = fs.readFile;
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) =>
    args[0] === "/proc/mounts" ? table : readFile(...args),
  );

  await setRoots(live);
  const saved = await postJson(app, "/api/storage", deviceBody(DEVICE_ID, livePlan(live)));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));

  const answered = await callJson(app, "/api/setup");
  const check = rootsCheckOf(answered.body as SetupBody);
  assert.equal(check.ok, true);
  assert.equal(
    check.detail,
    "The download root and effective library roots are set and absolute.",
    "the same root, still mounted, earns no sentence",
  );
});

test("the storage list says missing while the mount is gone and mounted when it returns", async () => {
  const saved = await postJson(app, "/api/storage", deviceBody(DEVICE_ID, GONE_PLAN));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));

  // A table that lacks the planned path: the mount did not survive the restart.
  roots = [candidate("/"), candidate("/tmp", { mount: false, ephemeral: true })];
  const missing = await callJson(app, "/api/storage");
  assert.equal(missing.status, 200);
  assert.equal(deviceOf(missing.body as DeviceListBody, DEVICE_ID).mountState, "missing");

  const one = await callJson(app, `/api/storage/${DEVICE_ID}`);
  assert.equal(one.body.device.mountState, "missing", "the single read agrees with the list");

  // The same row, with the mount back in the table.
  roots = [candidate(CONTAINER_PATH)];
  const mounted = await callJson(app, "/api/storage");
  assert.equal(deviceOf(mounted.body as DeviceListBody, DEVICE_ID).mountState, "mounted");
  const reread = await callJson(app, `/api/storage/${DEVICE_ID}`);
  assert.equal(reread.body.device.mountState, "mounted");

  // A path that exists only in the container's writable layer is not a mount.
  roots = [candidate(CONTAINER_PATH, { mount: false, ephemeral: true })];
  const ephemeral = await callJson(app, "/api/storage");
  assert.equal(
    deviceOf(ephemeral.body as DeviceListBody, DEVICE_ID).mountState,
    "missing",
    "an ephemeral path is the ephemeral container, not the share",
  );
});

test("a device that never had a mount reads unknown, not missing", async () => {
  const saved = await postJson(app, "/api/storage", deviceBody("truenas-scan-only"));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.device.mountState, "unknown");

  roots = [];
  const listed = await callJson(app, "/api/storage");
  assert.equal(deviceOf(listed.body as DeviceListBody, "truenas-scan-only").mountState, "unknown");

  const one = await callJson(app, "/api/storage/truenas-scan-only");
  assert.equal(one.body.device.mountState, "unknown");
});
