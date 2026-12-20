import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import StoragePage from "../app/storage/page";
import type { StorageCandidate, StorageDeviceView, VisibleStorageMount } from "../lib/types";
import {
  assertNoForbiddenText,
  deferred,
  freezeNow,
  installFetch,
  json,
  overviewFixture,
  FIXED_NOW,
  type FetchCall,
  type FetchHandler,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function device(overrides: Partial<StorageDeviceView> = {}): StorageDeviceView {
  return {
    id: "dev-1",
    name: "truenas",
    vendor: "truenas",
    product: "SCALE",
    host: "192.168.77.71",
    addresses: ["192.168.77.71"],
    protocols: ["smb", "nfs"],
    shares: [
      { protocol: "smb", name: "Filmer", path: "/mnt/storage/Filmer", access: "anonymous" },
      { protocol: "nfs", name: "/mnt/storage/Serier", access: "anonymous", readOnly: true },
    ],
    evidence: [{ seen: "TLS certificate O=iXsystems", strength: "confirm" }],
    confidence: "confirmed",
    discoveredAt: "2026-12-07T10:00:00.000Z",
    lastSeenAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * Every page carries the shell, so the overview, matrix and media reads are
 * part of the fixture; a test that forgets one fails loudly instead of
 * rendering a half-empty shell.
 */
function handlerFor(
  respond: (call: FetchCall) => Response | null,
  devices: StorageDeviceView[] = [],
): FetchHandler {
  return (call) => {
    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/storage" && call.method === "GET") return json({ devices });
    if (call.url === "/api/storage/mounts/visible" && call.method === "GET") return json({ mounts: [] });
    if (call.url === "/api/setup/network" && call.method === "GET") {
      return json({
        target: "192.168.77.0/24",
        source: "opened-on",
        useful: true,
        detail: "You opened this page on 192.168.77.0/24.",
        candidates: [],
        commonTargets: [],
      });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

async function savedRegion(): Promise<HTMLElement> {
  return screen.findByRole("region", { name: "Saved devices" });
}

test("the saved list joins a read-only mount only to the matching protocol and share", async () => {
  const listed = device();
  const mount: VisibleStorageMount = {
    path: "/movies",
    source: "//192.168.77.71/filmer",
    share: { protocol: "smb", host: "192.168.77.71", name: "filmer" },
    mode: "ro",
    usedBy: ["movie"],
    matches: [{ deviceId: listed.id, protocol: "smb", name: "Filmer" }],
  };
  stub = installFetch(handlerFor((call) =>
    call.url === "/api/storage/mounts/visible" ? json({ mounts: [mount] }) : null,
  [listed]));
  render(<StoragePage />);

  assert.ok(screen.getByRole("heading", { name: "Storage", level: 1 }));
  const region = await savedRegion();
  const text = region.textContent ?? "";

  assert.match(text, /truenas/);
  assert.match(text, /TrueNAS · SCALE/);
  // A vendor-only probe sets both fields to the brand; the line says it once.
  assert.doesNotMatch(text, /TrueNAS · TrueNAS/);
  assert.match(text, /192\.168\.77\.71/);
  assert.match(text, /Confirmed/);
  assert.ok(await within(region).findByText("1 of 2 visible"));
  const locations = await screen.findByRole("region", { name: "Mounts visible to Freebootarr" });
  assert.match(locations.textContent ?? "", /\/moviesRead-onlyMovies/);

  // The summary line says what kind of shares these are before anything opens.
  const disclosure = within(region).getByRole("button", { name: "1 SMB · 1 NFS, shares for truenas" });
  const detailsRow = document.getElementById(disclosure.getAttribute("aria-controls") ?? "") as HTMLTableRowElement | null;
  const deviceRow = disclosure.closest("tr");
  assert.ok(detailsRow?.tagName === "TR" && deviceRow?.nextElementSibling === detailsRow);
  assert.equal(detailsRow.cells[0]?.colSpan, deviceRow.cells.length);
  assert.equal(disclosure.getAttribute("aria-expanded"), "false");
  assert.ok(detailsRow.hidden);

  fireEvent.click(disclosure);
  assert.equal(disclosure.getAttribute("aria-expanded"), "true");
  assert.ok(!detailsRow.hidden);
  assert.match(detailsRow.textContent ?? "", /Listed without sign-in/);
  assert.match(detailsRow.textContent ?? "", /\/movies · Read-only/);
  assert.match(detailsRow.textContent ?? "", /Not visible here/);
  assert.match(detailsRow.textContent ?? "", /read-only/);

  fireEvent.click(disclosure);
  assert.ok(detailsRow.hidden);
});

test("an inventory failure does not turn discovered shares into unmounted shares", async () => {
  stub = installFetch(handlerFor((call) => call.url === "/api/storage/mounts/visible"
    ? json({ error: { message: "no mount table" } }, 503)
    : null, [device()]));
  render(<StoragePage />);

  const region = await savedRegion();
  const text = region.textContent ?? "";
  assert.match(text, /Not checked/);
  assert.doesNotMatch(text, /0 of 2 visible/);
  assert.match((await screen.findByRole("alert")).textContent ?? "", /Couldn’t check mounts/);
});

test("the mount table distinguishes suggested purposes from configured usage", async () => {
  const mounts: VisibleStorageMount[] = [{
    path: "/music", source: "//nas-lab/musik", share: { protocol: "smb", host: "nas-lab", name: "musik" },
    mode: "rw", usedBy: [], suggestedPurpose: "music", matches: [],
  }, {
    path: "/movies", source: "//nas-lab/filmer", share: { protocol: "smb", host: "nas-lab", name: "filmer" },
    mode: "rw", usedBy: ["movie"], matches: [],
  }];
  stub = installFetch(handlerFor((call) => call.url === "/api/storage/mounts/visible" ? json({ mounts }) : null));
  render(<StoragePage />);

  const table = within(await screen.findByRole("region", { name: "Mounts visible to Freebootarr" }));
  const music = within(await table.findByRole("row", { name: /\/music\b/ }));
  assert.ok(music.getByText("Not configured"));
  assert.ok(music.getByText("Suggested: Music"));
  const movies = within(table.getByRole("row", { name: /\/movies\b/ }));
  assert.ok(movies.getByText("Movies"));
  assert.equal(movies.queryByText(/Suggested:/), null);
});

test("a suggested mount can be saved as its purpose's folder or opened in Settings", async () => {
  const musicMount: VisibleStorageMount = {
    path: "/music",
    source: "//nas-lab/musik",
    share: { protocol: "smb", host: "nas-lab", name: "musik" },
    mode: "rw",
    usedBy: [],
    suggestedPurpose: "music",
    matches: [],
  };
  let mounts: VisibleStorageMount[] = [musicMount];
  let sent: unknown = null;
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/storage/mounts/visible") return json({ mounts });
    if (call.url === "/api/settings" && call.method === "PATCH") {
      sent = (call.body as { updates: unknown }).updates;
      mounts = [{ ...musicMount, usedBy: ["music"], suggestedPurpose: undefined }];
      return json({ changed: ["media.music.library_root"], settings: [] });
    }
    return null;
  }));
  render(<StoragePage />);

  const table = within(await screen.findByRole("region", { name: "Mounts visible to Freebootarr" }));
  const row = within(await table.findByRole("row", { name: /\/music\b/ }));
  const settings = row.getByRole("link", { name: "Settings" });
  assert.equal(
    settings.getAttribute("href"),
    "/settings?scope=music&category=media#setting-media.music.library_root",
  );
  fireEvent.click(row.getByRole("button", { name: "Use for Music" }));

  await waitFor(() =>
    assert.deepEqual(sent, [{
      key: "media.music.library_root",
      value: "/music",
      note: "set from /storage",
    }]),
  );
  assert.ok(await screen.findByText("Music folder set to /music."));
  await waitFor(() => {
    const region = screen.getByRole("region", { name: "Mounts visible to Freebootarr" });
    const refreshed = within(region).getByRole("row", { name: /\/music\b/ });
    assert.ok(within(refreshed).getByText("Music"));
    assert.equal(within(refreshed).queryByRole("button", { name: "Use for Music" }), null);
  });
});

test("Check access explains a read-only mount and offers diagnostics, then rereads after a fix", async (t) => {
  const script = "#!/bin/sh\n# check Storage access\n";
  const command = `sh -s -- 'CONTAINER_NAME' <<'CHECK'\n${script}CHECK\n`;
  let mode: VisibleStorageMount["mode"] = "ro";
  const path = "/api/storage/mounts/check?path=%2Fmovies";
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/storage/mounts/visible") return json({ mounts: [{
      path: "/movies",
      source: "//nas-lab/Movies",
      share: { protocol: "smb", host: "nas-lab", name: "Movies" },
      mode,
      usedBy: ["movie"],
      matches: [],
    }] });
    if (call.url === path) return json({
      path: "/movies", mode, identity: { uid: 1000, gid: 1000 },
      access: { read: { status: "allowed" }, write: { status: mode === "ro" ? "read-only" : "allowed" } },
      command, script: { name: "check-storage-access.sh", content: script },
      deployEnv: { name: "storage.env", content: "FREEBOOTARR_MOVIES_MODE=rw\n" },
    });
    return null;
  }));
  render(<StoragePage />);

  const trigger = await screen.findByRole("button", { name: "Check access to /movies" });
  assert.equal(stub.calls.some((call) => call.url === path), false, "loading Storage does not probe permissions");
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Access check for /movies" });
  const panel = within(dialog);
  assert.ok(await panel.findByText("Find out what is read-only"));
  assert.ok(panel.getByText("App access").closest("li")?.textContent?.includes("Checked automatically"));
  assert.ok(panel.getByText("Read: Allowed"));
  assert.ok(panel.getByText("Write: Read-only filesystem"));
  assert.equal(panel.getByText("Host check").closest("li")?.getAttribute("aria-current"), "step");
  assert.ok(panel.getByText("Read-only"));
  assert.equal(panel.queryByRole("textbox"), null, "paste is optional");
  assert.equal(panel.queryByRole("radio"), null, "deployment choices wait for evidence");
  const diagnostics = panel.getByText("Troubleshooting details");
  assert.equal(diagnostics.closest("details")?.open, false);
  fireEvent.click(diagnostics);
  assert.ok(panel.getByText(/No Compose file is needed/));
  assert.ok(panel.getByText(/ask the host administrator/));
  fireEvent.click(panel.getByText("Preview host diagnostic command"));
  assert.ok(panel.getByText(command, { normalizer: (text) => text }));
  const clipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
  const copied: string[] = [];
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: { async writeText(value: string) { copied.push(value); } },
  });
  t.after(() => {
    if (clipboard === undefined) Reflect.deleteProperty(window.navigator, "clipboard");
    else Object.defineProperty(window.navigator, "clipboard", clipboard);
  });
  fireEvent.click(panel.getByRole("button", { name: "Copy host diagnostic command" }));
  fireEvent.click(panel.getByRole("button", { name: "Copy host diagnostic with sudo" }));
  await waitFor(() => assert.deepEqual(copied, [command, `sudo ${command}`]));
  const download = panel.getByRole<HTMLAnchorElement>("link", { name: "Download host diagnostic script" });
  assert.equal(download.download, "check-storage-access.sh");
  assert.equal(decodeURIComponent(download.href.split(",")[1] ?? ""), script);

  fireEvent.click(panel.getByRole("button", { name: "I already ran it" }));
  const pasteResult = (value: string) => {
    fireEvent.change(panel.getByRole("textbox", { name: /^Paste the diagnostic result/ }), { target: { value } });
    fireEvent.click(panel.getByRole("button", { name: "Use check result" }));
  };
  const report = { version: 2, path: "/tv", mode: "ro", hostMode: "rw", bindMode: "ro", reason: "docker-read-only" };
  pasteResult(`Guide report: ${JSON.stringify(report)}`);
  assert.match(panel.getByRole("alert").textContent ?? "", /different folder/);
  assert.equal(panel.queryByRole("radio"), null);
  pasteResult("permission denied while trying to connect at unix:///var/run/docker.sock");
  assert.match(panel.getByRole("alert").textContent ?? "", /could not reach Docker/);
  pasteResult(JSON.stringify({ ...report, path: "/movies", version: 1 }));
  assert.match(panel.getByRole("alert").textContent ?? "", /older report did not verify/);
  assert.equal(panel.queryByRole("radio"), null);
  pasteResult(`Storage check: /movies\r\n  Guide report: ${JSON.stringify({ ...report, path: "/movies", hostMode: "ro", reason: "host-read-only" })}`);
  assert.ok(panel.getByText("Fix the host mount first."));
  assert.equal(panel.queryByRole("radio"), null);
  fireEvent.click(panel.getByRole("button", { name: "Use another result" }));
  pasteResult(JSON.stringify({ ...report, path: "/movies", hostMode: "unknown", reason: "unresolved" }));
  assert.equal(panel.getByText("Host check").closest("li")?.getAttribute("aria-current"), "step");
  assert.equal(panel.queryByRole("radio"), null);
  fireEvent.click(panel.getByRole("button", { name: "Use another result" }));
  pasteResult(JSON.stringify({ ...report, path: "/movies", mode: "rw" }));
  assert.match(panel.getByRole("alert").textContent ?? "", /does not match the current mount mode/);
  assert.equal(panel.queryByRole("radio"), null);
  pasteResult(JSON.stringify({ ...report, path: "/movies" }));
  assert.ok(panel.getByText("Docker is blocking writes."));
  assert.equal(panel.getByText("Fix and verify").closest("li")?.getAttribute("aria-current"), "step");
  assert.ok(panel.getByText("Write: Read-only filesystem"));
  assert.equal(panel.queryByRole("textbox"), null);
  fireEvent.click(panel.getByRole("radio", { name: "Dockhand / Git auto-deploy" }));
  assert.equal(panel.queryByRole("button", { name: "Copy environment settings" }), null);
  fireEvent.click(panel.getByRole("radio", { name: /Freebootarr deploy file/ }));
  assert.ok(panel.getByText(/in Dockhand or your deploy tool/));
  fireEvent.click(panel.getByRole("button", { name: "Copy environment settings" }));
  await waitFor(() => assert.equal(copied.at(-1), "FREEBOOTARR_MOVIES_MODE=rw\n"));
  fireEvent.click(panel.getByRole("radio", { name: "Manual Compose" }));
  const env = panel.getByRole<HTMLAnchorElement>("link", { name: "Download storage.env" });
  assert.equal(decodeURIComponent(env.href.split(",")[1] ?? ""), "FREEBOOTARR_MOVIES_MODE=rw\n");

  mode = "rw";
  fireEvent.click(panel.getByRole("button", { name: "Check again" }));
  assert.ok(await panel.findByText(/No files were written/));
  assert.equal(panel.queryByText("Docker is blocking writes."), null);
  assert.equal(panel.queryByRole("radio"), null);
  fireEvent.keyDown(dialog, { key: "Escape" });
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(document.activeElement, trigger);
  const mounts = within(screen.getByRole("region", { name: "Mounts visible to Freebootarr" }));
  const writable = await mounts.findByText("Read/write");
  assert.ok(writable.classList.contains("ready"), "read/write uses the success tone");
  assert.equal(writable.querySelector("[aria-hidden='true']")?.textContent?.trim(), "✓");
  const checks = stub.calls.filter((call) => call.url === path);
  assert.equal(checks.length, 2);
  assert.ok(checks.every((call) => call.method === "GET"));
});

