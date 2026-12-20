/**
 * The first-run answer through the real app.
 *
 * A fresh state directory must read as a first run and point at `roots`; then
 * the two steps the wizard offers — `PATCH /api/settings` for the roots and
 * `POST /api/providers` for a client — must move the answer without any setup
 * route of their own. That is the whole claim of the page: it composes existing
 * routes, so this spec drives those routes and reads the transition back from
 * `GET /api/setup`.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";

import {
  callJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

interface SetupBody {
  readonly firstRun: boolean;
  readonly checks: readonly { readonly id: string; readonly ok: boolean; readonly detail: string }[];
  readonly ready: boolean;
  readonly next: string | null;
}

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function checkOf(body: SetupBody, id: string): { ok: boolean; detail: string } {
  const found = body.checks.find((candidate) => candidate.id === id);
  assert.ok(found !== undefined, `the report is missing the ${id} check`);
  return found;
}

test("a fresh state directory is a first run that starts at roots", async () => {
  const response = await callJson(app, "/api/setup");

  assert.equal(response.status, 200);
  const body = response.body as SetupBody;
  assert.equal(body.firstRun, true);
  assert.equal(body.ready, false);
  assert.equal(body.next, "roots");
  assert.equal(body.checks.length, 5);
  assert.equal(checkOf(body, "roots").ok, false);
  assert.match(checkOf(body, "roots").detail, /blank/);
  assert.equal(checkOf(body, "provider").ok, false);
  assert.equal(checkOf(body, "site").ok, false);
  assert.equal(checkOf(body, "library").ok, false);
  // The online lookups are informational: a fresh install has MusicBrainz from
  // the defaulted contact and works without TMDb or AcoustID.
  assert.equal(checkOf(body, "lookups").ok, false);
  assert.match(checkOf(body, "lookups").detail, /MusicBrainz ready by default/);
  assert.match(checkOf(body, "lookups").detail, /TMDb and AcoustID not set/);
});

test("the roots go in through PATCH /api/settings, and the answer moves to provider", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.download_root", value: "/downloads" },
      { key: "import.library_root", value: "/library" },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.deepEqual(written.body.changed.sort(), [
    "import.download_root",
    "import.library_root",
  ]);

  const settings = await callJson(app, "/api/settings");
  assert.equal(settingValue(settings.body, "import.download_root"), "/downloads");
  assert.equal(settingValue(settings.body, "import.library_root"), "/library");

  const response = await callJson(app, "/api/setup");
  const body = response.body as SetupBody;
  assert.equal(body.firstRun, false);
  assert.equal(body.next, "provider");
  assert.equal(checkOf(body, "roots").ok, true);
  assert.equal(checkOf(body, "roots").detail.includes("/downloads"), false);
});

test("a client through POST /api/providers moves the answer to indexer", async () => {
  const created = await postJson(app, "/api/providers", {
    id: "e2e-qbt",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "qBittorrent",
    enabled: true,
    settings: { baseUrl: "http://127.0.0.1:8080" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const response = await callJson(app, "/api/setup");
  const body = response.body as SetupBody;
  assert.equal(body.firstRun, false);
  assert.equal(body.next, "site");
  assert.equal(body.ready, false);
  assert.equal(checkOf(body, "provider").ok, true);
  assert.match(checkOf(body, "provider").detail, /1 enabled download client/);
});

test("an indexer through POST /api/providers makes the install ready", async () => {
  const created = await postJson(app, "/api/providers", {
    id: "e2e-torznab",
    kind: "site",
    implementation: "torznab",
    name: "Torznab",
    enabled: true,
    settings: { baseUrl: "https://tracker.example" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const response = await callJson(app, "/api/setup");
  const body = response.body as SetupBody;
  assert.equal(body.firstRun, false);
  assert.equal(body.ready, true);
  assert.equal(body.next, null);
  assert.equal(checkOf(body, "site").ok, true);
  // No import has run, so the library is still empty; it never blocks ready.
  assert.equal(checkOf(body, "library").ok, false);
});

test("the roots discovery reports what the process can reach, and never invents a path", async () => {
  const response = await callJson(app, "/api/setup/roots");
  assert.equal(response.status, 200);

  const roots = (response.body as { roots: { path: string; mount: boolean; ephemeral: boolean; writable: boolean }[] }).roots;
  assert.ok(Array.isArray(roots) && roots.length > 0, "at least the root is offered");

  // The root is always present and always ephemeral: a write under it lands in
  // the container's writable layer, which is the fact the wizard warns about.
  const root = roots.find((candidate) => candidate.path === "/");
  assert.ok(root !== undefined);
  assert.equal(root.ephemeral, true);

  for (const candidate of roots) {
    assert.ok(candidate.path.startsWith("/"), "every candidate is absolute");
    assert.equal(typeof candidate.mount, "boolean");
    assert.equal(typeof candidate.writable, "boolean");
  }
});

test("the preflight refuses a root that is not there, and passes one that is writable", async () => {
  const missing = await postJson(app, "/api/setup/verify", {
    downloadRoot: "/definitely-not-here-freebootarr",
    libraryRoot: "/tmp",
  });
  assert.equal(missing.status, 200, "a refusal is an answer, not a 4xx");
  const refused = missing.body as { ok: boolean; problems: { key: string; reason: string }[] };
  assert.equal(refused.ok, false);
  assert.equal(refused.problems.length, 1, "only the missing one is a problem");
  assert.equal(refused.problems[0]?.key, "import.download_root");
  assert.match(refused.problems[0]?.reason ?? "", /does not exist/);
  assert.deepEqual(missing.body.warnings, [], "a missing download root has no mount to compare");

  const good = await postJson(app, "/api/setup/verify", { libraryRoot: "/tmp" });
  assert.equal(good.status, 200);
  const accepted = good.body as { ok: boolean; roots: { probe?: { ok: boolean } }[] };
  assert.equal(accepted.ok, true);
  // The probe is the real write test: create, read back, remove.
  assert.equal(accepted.roots[0]?.probe?.ok, true, "a writable directory passes the write probe");
  assert.deepEqual(good.body.warnings, [], "one candidate is not a pair");
});

test("a read-only library root passes, and says what will refuse", async () => {
  const state = await fs.realpath(app.stateDir);
  const library = join(state, "read-only-library");
  await fs.mkdir(library, { recursive: true });
  await fs.chmod(library, 0o555);
  try {
    const result = await postJson(app, "/api/setup/verify", { libraryRoot: library });
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true, "a library root only needs read");
    assert.deepEqual(result.body.problems, []);
    const warning = (result.body.warnings as { code: string; reason: string; key: string }[]).find(
      (entry) => entry.code === "read-only",
    );
    assert.ok(warning, "the root is reported as read-only");
    assert.equal(warning.key, "import.library_root");
    assert.match(warning.reason, /Scanning, adopting and every preview work/);
    assert.match(warning.reason, /organise and tag repair will refuse/);
    const identity = result.body.roots[0] as { serverUid: number; ownerUid: number; mode: string };
    assert.match(warning.reason, new RegExp(`${identity.serverUid}`), "the sentence names this server's uid");
    assert.match(warning.reason, new RegExp(identity.mode), "the sentence names the folder's mode");
  } finally {
    await fs.chmod(library, 0o755);
    await fs.rm(library, { recursive: true, force: true });
  }
});

test("an unreadable root is refused with both identities in the sentence", async (t) => {
  const state = await fs.realpath(app.stateDir);
  const library = join(state, "unreadable-library");
  await fs.mkdir(library, { recursive: true });
  // Deny read without relying on the test user's privileges: the check is the
  // syscall, so the mock is the honest way to prove the sentence.
  const access = fs.access;
  t.mock.method(fs, "access", async (target: Parameters<typeof fs.access>[0], mode?: number) => {
    if (String(target) === library && mode === fs.constants.R_OK) {
      const error = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
      error.code = "EACCES";
      throw error;
    }
    return access(target, mode);
  });
  try {
    const result = await postJson(app, "/api/setup/verify", { libraryRoot: library });
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, false);
    const problem = (result.body.problems as { key: string; reason: string }[])[0];
    assert.ok(problem);
    assert.match(problem.reason, /cannot be read by the server's user/);
    assert.match(problem.reason, /this server runs as \d+:\d+/);
    assert.match(problem.reason, /the folder is \d+:\d+ mode \d{4}/);
    assert.match(problem.reason, /add uid=\/gid= to the mount/);
  } finally {
    await fs.rm(library, { recursive: true, force: true });
  }
});

test("preflight warns about separate mounts of one device without blocking setup", async (t) => {
  const state = await fs.realpath(app.stateDir);
  const media = join(state, "media");
  const downloadRoot = join(media, "downloads");
  const libraryMount = join(media, "library");
  const libraryRoot = join(state, "library-link");
  const movie = join(media, "movies");
  const music = join(media, "music");
  await Promise.all([downloadRoot, libraryMount, movie, music].map((root) => fs.mkdir(root, { recursive: true })));
  await fs.symlink(libraryMount, libraryRoot, "dir");
  assert.equal((await fs.stat(downloadRoot)).dev, (await fs.stat(libraryRoot)).dev);

  // Model bind mounts without requiring mount privileges. The directories,
  // write probes and symlink resolution still use the real filesystem.
  const mountTable = ["/", media, libraryMount, movie]
    .map((target) => `fixture ${target.replaceAll(" ", "\\040")} ext4 rw 0 0\n`)
    .join("");
  const readFile = fs.readFile;
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) =>
    args[0] === "/proc/mounts" ? mountTable : readFile(...args),
  );

  const result = await postJson(app, "/api/setup/verify", {
    downloadRoot,
    libraryRoot,
    mediaRoots: { movie, music },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.deepEqual(result.body.problems, []);
  const warnings = result.body.warnings as { key: string; path: string; reason: string }[];
  assert.deepEqual(warnings.map(({ reason, ...warning }) => warning), [
    { key: "import.library_root", path: libraryRoot, code: "separate-mounts", downloadMount: media, libraryMount },
    { key: "media.movie.library_root", path: movie, code: "separate-mounts", downloadMount: media, libraryMount: movie },
  ]);
  for (const warning of warnings) {
    assert.match(warning.reason, /copy files instead of hardlinking/);
    assert.match(warning.reason, /under one mount/);
  }
});

test("setup preflights scoped destinations before configuration is written", async () => {
  const response = await postJson(app, "/api/setup/verify", {
    downloadRoot: app.stateDir,
    mediaRoots: { movie: `${app.stateDir}/not-mounted`, music: app.stateDir },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, false);
  assert.deepEqual(
    response.body.problems.map((problem: { key: string }) => problem.key),
    ["media.movie.library_root"],
  );
  const current = await callJson(app, "/api/settings");
  assert.equal(settingValue(current.body, "media.movie.library_root"), "");
});

test("a scan refuses without consent and refuses a public target", async () => {
  const noConsent = await postJson(app, "/api/setup/scan", { target: "127.0.0.1" });
  assert.equal(noConsent.status, 400);
  assert.match(
    String((noConsent.body as { error?: { message?: string } }).error?.message ?? ""),
    /explicit consent/,
  );

  // Consent is not a licence to probe somebody else's network.
  const publicTarget = await postJson(app, "/api/setup/scan", { consent: true, target: "8.8.8.0/24" });
  assert.equal(publicTarget.status, 400);
  assert.match(
    String((publicTarget.body as { error?: { message?: string } }).error?.message ?? ""),
    /not a private address/,
  );

  // Nor to sweep a whole /16.
  const wide = await postJson(app, "/api/setup/scan", { consent: true, target: "10.0.0.0/16" });
  assert.equal(wide.status, 400);
});

test("a scan refuses an unknown backend and a missing external scanner", async () => {
  const unknownBackend = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "127.0.0.1",
    backend: "nmap",
  });
  assert.equal(unknownBackend.status, 400);
  assert.match(
    String((unknownBackend.body as { error?: { message?: string } }).error?.message ?? ""),
    /backend must be "connect" or "naabu"/,
  );

  const unknownType = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "127.0.0.1",
    scanType: "ack",
  });
  assert.equal(unknownType.status, 400);
  assert.match(
    String((unknownType.body as { error?: { message?: string } }).error?.message ?? ""),
    /scanType must be "connect" or "syn"/,
  );

  // The test image has no naabu binary, so choosing it is a refusal before a
  // probe is sent — not a scan that quietly finds nothing.
  const missing = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "127.0.0.1",
    backend: "naabu",
  });
  assert.equal(missing.status, 400);
  assert.match(
    String((missing.body as { error?: { message?: string } }).error?.message ?? ""),
    /naabu is not installed/,
  );
});

test("a scan of loopback with consent answers a report, and says what it touched", async () => {
  // Nothing of ours listens on these ports, so the honest result is "no
  // candidates" plus the count of probes sent — a scan that reported only hits
  // would be indistinguishable from one that never ran.
  const response = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "127.0.0.1",
    timeoutMs: 300,
  });
  assert.equal(response.status, 200);
  const report = response.body as {
    hosts: string[];
    ports: number[];
    candidates: unknown[];
    probes: number;
    hint: string | null;
  };
  assert.deepEqual(report.hosts, ["127.0.0.1"]);
  assert.ok(report.ports.length > 0, "the report names the ports it tried");
  assert.equal(report.probes, report.hosts.length * report.ports.length);
  assert.equal(report.candidates.length, 0);
  assert.match(String(report.hint), /refuses immediately|firewalled/);
});

test("one scan can cover several networks, and reports every one", async () => {
  const response = await postJson(app, "/api/setup/scan", {
    consent: true,
    targets: ["127.0.0.1", "127.0.0.2"],
    timeoutMs: 300,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const report = response.body as {
    targets: string[];
    hosts: string[];
    ports: number[];
    probes: number;
  };
  assert.deepEqual(report.targets, ["127.0.0.1", "127.0.0.2"]);
  assert.deepEqual(report.hosts, ["127.0.0.1", "127.0.0.2"]);
  assert.equal(report.probes, report.hosts.length * report.ports.length);
});

test("a network list is bounded and every member must stay private", async () => {
  const tooMany = await postJson(app, "/api/setup/scan", {
    consent: true,
    targets: ["127.0.0.1", "127.0.0.2", "127.0.0.3", "127.0.0.4"],
    timeoutMs: 300,
  });
  assert.equal(tooMany.status, 400);
  assert.match(
    String((tooMany.body as { error?: { message?: string } }).error?.message ?? ""),
    /at most 3 networks/,
  );

  const publicMember = await postJson(app, "/api/setup/scan", {
    consent: true,
    targets: ["127.0.0.1", "8.8.8.0/24"],
    timeoutMs: 300,
  });
  assert.equal(publicMember.status, 400);
  assert.match(
    String((publicMember.body as { error?: { message?: string } }).error?.message ?? ""),
    /not a private address/,
  );
});

test("a scan stops probing when the client goes away", async (t) => {
  // Port 5000 is the sweep's first port, and this listener accepts and never
  // answers. A connection here proves the route is inside a probe, so the
  // socket closing afterwards is evidence that the sweep stopped — not that
  // the client gave up on a server still dialling.
  const sockets = new Set<Socket>();
  let firstConnection: () => void = () => undefined;
  const connected = new Promise<void>((resolve) => {
    firstConnection = resolve;
  });
  const server = createServer((socket) => {
    sockets.add(socket);
    // A paused socket never reads the peer's FIN, so its `close` would only
    // arrive at teardown; draining it makes the abort observable within the test.
    socket.resume();
    firstConnection();
    socket.on("error", () => undefined);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(5_000, "127.0.0.1", () => resolve());
    });
  } catch {
    t.skip("port 5000 is not free on this host, so the in-flight probe cannot be observed");
    return;
  }

  const timedOut = (message: string): Promise<never> =>
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error(message)), 3_000));
  const closed = new Promise<void>((resolve) => {
    server.on("connection", (socket) => socket.on("close", () => resolve()));
  });

  try {
    const controller = new AbortController();
    const request = fetch(`${app.base}/api/setup/scan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ consent: true, target: "127.0.0.1", timeoutMs: 5_000 }),
      signal: controller.signal,
    });

    await Promise.race([
      connected,
      timedOut("the scan never reached the listener on port 5000"),
    ]);
    controller.abort();
    await assert.rejects(
      request,
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );

    await Promise.race([
      closed,
      timedOut("the sweep kept its probe open after the caller disconnected"),
    ]);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
