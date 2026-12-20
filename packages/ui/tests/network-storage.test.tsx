import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DiscoveryCard } from "../components/setup/DiscoveryCard";
import { NetworkStoragePane } from "../components/setup/NetworkStoragePane";
import { useStorageInventory } from "../components/storage/StorageInventory";
import { StorageFindings } from "../components/setup/StorageFindings";
import type { ScanReport } from "../components/scan";
import type {
  StorageCandidate,
  StorageDeviceView,
  StorageListResponse,
  StorageMountView,
  VisibleStorageMount,
} from "../lib/types";
import { useApi } from "../lib/useApi";
import { freezeNow, installFetch, json, type FetchCall, type FetchStub } from "./support";

let stub: FetchStub | null = null;
let unfreeze: (() => void) | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  unfreeze?.();
  unfreeze = null;
});

function candidate(overrides: Partial<StorageCandidate> = {}): StorageCandidate {
  return {
    host: "192.168.1.20",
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
    evidence: [
      { seen: "port 445 answered an SMB negotiate", strength: "confirm" },
      { seen: "the mDNS record named truenas", strength: "hint" },
    ],
    ...overrides,
  };
}

const MOUNT: StorageMountView = {
  environment: "linux",
  style: "host-mount",
  hostPath: "/mnt/nas/Filmer",
  containerPath: "/media/filmer",
  auth: "guest",
  plannedAt: "2026-12-04T10:00:00.000Z",
};

function deviceView(overrides: Partial<StorageDeviceView> = {}): StorageDeviceView {
  return {
    id: "dev-1",
    name: "TrueNAS",
    vendor: "truenas",
    product: "SCALE",
    host: "192.168.1.20",
    addresses: ["192.168.1.20"],
    protocols: ["smb"],
    shares: [
      { protocol: "smb", name: "Filmer", access: "anonymous" },
      { protocol: "smb", name: "Serier", access: "anonymous" },
    ],
    evidence: [{ seen: "port 445 answered an SMB negotiate", strength: "confirm" }],
    confidence: "confirmed",
    discoveredAt: "2026-12-04T09:00:00.000Z",
    lastSeenAt: "2026-12-04T11:55:00.000Z",
    ...overrides,
  };
}

function visibleMount(overrides: Partial<VisibleStorageMount> = {}): VisibleStorageMount {
  return {
    path: "/mnt/nas/Musik",
    source: "//192.168.77.71/Musik",
    share: { protocol: "smb", host: "192.168.77.71", name: "Musik" },
    mode: "ro",
    usedBy: ["music"],
    matches: [],
    ...overrides,
  };
}