test("Browse opens the app path without offering to save it, and Recheck mounts rereads it", async () => {
  let visible = true;
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/storage/mounts/visible") return json({ mounts: visible ? [{
      path: "/downloads",
      source: "//nas-lab/Dump/downloading",
      share: { protocol: "smb", host: "nas-lab", name: "Dump" },
      mode: "rw",
      usedBy: ["download"],
      matches: [],
    }] : [] });
    if (call.url === "/api/setup/folders?path=%2Fdownloads") return json({ listing: {
      path: "/downloads", parent: "/", origins: false, total: 1, truncated: false, unreadable: null,
      entries: [{ path: "/downloads/complete", name: "complete", mount: false, ephemeral: false, writable: true }],
    } });
    return null;
  }));
  render(<StoragePage />);

  fireEvent.click(await screen.findByRole("button", { name: "Browse /downloads" }));
  const browser = screen.getByRole("region", { name: "Browse /downloads" });
  assert.ok(await within(browser).findByRole("button", { name: "complete" }));
  assert.equal(within(browser).queryByRole("button", { name: "Use this folder" }), null);

  visible = false;
  fireEvent.click(screen.getByRole("button", { name: "Recheck mounts" }));
  assert.ok(await screen.findByText("No network mounts visible"));
  assert.ok(stub.calls.every((call) => call.method === "GET"));
});

