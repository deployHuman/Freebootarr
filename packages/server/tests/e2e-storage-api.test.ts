/**
 * The storage routes through the real app.
 *
 * The store is the real `StorageStore` over the harness's migrated database, so
 * a save is read back from a second route rather than from the response that
 * wrote it. The two things that would leave the machine — the re-probe and the
 * authenticated browse — are injected, so this file never touches a LAN and the
 * credential assertions are about this code's own responses, not about a mock's
 * good manners.
 *
 * The last test is the read-only claim in its strongest form: two GETs must be
 * byte-identical and the event table must not move, because a read route that
 * records or timestamps anything is a writer wearing a GET.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { constants } from "node:fs";

import { createMountAccessCheck } from "@freebootarr/core";
import type {
  MountEntry,
  StorageCandidate,
  StorageDeviceInput,
  StorageScanOutcome,
  StorageShare,
} from "@freebootarr/core";

import type { StorageBrowseAnswer, StorageBrowseInput } from "../src/storage.js";
import { callJson, deleteJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const FILMER: StorageShare = {
  protocol: "nfs",
  name: "/mnt/storage/Filmer",
  path: "/mnt/storage/Filmer",
  access: "anonymous",
};

const MUSIC: StorageShare = {
  protocol: "smb",
  name: "Musik",
  access: "anonymous",
};

function deviceBody(
  id: string,
  overrides: Partial<StorageDeviceInput> = {},
): StorageDeviceInput & { id: string } {
  return {
    id,
    name: id,
    vendor: "truenas",
    host: "192.168.77.71",
    addresses: ["192.168.77.71"],
    protocols: ["nfs"],
    shares: [FILMER],
    evidence: [{ seen: "NFS exports /mnt/storage/Filmer", strength: "confirm" }],
    confidence: "confirmed",
    ...overrides,
  };
}

interface BrowseCall {
  readonly id: string;
  readonly username?: string | undefined;
  readonly password?: string | undefined;
  readonly apiKey?: string | undefined;
}

const scanHosts: string[] = [];
const browseCalls: BrowseCall[] = [];
let scanAnswer: StorageScanOutcome = { candidates: [], answers: [], probes: 0 };
let browseAnswer: StorageBrowseAnswer = { shares: [] };

const scanStorage = async (host: string): Promise<StorageScanOutcome> => {
  scanHosts.push(host);
  return scanAnswer;
};

const browse = async (input: StorageBrowseInput): Promise<StorageBrowseAnswer> => {
  browseCalls.push({
    id: input.device.id,
    username: input.username,
    password: input.password,
    apiKey: input.apiKey,
  });
  return browseAnswer;
};

let app: E2eApp;
let mountEntries: readonly MountEntry[] | null = [];
const permissionCalls: { path: string; mask: number }[] = [];
let stalledRead: Promise<void> | null = null;
const checkMountAccess = createMountAccessCheck(async (path, mask) => {
  permissionCalls.push({ path, mask });
  if (path === "/music" && (mask & constants.W_OK) !== 0) {
    throw Object.assign(new Error("fixture write denied"), { code: "EACCES" });
  }
  if (path === "/offline" && (mask & constants.R_OK) !== 0) await stalledRead;
});

before(async () => {
  app = await startE2eApp({ app: { storage: {
    scanStorage,
    browse,
    checkMountAccess,
    mountTable: async () => {
      if (mountEntries === null) throw Object.assign(new Error("no mount table"), { code: "ENOENT" });
      return mountEntries;
    },
    configuredFolders: () => ({
      downloadRoot: "/downloads/complete",
      libraryRoot: "",
      mediaRoots: { music: "/music", movie: "/movies", tv: "/tv/local/series" },
    }),
  } } });
});

after(async () => {
  await app.close();
});

/** Raw text, so a spec can assert a secret appears nowhere in the response. */
async function raw(
  route: string,
  init: RequestInit = {},
): Promise<{ status: number; text: string; headers: Headers }> {
  const response = await fetch(`${app.base}${route}`, init);
  return { status: response.status, text: await response.text(), headers: response.headers };
}