/** The pane reads exactly two routes; anything else is a test bug, not a fixture. */
function paneHandler(
  devices: readonly StorageDeviceView[],
  mounts: readonly VisibleStorageMount[] = [],
): (call: FetchCall) => Response {
  return (call) => {
    if (call.url === "/api/storage" && call.method === "GET") return json({ devices });
    if (call.url === "/api/storage/mounts/visible" && call.method === "GET") {
      return json({ mounts });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

function Pane({ scanning = false }: { scanning?: boolean }) {
  const storage = useApi<StorageListResponse>("/api/storage");
  const inventory = useStorageInventory();
  return <NetworkStoragePane storage={storage} inventory={inventory} scanning={scanning} />;
}

const NO_NETWORK_ADVICE = {
  target: null,
  source: null,
  useful: false,
  detail: null,
  candidates: [],
  commonTargets: [],
};

/** A finished scan report; the storage pass is an extra field the UI reads. */
function report(storage: StorageCandidate[]): ScanReport {
  return {
    hosts: storage.map((entry) => entry.host),
    ports: [445],
    candidates: [],
    answers: [],
    probes: 4,
    durationMs: 1200,
    hint: null,
    storage,
  };
}

async function runScan(): Promise<void> {
  fireEvent.change(screen.getByLabelText("Address"), { target: { value: "192.168.1.20" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));
}

test("the pane shows the shared mount inventory independently of discovered devices", async () => {
  unfreeze = freezeNow();
  stub = installFetch(
    paneHandler(
      [
        deviceView(),
        deviceView({
          id: "dev-2",
          name: "Old NAS",
          host: "192.168.1.30",
          mount: MOUNT,
          mountState: "mounted",
        }),
      ],
      [visibleMount()],
    ),
  );
  render(<Pane />);

  assert.ok(await screen.findByRole("heading", { name: "Available to Freebootarr" }));
  assert.ok(await screen.findByText("//192.168.77.71/Musik"));
  assert.ok(screen.getByText("/mnt/nas/Musik"));
  assert.ok(screen.getByText("Music"));
  assert.ok(screen.getByText("Read-only"));
  assert.ok(await screen.findByRole("heading", { name: "Discovered file servers", level: 3 }));
  assert.ok(screen.getByRole("heading", { name: "TrueNAS" }));
  assert.ok(screen.getByText("192.168.1.20"));
  assert.ok(screen.getAllByText(/2 SMB/).length > 0);
  assert.ok(screen.getByRole("heading", { name: "Old NAS" }));
});

test("a pane opened mid-scan says a device is still coming, and does not claim the search is over", async () => {
  unfreeze = freezeNow();
  stub = installFetch(paneHandler([]));
  render(<Pane scanning />);

  // The Folders step keeps this tab open while the sweep runs, so the empty
  // screen has to say why it is empty and what will land there.
  assert.ok(await screen.findByText(/The scan is running. Confirmed file servers appear here/));
  assert.doesNotMatch(document.body.textContent ?? "", /wait for it to finish/);
});

test("Details opens why the device was named and what each share is", async () => {
  stub = installFetch(paneHandler([deviceView()], [visibleMount()]));
  render(<Pane />);

  const summary = await screen.findByText("Detection details");
  const details = summary.closest("details");
  assert.ok(details, "the details block is a disclosure");
  assert.equal(details.hasAttribute("open"), false, "closed until asked");

  fireEvent.click(summary);
  assert.ok(await screen.findByText(/port 445 answered an SMB negotiate/));
  assert.match(document.body.textContent ?? "", /Listed without sign-in/);
  assert.ok(screen.getAllByText("SMB").length >= 2, "each share carries its protocol");
});

test("a partially mounted NAS can still guide setup for another share", async () => {
  stub = installFetch(
    paneHandler(
      [deviceView()],
      [visibleMount({ matches: [{ deviceId: "dev-1", protocol: "smb", name: "Filmer" }] })],
    ),
  );
  render(<Pane />);
  fireEvent.click(await screen.findByText("Detection details"));
  fireEvent.click(screen.getByRole("button", { name: "Mount guide for Serier (SMB)" }));
  assert.equal(screen.getByLabelText<HTMLSelectElement>("Share").value, "smb:Serier");
});

test("Set up mounting opens the plan panel from the saved row without saving anything", async () => {
  stub = installFetch(paneHandler([deviceView()]));
  render(<Pane />);

  fireEvent.click(await screen.findByRole("button", { name: "Set up mounting…" }));

  assert.ok(await screen.findByLabelText("Share"));
  assert.ok(
    stub.calls.every((call) => call.method === "GET"),
    "every device in the list is already recorded, so the panel opens without a write",
  );
  assert.equal(
    stub.calls.some((call) => call.url === "/api/storage" && call.method !== "GET"),
    false,
  );
});

test("a device whose planned mount is gone is offered for mounting again", async () => {
  stub = installFetch(
    paneHandler([deviceView({ mount: MOUNT, mountState: "missing" })]),
  );
  render(<Pane />);

  assert.ok(await screen.findByRole("heading", { name: "Discovered file servers", level: 3 }));
  assert.ok(screen.getByRole("heading", { name: "TrueNAS" }));
  assert.match(screen.getByText(/Expected mount not visible at/).textContent ?? "", /\/media\/filmer/);
  assert.ok(screen.getByRole("button", { name: "Set up mounting…" }));
});

test("mount guide puts steps before optional files and hides stale output after options change", async () => {
  const contents = "# an fstab example\n";
  const pane = paneHandler([deviceView({
    shares: [
      { protocol: "smb", name: "Filmer", access: "anonymous" },
      { protocol: "smb", name: "Archive", access: "anonymous", readOnly: true },
    ],
  })]);
  let query = new URLSearchParams();
  stub = installFetch((call) => {
    if (call.url === "/api/storage/mounts/check?path=%2Fmedia%2Ffilmer") {
      return json({
        path: "/media/filmer", mode: null, identity: { uid: 1000, gid: 1000 }, access: null,
        command: "sh -s -- 'CONTAINER_NAME' <<'CHECK'\n# access diagnostic\nCHECK\n",
        script: { name: "check-storage-access.sh", content: "# access diagnostic\n" },
      });
    }
    if (!call.url.startsWith("/api/storage/dev-1/mount-plan?")) return pane(call);
    assert.equal(call.method, "GET");
    query = new URL(call.url, "http://localhost").searchParams;
    return json({ plan: {
      steps: ["On the host, review the fstab entry."],
      warnings: [],
      files: [{ name: "fstab.txt", content: contents }],
    } });
  });
  render(<Pane />);

  const trigger = await screen.findByRole("button", { name: "Set up mounting…" });
  fireEvent.click(trigger);
  const advanced = screen.getByText("Advanced paths and permissions").closest("details");
  assert.equal(advanced?.open, false);

  const mode = screen.getByLabelText<HTMLSelectElement>(/^Access in Freebootarr/);
  assert.equal(mode.value, "rw");
  fireEvent.change(screen.getByLabelText("Share"), { target: { value: "smb:Archive" } });
  assert.equal(mode.value, "ro");
  assert.equal(mode.disabled, true);
  fireEvent.change(screen.getByLabelText("Share"), { target: { value: "smb:Filmer" } });

  fireEvent.change(screen.getByLabelText("NAS username"), { target: { value: "media" } });
  fireEvent.click(screen.getByRole("button", { name: "Generate instructions" }));
  const step = await screen.findByText("On the host, review the fstab entry.");
  assert.equal(query.get("mode"), "rw");
  const file = screen.getByText("fstab.txt");
  assert.ok(step.compareDocumentPosition(file) & 4, "instructions come before files");
  assert.equal(file.closest("details")?.open, false);
  const download = screen.getByRole<HTMLAnchorElement>("link", { name: "Download" });
  assert.equal(download.download, "fstab.txt");
  assert.equal(decodeURIComponent(download.href.split(",")[1] ?? ""), contents);

  fireEvent.click(screen.getByRole("button", { name: "Check access after applying" }));
  const access = within(await screen.findByRole("dialog", { name: "Access check for /media/filmer" }));
  assert.ok(await access.findByText("No mount visible at this path"));
  assert.equal(stub.calls.find((call) => call.url.startsWith("/api/storage/mounts/check"))?.method, "GET");

  fireEvent.change(screen.getByLabelText("Where Docker runs"), { target: { value: "proxmox-lxc" } });
  assert.equal(screen.queryByRole("link", { name: "Download" }), null);
  assert.equal(screen.queryByRole("dialog", { name: "Access check for /media/filmer" }), null);
  fireEvent.change(screen.getByLabelText("Proxmox container ID"), { target: { value: "101" } });
  fireEvent.click(screen.getByLabelText("Unprivileged container"));
  fireEvent.change(mode, { target: { value: "ro" } });
  fireEvent.click(screen.getByRole("button", { name: "Regenerate instructions" }));
  await screen.findByRole("link", { name: "Download" });
  assert.equal(query.get("lxcId"), "101");
  assert.equal(query.get("lxcUnprivileged"), "0");
  assert.equal(query.get("mode"), "ro");

  fireEvent.click(within(screen.getByRole("region", { name: "Mount a share" })).getByRole("button", { name: "Close" }));
  assert.equal(document.activeElement, trigger);
});

test("the Discovery card counts confirmed file servers on their own tick and links to Folders", async () => {
  const found = [
    candidate(),
    candidate({ host: "192.168.1.21", name: "synology", vendor: "synology", label: "Synology" }),
  ];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // No report yet: the two device ticks are all the card has, and the
      // sentence must not wait for the sweep to finish.
      const lines = [
        { type: "progress", done: 1, total: 1, host: found[0]?.host, found: 0, candidates: [], answers: [] },
        { type: "progress", done: 1, total: 1, host: found[0]?.host, found: 0, candidates: [], answers: [], storage: found },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join("");
      controller.enqueue(encoder.encode(lines));
      void gate.then(() => controller.close());
    },
  });
  stub = installFetch((call) => {
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }
    if (call.url === "/api/setup/network" && call.method === "GET") {
      return json(NO_NETWORK_ADVICE);
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });
  let opened = 0;
  render(<DiscoveryCard onOpenFolders={() => { opened += 1; }} />);

  await runScan();

  const sentence = await screen.findByText(/2 file servers found/);
  assert.equal(
    sentence.textContent,
    "2 file servers found — they are in Folders → Network storage.",
  );
  assert.equal(screen.queryByRole("heading", { name: "File servers" }), null);
  assert.equal(screen.queryByRole("button", { name: "Save to Storage" }), null);
  assert.equal(
    screen.queryByText("port 445 answered an SMB negotiate"),
    null,
    "the evidence stays in the Folders tab, not here",
  );

  fireEvent.click(screen.getByRole("button", { name: "Folders → Network storage" }));
  assert.equal(opened, 1, "the sentence navigates to the step that holds the device");

  release();
});

test("a report that names one device says so and keeps the nothing-answered note away", async () => {
  const found = candidate();
  stub = installFetch((call) => {
    if (call.url === "/api/setup/network" && call.method === "GET") {
      return json(NO_NETWORK_ADVICE);
    }
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      return json(report([found]));
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });
  render(<DiscoveryCard onOpenFolders={() => {}} />);

  await runScan();

  assert.ok(await screen.findByText(/1 file server found/));
  assert.match(document.body.textContent ?? "", /1 file server found — it is in Folders → Network storage\./);
  assert.equal(screen.queryByText(/Nothing answered/), null);
});

test("a possible device is not counted, because the server records confirmed rows only", () => {
  render(
    <StorageFindings
      candidates={[
        candidate(),
        candidate({ host: "192.168.1.21", name: "maybe", confidence: "possible" }),
      ]}
      onOpenFolders={() => {}}
    />,
  );

  assert.match(
    document.body.textContent ?? "",
    /1 file server found — it is in Folders → Network storage\./,
  );
});

test("a scan that named no confirmed device renders nothing at all", () => {
  render(
    <StorageFindings
      candidates={[candidate({ confidence: "possible" })]}
      onOpenFolders={() => {}}
    />,
  );
  assert.equal(document.body.textContent, "");
});