test("a missing mount says the planned path is not visible and can be generated again", async () => {
  const listed = device({
    mountState: "missing",
    mount: {
      environment: "linux",
      style: "host-mount",
      hostPath: "/mnt/nas/Filmer",
      containerPath: "/media/filmer",
      auth: "guest",
      plannedAt: "2026-12-07T10:30:00.000Z",
    },
  });
  stub = installFetch(handlerFor(() => null, [listed]));
  render(<StoragePage />);

  const region = await savedRegion();
  const text = region.textContent ?? "";
  assert.match(text, /\/media\/filmer/);
  assert.match(text, /not visible/);
  assert.ok(within(region).getByRole("button", { name: "Mount guide" }));
});

test("Refresh re-probes the device and reports the counts", async () => {
  const listed = device({ mountState: "mounted" });
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage/dev-1/refresh" && call.method === "POST") {
        return json({
          device: listed,
          found: { candidates: [{ host: "192.168.77.71" }], answers: [{}, {}], probes: 9 },
        });
      }
      return null;
    }, [listed]),
  );
  render(<StoragePage />);

  await savedRegion();
  fireEvent.click(screen.getByRole("button", { name: "Refresh share list" }));

  const status = await screen.findByText(/Refreshed truenas/);
  const text = status.textContent ?? "";
  assert.match(text, /9 probes/);
  assert.match(text, /2 answers/);
  assert.match(text, /1 device/);

  const refresh = stub.calls.find(
    (call) => call.url === "/api/storage/dev-1/refresh" && call.method === "POST",
  );
  assert.ok(refresh, "the refresh was not posted");
  const reads = stub.calls.filter(
    (call) => call.url === "/api/storage" && call.method === "GET",
  );
  assert.ok(reads.length >= 2, "the list was not reloaded after the refresh");
});