function postSecret(route: string, body: unknown): Promise<{ status: number; text: string; headers: Headers }> {
  return raw(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("a saved device is created, listed and read back", async () => {
  const created = await postJson(app, "/api/storage", deviceBody("filmer"));
  assert.equal(created.status, 201);
  assert.equal(created.body.device.id, "filmer");
  assert.equal(created.body.device.host, "192.168.77.71");
  assert.deepEqual(
    created.body.device.shares.map((share: StorageShare) => share.name),
    ["/mnt/storage/Filmer"],
  );

  const listed = await callJson(app, "/api/storage");
  assert.equal(listed.status, 200);
  assert.ok(
    listed.body.devices.some((device: { id: string }) => device.id === "filmer"),
    "the saved device is in the default list",
  );

  const got = await callJson(app, "/api/storage/filmer");
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.device, created.body.device);
});

test("a duplicate server_guid updates the row it already has", async () => {
  const first = await postJson(app, "/api/storage", deviceBody("guid-first", { serverGuid: "GUID-1" }));
  assert.equal(first.status, 201);

  const second = await postJson(
    app,
    "/api/storage",
    deviceBody("guid-second", {
      serverGuid: "GUID-1",
      host: "192.168.77.72",
      shares: [MUSIC],
    }),
  );
  assert.equal(second.status, 201);
  assert.equal(second.body.device.id, "guid-first", "the live GUID names the existing row");
  assert.equal(second.body.device.host, "192.168.77.72");
  assert.deepEqual(
    second.body.device.shares.map((share: StorageShare) => share.name),
    ["Musik"],
  );

  const listed = await callJson(app, "/api/storage");
  const matches = listed.body.devices.filter(
    (device: { serverGuid?: string }) => device.serverGuid === "GUID-1",
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, "guid-first");
  assert.equal(
    listed.body.devices.some((device: { id: string }) => device.id === "guid-second"),
    false,
    "the second save did not create a second row",
  );
});

test("archive hides the device and includeArchived shows the tombstone", async () => {
  await postJson(app, "/api/storage", deviceBody("forget-me"));

  const archived = await deleteJson(app, "/api/storage/forget-me");
  assert.equal(archived.status, 200);
  assert.equal(typeof archived.body.device.archivedAt, "string");

  const defaultList = await callJson(app, "/api/storage");
  assert.equal(
    defaultList.body.devices.some((device: { id: string }) => device.id === "forget-me"),
    false,
  );

  const all = await callJson(app, "/api/storage?includeArchived=1");
  const tombstone = all.body.devices.find(
    (device: { id: string }) => device.id === "forget-me",
  );
  assert.ok(tombstone !== undefined, "the archived row stays resolvable");
  assert.equal(tombstone.archivedAt, archived.body.device.archivedAt);

  const again = await deleteJson(app, "/api/storage/forget-me");
  assert.equal(again.status, 200, "archiving twice is idempotent");
  assert.equal(again.body.device.archivedAt, archived.body.device.archivedAt);
});

test("refresh re-probes the saved host and replaces the snapshot", async () => {
  const created = await postJson(
    app,
    "/api/storage",
    deviceBody("refresh-me", { host: "192.168.77.80" }),
  );
  assert.equal(created.status, 201);
  const seenBefore = created.body.device.lastSeenAt as string;

  const candidate: StorageCandidate = {
    host: "192.168.77.80",
    name: "truenas.local",
    vendor: "truenas",
    label: "TrueNAS",
    product: "TrueNAS",
    confidence: "confirmed",
    protocols: ["smb", "nfs"],
    shares: [MUSIC],
    evidence: [{ seen: "SMB shares listed 1: Musik", strength: "confirm" }],
  };
  scanAnswer = { candidates: [candidate], answers: [], probes: 9 };

  // The store's clock is real; a millisecond is enough to make the timestamp
  // difference the assertion is about (and is invisible to the route).
  await new Promise((resolve) => setTimeout(resolve, 5));

  const refreshed = await callJson(app, "/api/storage/refresh-me/refresh", { method: "POST" });
  assert.equal(refreshed.status, 200);
  assert.equal(scanHosts.at(-1), "192.168.77.80");
  assert.deepEqual(refreshed.body.found, scanAnswer);
  assert.deepEqual(
    refreshed.body.device.shares.map((share: StorageShare) => share.name),
    ["Musik"],
  );
  assert.notEqual(refreshed.body.device.lastSeenAt, seenBefore);

  const reread = await callJson(app, "/api/storage/refresh-me");
  assert.deepEqual(reread.body.device, refreshed.body.device, "the refresh was persisted");
});

test("an invalid save is a 400 that names the field", async () => {
  const publicAddress = await postJson(
    app,
    "/api/storage",
    deviceBody("public-address", { host: "8.8.8.8" }),
  );
  assert.equal(publicAddress.status, 400);
  assert.equal(publicAddress.body.error.details.field, "host");
  assert.match(publicAddress.body.error.message, /host/);

  const confidence = await postJson(app, "/api/storage", {
    ...deviceBody("bad-confidence"),
    confidence: "certain",
  });
  assert.equal(confidence.status, 400);
  assert.equal(confidence.body.error.details.field, "confidence");

  const addresses = await postJson(app, "/api/storage", {
    ...deviceBody("bad-addresses"),
    addresses: "192.168.77.71",
  });
  assert.equal(addresses.status, 400);
  assert.equal(addresses.body.error.details.field, "addresses");

  const mount = await postJson(app, "/api/storage", {
    ...deviceBody("bad-mount"),
    mount: "nfs",
  });
  assert.equal(mount.status, 400);
  assert.equal(mount.body.error.details.field, "mount");
});

test("an unknown id is a 404 with a sentence", async () => {
  const missing = await callJson(app, "/api/storage/absent");
  assert.equal(missing.status, 404);
  assert.match(missing.body.error.message, /does not exist/);

  const refresh = await callJson(app, "/api/storage/absent/refresh", { method: "POST" });
  assert.equal(refresh.status, 404);

  const plan = await callJson(app, "/api/storage/absent/mount-plan?share=x&environment=linux");
  assert.equal(plan.status, 404);
});

test("browse returns the injected share list and never echoes the credential", async () => {
  await postJson(
    app,
    "/api/storage",
    deviceBody("synology-lab", {
      vendor: "synology",
      host: "192.168.77.90",
      shares: [],
    }),
  );
  browseAnswer = {
    shares: [{ protocol: "smb", name: "video", access: "restricted" }],
  };

  const password = "correct-horse-battery-staple";
  const answered = await postSecret("/api/storage/synology-lab/browse", {
    username: "media",
    password,
    domain: "WORKGROUP",
  });
  assert.equal(answered.status, 200);
  const body = JSON.parse(answered.text) as { shares: StorageShare[] };
  assert.deepEqual(
    body.shares.map((share) => share.name),
    ["video"],
  );
  assert.equal(browseCalls.at(-1)?.id, "synology-lab");
  assert.equal(browseCalls.at(-1)?.password, password, "the transport received the credential");
  assert.equal(
    answered.text.includes(password),
    false,
    "the password appears nowhere in the response",
  );

  browseAnswer = { shares: [], refusal: "the device refused the sign-in (Synology error 400)" };
  const refused = await postSecret("/api/storage/synology-lab/browse", {
    username: "media",
    password,
  });
  assert.equal(refused.status, 200, "a typo is the device's sentence, not a 500");
  assert.equal(
    (JSON.parse(refused.text) as { refusal: string }).refusal,
    "the device refused the sign-in (Synology error 400)",
  );
  assert.equal(refused.text.includes(password), false);

  await postJson(
    app,
    "/api/storage",
    deviceBody("truenas-lab", { vendor: "truenas", host: "192.168.77.91", shares: [] }),
  );
  browseAnswer = {
    shares: [{ protocol: "smb", name: "Filmer", access: "restricted" }],
  };
  const apiKey = "truenas-api-key-0123456789";
  const keyed = await postSecret("/api/storage/truenas-lab/browse", { apiKey });
  assert.equal(keyed.status, 200);
  assert.equal(
    keyed.text.includes(apiKey),
    false,
    "the API key appears nowhere in the response",
  );
});

test("browse on a device with no authenticated transport is a 400", async () => {
  await postJson(
    app,
    "/api/storage",
    deviceBody("generic-nas", { vendor: "generic", host: "192.168.77.92", shares: [] }),
  );
  const refused = await postJson(app, "/api/storage/generic-nas/browse", {
    username: "media",
    password: "not-a-real-password",
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error.message, /not implemented/);
});

test("the mount plan is a plan and its YAML file is a download", async () => {
  await postJson(
    app,
    "/api/storage",
    deviceBody("plan-nas", {
      shares: [{ protocol: "smb", name: "Filmer", access: "anonymous" }],
      protocols: ["smb"],
    }),
  );

  const route =
    "/api/storage/plan-nas/mount-plan?share=Filmer&environment=linux&style=compose-volume" +
    "&containerPath=/media/movie";
  const planned = await callJson(app, route);
  assert.equal(planned.status, 200);
  assert.deepEqual(planned.body.plan.refusals, []);
  assert.equal(typeof planned.body.plan.environment, "string");
  const names = (planned.body.plan.files as { name: string }[]).map((file) => file.name);
  assert.ok(names.includes("compose.override.yaml"), `the plan has a YAML file (${names.join(", ")})`);

  const downloaded = await raw(`${route}&download=compose.override.yaml`);
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get("content-type") ?? "", /^text\/yaml/);
  assert.match(
    downloaded.headers.get("content-disposition") ?? "",
    /filename="compose\.override\.yaml"/,
  );
  assert.match(downloaded.text, /^services:/m);
  assert.match(downloaded.text, /driver_opts:/);

  const byAccept = await raw(route, { headers: { accept: "text/yaml" } });
  assert.equal(byAccept.status, 200);
  assert.match(byAccept.headers.get("content-type") ?? "", /^text\/yaml/);

  const unknownShare = await callJson(app, "/api/storage/plan-nas/mount-plan?share=nope&environment=linux");
  assert.equal(unknownShare.status, 404);

  const refused = await callJson(app, "/api/storage/plan-nas/mount-plan?share=Filmer&environment=nas-host");
  assert.equal(refused.status, 400);
  assert.ok(Array.isArray(refused.body.refusals), "a refused plan answers refusals");
  assert.ok(
    refused.body.refusals.some(
      (entry: { field: string }) => entry.field === "hostPath",
    ),
    "the NAS-host plan names the missing folder path",
  );
});

test("the live inventory joins visible mounts without a plan, preserving protocol and mount mode", async () => {
  const saved = await postJson(app, "/api/storage", deviceBody("visible-nas", {
    host: "192.168.77.80",
    addresses: ["nas-lab.local"],
    protocols: ["smb", "nfs"],
    shares: [
      { protocol: "smb", name: "Movies", access: "anonymous" },
      { protocol: "smb", name: "Music", access: "anonymous" },
      { protocol: "smb", name: "TV", access: "anonymous" },
      { protocol: "smb", name: "Dump", access: "anonymous" },
      { protocol: "nfs", name: "/mnt/storage/Dump", access: "anonymous" },
    ],
  }));
  assert.equal(saved.body.device.mountState, "unknown");
  mountEntries = [
    { source: "//music-fixture.local/musik", target: "/archive", fstype: "cifs", options: ["rw"] },
    { source: "//192.168.77.80/Dump/downloading", target: "/downloads", fstype: "cifs", options: ["rw", "username=not-for-the-response"] },
    { source: "//192.168.77.80/Music Videos", target: "/mixed", fstype: "cifs", options: ["rw"] },
    { source: "//NAS-LAB.LOCAL./movies", target: "/movies", fstype: "cifs", options: ["ro"] },
    { source: "//192.168.77.80/Music", target: "/music", fstype: "smb3", options: ["ro"] },
    { source: "//192.168.77.80/TV", target: "/tv", fstype: "cifs", options: ["ro"] },
    { source: "/dev/fixture", target: "/tv/local", fstype: "ext4", options: ["rw"] },
  ];
  try {
    const route = "/api/storage/mounts/visible";
    const before = await callJson(app, "/api/events?limit=1000");
    const current = await callJson(app, route);
    assert.equal(current.status, 200);
    assert.deepEqual(current.body.mounts.map((mount: {
      path: string; mode: string; usedBy: string[]; suggestedPurpose?: string;
      matches: { deviceId: string; protocol: string; name: string }[];
    }) => [mount.path, mount.mode, mount.usedBy, mount.suggestedPurpose, mount.matches]), [
      ["/archive", "rw", [], "music", []],
      ["/downloads", "rw", ["download"], undefined, [{ deviceId: "visible-nas", protocol: "smb", name: "Dump" }]],
      ["/mixed", "rw", [], undefined, []],
      ["/movies", "ro", ["movie"], undefined, [{ deviceId: "visible-nas", protocol: "smb", name: "Movies" }]],
      ["/music", "ro", ["music"], undefined, [{ deviceId: "visible-nas", protocol: "smb", name: "Music" }]],
      ["/tv", "ro", [], "tv", [{ deviceId: "visible-nas", protocol: "smb", name: "TV" }]],
    ]);
    assert.doesNotMatch(JSON.stringify(current.body), /username|not-for-the-response/);
    assert.equal((await postJson(app, route, {})).status, 405);
    mountEntries = [];
    assert.deepEqual((await callJson(app, route)).body, { mounts: [] }, "a recheck never relies on cached discovery");
    mountEntries = null;
    const unavailable = await callJson(app, route);
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.body.error.message, /could not read its mount table/);
    const after = await callJson(app, "/api/events?limit=1000");
    assert.deepEqual(after.body.events, before.body.events, "the inventory writes no event or setting");
  } finally {
    mountEntries = [];
  }
});