test("Forget asks in the row, then deletes and says a scan will list it again", async () => {
  let archived = false;
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage/dev-1" && call.method === "DELETE") {
        archived = true;
        return json({ device: device({ archivedAt: "2026-12-07T12:00:00.000Z" }) });
      }
      if (call.url === "/api/storage" && call.method === "GET") {
        return json({ devices: archived ? [] : [device({ mountState: "mounted" })] });
      }
      return null;
    }),
  );
  render(<StoragePage />);

  await savedRegion();
  fireEvent.click(screen.getByRole("button", { name: "Forget" }));

  assert.equal(
    stub.calls.some((call) => call.method === "DELETE"),
    false,
    "the first click only asks",
  );

  const confirm = await screen.findByRole("group", { name: "Confirm forgetting truenas" });
  assert.match(confirm.textContent ?? "", /next scan that finds it records it again/);

  fireEvent.click(within(confirm).getByRole("button", { name: "Forget it" }));

  const deleted = stub.calls.find((call) => call.method === "DELETE");
  assert.ok(deleted, "the confirmation did not send the delete");
  assert.equal(deleted.url, "/api/storage/dev-1");

  const status = await screen.findByText("Forgot truenas. A new scan will list it again.");
  assert.match(status.textContent ?? "", /^Forgot truenas\./);
  assert.ok(await screen.findByText("No saved devices"));
  assert.equal(screen.queryByRole("button", { name: "Forget" }), null);
});

test("a second click cannot fire while the delete is in flight", async () => {
  const held = deferred<Response>();
  let archived = false;
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage/dev-1" && call.method === "DELETE") {
        return held.promise;
      }
      if (call.url === "/api/storage" && call.method === "GET") {
        return json({ devices: archived ? [] : [device({ mountState: "mounted" })] });
      }
      return null;
    }),
  );
  render(<StoragePage />);

  await savedRegion();
  fireEvent.click(screen.getByRole("button", { name: "Forget" }));
  const confirm = await screen.findByRole("group", { name: "Confirm forgetting truenas" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Forget it" }));

  const inFlight = await within(confirm).findByRole("button", { name: "Forgetting…" });
  assert.equal((inFlight as HTMLButtonElement).disabled, true);
  fireEvent.click(inFlight);
  assert.equal(
    stub.calls.filter((call) => call.method === "DELETE").length,
    1,
    "the in-flight delete was sent twice",
  );

  archived = true;
  held.resolve(json({ device: device({ archivedAt: "2026-12-07T12:00:00.000Z" }) }));
  assert.ok(await screen.findByText("Forgot truenas. A new scan will list it again."));
  assert.ok(await screen.findByText("No saved devices"));
});

test("a failed forget stays an error and keeps the question open", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage/dev-1" && call.method === "DELETE") {
        return json({ error: { message: "storage device dev-1 is archived" } }, 409);
      }
      return null;
    }, [device()]),
  );
  render(<StoragePage />);

  await savedRegion();
  fireEvent.click(screen.getByRole("button", { name: "Forget" }));
  const confirm = await screen.findByRole("group", { name: "Confirm forgetting truenas" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Forget it" }));

  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /is archived/);
  assert.ok(screen.getAllByText("truenas").length >= 1, "the row is still there");
  assert.ok(
    screen.getByRole("group", { name: "Confirm forgetting truenas" }),
    "the question stays open so the click can be retried",
  );

  fireEvent.click(within(confirm).getByRole("button", { name: "Keep" }));
  assert.equal(screen.queryByRole("group", { name: "Confirm forgetting truenas" }), null);
  assert.ok(screen.getByRole("button", { name: "Forget" }));
});