test("an unlisted SMB share can generate a writable account mount without changing the saved device", async () => {
  const saved = await postJson(app, "/api/storage", deviceBody("private-nas", { protocols: ["smb"], shares: [] }));
  assert.equal(saved.status, 201);
  const route = "/api/storage/private-nas/mount-plan?share=Private&protocol=smb&manual=1&environment=linux&mode=rw&username=media";
  const output = await callJson(app, route);
  assert.equal(output.status, 200);
  const files = output.body.plan.files as { name: string; content: string }[];
  assert.match(files.find((file) => file.name === "compose.override.yaml")?.content ?? "", /read_only: false/);
  const fstab = files.find((file) => file.name === "fstab.example")?.content ?? "";
  assert.match(fstab, /\/\/192\.168\.77\.71\/Private.*credentials=\/etc\/freebootarr\/smb-.*,\brw,/);
  assert.equal(files.find((file) => file.name === "smb-credentials.example")?.content, "username=media\npassword=REPLACE_ME\n");
  assert.equal((await callJson(app, `${route}&style=compose-volume`)).status, 400);
  assert.deepEqual((await callJson(app, "/api/storage/private-nas")).body, saved.body);
});

test("mount checks distinguish bind mode, denied permissions and a missing bind without writing", async () => {
  mountEntries = [
    { source: "//nas-lab/Movies", target: "/movies", fstype: "cifs", options: ["ro"] },
    { source: "//nas-lab/Music", target: "/music", fstype: "cifs", options: ["rw"] },
    { source: "docker-desktop", target: "/downloads", fstype: "virtiofs", options: ["rw"] },
  ];
  permissionCalls.length = 0;
  const route = "/api/storage/mounts/check";
  try {
    const before = await callJson(app, "/api/events?limit=1000");
    const movies = await callJson(app, `${route}?path=/movies`);
    assert.equal(movies.status, 200);
    assert.equal(movies.body.mode, "ro");
    assert.deepEqual(movies.body.identity, { uid: process.getuid?.() ?? null, gid: process.getgid?.() ?? null });
    assert.deepEqual(movies.body.access, { read: { status: "allowed" }, write: { status: "read-only" } });
    assert.deepEqual(permissionCalls, [{ path: "/movies", mask: constants.R_OK | constants.X_OK }]);
    assert.match(movies.body.command, /docker inspect --type container/);
    assert.ok(movies.body.command.includes(movies.body.script.content), "the copied command runs the full host script");
    assert.equal(movies.body.deployEnv.content, "FREEBOOTARR_MOVIES_MODE=rw\n");
    assert.doesNotMatch(movies.body.script.content, /docker compose/);
    assert.match(movies.body.script.content, /docker inspect --type container/);
    const denied = await callJson(app, `${route}?path=/music`);
    assert.equal(denied.body.mode, "rw");
    assert.deepEqual(denied.body.access.write, { status: "denied", code: "EACCES" });
    const writable = await callJson(app, `${route}?path=/downloads`);
    assert.deepEqual(writable.body.access.write, { status: "allowed" });
    assert.equal(writable.body.deployEnv, undefined, "downloads has no library mode variable");

    const previousCalls = permissionCalls.length;
    const child = await callJson(app, `${route}?path=/downloads/complete`);
    assert.equal(child.body.access, null, "an arbitrary folder is not a mount");
    mountEntries = [];
    const gone = await callJson(app, `${route}?path=/movies`);
    assert.equal(gone.body.access, null, "a missing mount cannot be confused with the directory left behind");
    assert.equal(gone.body.mode, null);
    assert.equal(permissionCalls.length, previousCalls, "neither path was sent to the filesystem checker");
    assert.equal((await callJson(app, `${route}?path=/movies/../etc`)).status, 400);
    assert.equal((await postJson(app, `${route}?path=/movies`, {})).status, 405);
    const after = await callJson(app, "/api/events?limit=1000");
    assert.deepEqual(after.body.events, before.body.events);
  } finally {
    mountEntries = [];
  }
});