test("Storage offers an SMB account mount for a share the NAS did not list", async () => {
  let plan: URLSearchParams | undefined;
  stub = installFetch(handlerFor((call) => {
    if (!call.url.startsWith("/api/storage/dev-1/mount-plan?")) return null;
    plan = new URL(call.url, "http://localhost").searchParams;
    return json({ plan: { steps: ["Place the password in the credentials file on the host."], warnings: [], files: [] } });
  }, [device({ shares: [], mountState: "unknown" })]));
  render(<StoragePage />);

  const region = await savedRegion();
  assert.ok(within(region).getByText("No shares listed"));
  fireEvent.click(within(region).getByRole("button", { name: "Mount guide" }));
  fireEvent.change(screen.getByLabelText(/^SMB share name/), { target: { value: "private" } });
  fireEvent.change(screen.getByLabelText("NAS username"), { target: { value: "media" } });
  fireEvent.change(screen.getByLabelText(/^Access in Freebootarr/), { target: { value: "rw" } });
  assert.equal(document.querySelector('input[type="password"]'), null);
  fireEvent.click(screen.getByRole("button", { name: "Generate instructions" }));
  assert.ok(await screen.findByText("Place the password in the credentials file on the host."));
  assert.equal(plan?.get("manual"), "1");
  assert.equal(plan?.get("share"), "private");
  assert.equal(plan?.get("username"), "media");
  assert.equal(plan?.get("mode"), "rw");
  assert.equal(plan?.get("style"), "host-mount");
  assert.equal(plan?.has("password"), false);
  assert.ok(stub.calls.every((call) => call.method === "GET"));
});

test("a missing mount and an unplanned device say different things", async () => {
  stub = installFetch(
    handlerFor(() => null, [
      device({
        id: "dev-planned",
        name: "truenas",
        mountState: "missing",
        mount: {
          environment: "linux",
          style: "host-mount",
          hostPath: "/mnt/nas/Filmer",
          containerPath: "/media/filmer",
          auth: "guest",
          plannedAt: "2026-12-07T10:30:00.000Z",
        },
      }),
      device({
        id: "dev-unplanned",
        name: "synology",
        vendor: "synology",
        host: "192.168.77.126",
        mountState: "unknown",
      }),
    ]),
  );
  render(<StoragePage />);

  const region = await savedRegion();
  const planned = within(region).getByRole("group", { name: "Actions for truenas" }).closest("tr");
  const unplanned = within(region).getByRole("group", { name: "Actions for synology" }).closest("tr");
  assert.ok(planned, "the missing-mount row was not rendered");
  assert.ok(unplanned, "the unplanned row was not rendered");

  assert.match(planned.textContent ?? "", /Expected path \/media\/filmer is not visible/);
  assert.doesNotMatch(unplanned.textContent ?? "", /Expected path|no mount yet/);
});

test("a product that repeats the brand is written once", async () => {
  stub = installFetch(
    handlerFor(() => null, [
      device({
        id: "dev-syno",
        name: "DISKSTATION",
        vendor: "synology",
        product: "Synology DSM",
        host: "192.168.77.126",
      }),
    ]),
  );
  render(<StoragePage />);

  const router = await savedRegion();
  const text = router.textContent ?? "";
  assert.match(text, /Synology DSM/, "the product line survives");
  assert.doesNotMatch(text, /Synology · Synology DSM/, "the brand is not said twice");
});