test("repeated access checks of a stalled mount time out without queuing a duplicate read", async () => {
  mountEntries = [{ source: "nas-lab:/export", target: "/offline", fstype: "nfs4", options: ["ro"] }];
  permissionCalls.length = 0;
  let release = () => {};
  stalledRead = new Promise<void>((resolve) => { release = resolve; });
  try {
    const timeoutMs = 1357;
    assert.equal((await patchJson(app, "/api/settings", {
      updates: [{ key: "setup.folder_timeout_ms", value: timeoutMs }],
    })).status, 200);
    const path = "/api/storage/mounts/check?path=/offline";
    const results = await Promise.all([callJson(app, path), callJson(app, path)]);
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.access, { read: { status: "timed-out" }, write: { status: "read-only" } });
      assert.ok(result.body.script.content.includes(`"$path" '${timeoutMs}' "$kind"`));
    }
    assert.equal(permissionCalls.length, 1, "both HTTP checks waited on the same filesystem call");
  } finally {
    release();
    stalledRead = null;
    mountEntries = [];
    assert.equal((await patchJson(app, "/api/settings", {
      updates: [{ key: "setup.folder_timeout_ms", value: null }],
    })).status, 200);
  }
});

test("a read writes nothing: identical bodies and no new event rows", async () => {
  const before = await callJson(app, "/api/events?limit=1000");
  assert.equal(before.status, 200);

  const first = await callJson(app, "/api/storage?includeArchived=1");
  const second = await callJson(app, "/api/storage?includeArchived=1");
  assert.deepEqual(second.body, first.body);

  const read = await callJson(app, "/api/storage/filmer");
  assert.equal(read.status, 200);

  const after = await callJson(app, "/api/events?limit=1000");
  assert.equal(after.status, 200);
  assert.deepEqual(
    after.body.events.map((event: { id: number }) => event.id),
    before.body.events.map((event: { id: number }) => event.id),
    "no read route appended an event",
  );
});