test("last seen reads as a relative age with the exact time in the title", async () => {
  const restore = freezeNow();
  try {
    stub = installFetch(
      handlerFor(() => null, [
        device({
          id: "dev-minutes",
          name: "truenas",
          lastSeenAt: new Date(FIXED_NOW - 5 * 60_000).toISOString(),
        }),
        device({
          id: "dev-days",
          name: "synology",
          vendor: "synology",
          host: "192.168.77.126",
          lastSeenAt: new Date(FIXED_NOW - 3 * 24 * 60 * 60_000).toISOString(),
        }),
      ]),
    );
    render(<StoragePage />);

    const region = await savedRegion();
    const minutes = within(region).getByText("5 min ago");
    const days = within(region).getByText("3 days ago");
    assert.match(minutes.title, /202[0-9]/);
    assert.match(days.title, /202[0-9]/);
    assert.notEqual(minutes.title, days.title);
  } finally {
    restore();
  }
});

test("the Storage page scans for NAS devices and records what it confirms", async () => {
  const found: StorageCandidate = {
    host: "192.168.77.71",
    name: "truenas",
    vendor: "truenas",
    label: "TrueNAS",
    product: "SCALE",
    confidence: "confirmed",
    protocols: ["smb"],
    shares: [
      { protocol: "smb", name: "Filmer", access: "anonymous" },
      { protocol: "smb", name: "Serier", access: "anonymous" },
    ],
    evidence: [{ seen: "TLS certificate O=iXsystems", strength: "confirm" }],
  };
  let scanned = false;
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup/scan" && call.method === "POST") {
        scanned = true;
        return json({
          hosts: ["192.168.77.71"],
          ports: [8096],
          candidates: [
            {
              host: "192.168.77.71",
              port: 8096,
              app: "jellyfin",
              label: "Jellyfin",
              kind: "media-server",
              evidence: [{ app: "jellyfin", seen: "/System/Info/Public named Jellyfin" }],
              confidence: "confirmed",
            },
          ],
          answers: [],
          storage: [found],
          storageProbes: 6,
          probes: 16,
          durationMs: 1200,
          hint: null,
        });
      }
      if (call.url === "/api/storage" && call.method === "GET" && scanned) {
        return json({ devices: [device({ mountState: "unknown" })] });
      }
      return null;
    }),
  );
  const client = stub;
  assert.ok(client !== null);
  render(<StoragePage />);

  const address = screen.getByLabelText<HTMLInputElement>("Address");
  await waitFor(() => assert.equal(address.value, "192.168.77.0"));
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  const foundRegion = await screen.findByRole("region", {
    name: "File servers found by this scan",
  });
  const text = foundRegion.textContent ?? "";
  assert.match(text, /truenas/);
  assert.match(text, /TrueNAS · SCALE/);
  assert.match(text, /Confirmed/);
  assert.match(text, /2 SMB/);
  assert.doesNotMatch(
    document.body.textContent ?? "",
    /Jellyfin/,
    "the Storage page hides the service half of the same sweep",
  );

  const scanCall = client.calls.find((call) => call.url === "/api/setup/scan");
  assert.deepEqual(scanCall?.body, {
    target: "192.168.77.0/24",
    consent: true,
    includeStorage: true,
    persist: true,
  });
  await waitFor(() => {
    assert.ok(
      client.calls.filter((call) => call.url === "/api/storage" && call.method === "GET").length >=
        2,
      "the saved list reloads after the scan records a device",
    );
  });
  const saved = await savedRegion();
  assert.match(saved.textContent ?? "", /truenas/);
  assert.match(document.body.textContent ?? "", /recorded below/);
  assertNoForbiddenText();
});

test("an empty list names the scan and the command line as the two ways in", async () => {
  stub = installFetch(handlerFor(() => null, []));
  render(<StoragePage />);

  assert.ok(await screen.findByText("No saved devices"));
  const text = document.body.textContent ?? "";
  assert.match(text, /network scan/);
  assert.match(text, /Use the scan below/);
  assert.match(text, /storage add/);
});

test("a failed list is an error note, not an empty list", async () => {
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/storage") {
      return json({ error: { message: "database is locked" } }, 500);
    }
    return null;
  }));
  render(<StoragePage />);

  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /database is locked/);
  assert.equal(screen.queryByText("No saved devices"), null);
});