test("mountState is derived on read from the real mount table, never from a saved claim", async () => {
  // The default `mounts` dep is the real listing, so this device is read against
  // what this process has mounted rather than against a fixture. `/` is always
  // listed and always the container's own writable layer: a plan that points
  // there is missing, whatever the row says it planned.
  const mount = {
    environment: "linux" as const,
    style: "host-mount" as const,
    containerPath: "/",
    share: "Filmer",
    auth: "guest" as const,
    plannedAt: "2026-12-07T18:30:00.000Z",
  };
  const created = await postJson(app, "/api/storage", deviceBody("planned-root", { mount }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.device.mountState, "missing");
  assert.deepEqual(created.body.device.mount, mount, "the plan itself is stored as it was given");

  const listed = await callJson(app, "/api/storage");
  const row = listed.body.devices.find((device: { id: string }) => device.id === "planned-root");
  assert.equal(row.mountState, "missing", "the list and the single read agree");

  const got = await callJson(app, "/api/storage/planned-root");
  assert.deepEqual(got.body.device, created.body.device, "one shape on every device route");

  // A device the scan found, with nothing mounted, has nothing to report.
  const plain = await postJson(app, "/api/storage", deviceBody("never-planned"));
  assert.equal(plain.body.device.mountState, "unknown");
  assert.equal("mount" in plain.body.device, false, "the record still has no plan");
});
