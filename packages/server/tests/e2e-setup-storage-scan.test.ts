/**
 * The storage half of the scan, through the real app.
 *
 * One switch on the same consented sweep: `POST /api/setup/scan` gains
 * `includeStorage` and, with it, `persist` — the pass names devices, and the
 * route records the ones it confirmed. The sweep itself is injected, so this file
 * proves the wire contract — the flags reach the sweep, the report keeps the
 * devices it named, the recording is read back from `GET /api/storage`, and the
 * app-only `probes` count is not quietly rewritten — without a network.
 *
 * The default stays a read: `persist` omitted writes nothing, which one case
 * here pins so a future change cannot make the scan a writer by accident.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import type { StorageCandidate } from "@freebootarr/core";

import type { StorageBackend } from "../src/storage.js";
import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

const TRUENAS: StorageCandidate = {
  host: "192.168.77.71",
  name: "truenas.local",
  vendor: "truenas",
  label: "TrueNAS",
  product: "TrueNAS",
  confidence: "confirmed",
  protocols: ["nfs"],
  shares: [
    {
      protocol: "nfs",
      name: "/mnt/storage/Filmer",
      path: "/mnt/storage/Filmer",
      access: "anonymous",
    },
  ],
  evidence: [
    { seen: 'TLS certificate subject "CN=*, O=iXsystems, C=US"', strength: "confirm" },
    { seen: "NFS exports /mnt/storage/Filmer", strength: "confirm" },
  ],
};

/** A second, SMB-only device: the one whose GUID proves identity survives the save. */
const SMB_NAS: StorageCandidate = {
  host: "192.168.77.80",
  name: "nas.local",
  vendor: "generic",
  label: "File server",
  serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
  confidence: "confirmed",
  protocols: ["smb"],
  shares: [{ protocol: "smb", name: "Media", access: "anonymous" }],
  evidence: [{ seen: "SMB shares listed 1: Media", strength: "confirm" }],
};

/** A host no other case records, so "already a row" cannot be another test's row. */
const MID_SWEEP: StorageCandidate = {
  ...TRUENAS,
  host: "192.168.77.99",
  name: "mid-sweep.local",
};

/** One hint and no data: a guess the recording pass must not turn into a row. */
const POSSIBLE: StorageCandidate = {
  host: "192.168.77.90",
  vendor: "generic",
  label: "File server",
  confidence: "possible",
  protocols: ["smb"],
  shares: [],
  evidence: [{ seen: "SMB negotiate answered (dialect 3.1.1)", strength: "hint" }],
};

interface ScanCall {
  readonly target: string | readonly string[];
  readonly options: Record<string, unknown>;
}

const calls: ScanCall[] = [];

/** What the injected sweep names on this call; a case sets it before scanning. */
let storageCandidates: readonly StorageCandidate[] = [TRUENAS];

/** The store the route records into, so a case can look while the sweep runs. */
let recordingStore: StorageBackend | null = null;
/** Whether every confirmed candidate was a row at the moment its tick was emitted. */
let storedBeforeReport = false;

let app: E2eApp;

/**
 * The process store, with one host refused on demand. A real refusal the scan
 * could meet is the store's validation, which a well-shaped candidate never
 * trips — so the refusal is injected, and everything else is the real store.
 */
let refusedHost: string | null = null;

function storeWithRefusal(core: typeof import("@freebootarr/core")): StorageBackend {
  const store = core.storageStore();
  return {
    list: (options) => store.list(options),
    get: (id) => store.get(id),
    save: (input) => {
      if (refusedHost !== null && input.host === refusedHost) {
        throw new Error(`storage device ${input.host} is archived`);
      }
      return store.save(input);
    },
    record: (input) => {
      if (refusedHost !== null && input.host === refusedHost) {
        throw new Error(`storage device ${input.host} is archived`);
      }
      return store.record(input);
    },
    touch: (id, patch) => store.touch(id, patch),
    archive: (id) => store.archive(id),
  };
}

before(async () => {
  app = await startE2eApp({
    setup: (core) => {
      const storageStore = storeWithRefusal(core);
      recordingStore = storageStore;
      return {
      setup: {
        storageStore,
        // The stub mirrors the real sweep's contract: the storage fields exist
        // only when the caller asked for the pass.
        scan: async (target, options = {}) => {
          calls.push({ target, options: options });
          const includesStorage = options.includeStorage === true;
          if (includesStorage) {
            options.onProgress?.({
              phase: "identify",
              hostsDone: 1,
              hostsTotal: 1,
              host: storageCandidates[0]?.host ?? "192.168.77.71",
              found: [],
              answers: [],
              storage: [...storageCandidates],
            });
            // After the tick, not after the report: this is what the Folders
            // step reads while the rest of the range is still being probed.
            const rows = recordingStore?.list() ?? [];
            storedBeforeReport = storageCandidates.every(
              (candidate) =>
                candidate.confidence !== "confirmed" ||
                rows.some((row) => row.host === candidate.host),
            );
          }
          return {
            targets: typeof target === "string" ? [target] : [...target],
            hosts: options.hosts ?? [],
            ports: [],
            candidates: [],
            answers: [],
            probes: 1,
            durationMs: 1,
            backend: "connect",
            liveHosts: ["192.168.77.71"],
            silentHosts: [],
            requested: 1,
            reported: 1,
            unknownPorts: 0,
            attempted: 1,
            notReported: 0,
            thorough: options.thorough === true,
            phases: { portsMs: 1, identifyMs: 1 },
            ...(includesStorage
              ? { storage: [...storageCandidates], storageProbes: 4 }
              : {}),
          };
        },
      },
      };
    },
  });
});

after(async () => {
  await app.close();
});

interface ScanBody {
  readonly hosts?: string[];
  readonly probes?: number;
  readonly storage?: StorageCandidate[];
  readonly storageProbes?: number;
  readonly recorded?: { saved: number; names: string[]; refusals?: string[] };
  readonly hint?: string | null;
  readonly error?: { message?: string };
}

interface StoredDevice {
  readonly id: string;
  readonly host: string;
  readonly name?: string;
  readonly serverGuid?: string;
  readonly confidence: string;
  readonly archivedAt?: string;
}

test("a scan that does not ask for storage passes the flag as false", async () => {
  calls.length = 0;
  const response = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options.includeStorage, false);
  // The pass did not run, so the report does not claim a result for it.
  const body = response.body as ScanBody;
  assert.equal("storage" in body, false);
  assert.equal("storageProbes" in body, false);
  assert.equal("recorded" in body, false);
  // The app-only probe count is unchanged by the new switch.
  assert.equal(body.probes, 1);
});

test("includeStorage: true carries the devices and their probe count in the report", async () => {
  calls.length = 0;
  const response = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options.includeStorage, true);

  const body = response.body as ScanBody;
  assert.deepEqual(body.storage, [TRUENAS]);
  assert.equal(body.storageProbes, 4);
  // No persist, no recording: the default scan is still a read.
  assert.equal("recorded" in body, false);
  // `probes` is app-only and passes through exactly as the sweep reported it.
  assert.equal(body.probes, 1);
  // A named device is an answer. The card renders it, so the app-only advice
  // ("nothing answered") would contradict the row right above it.
  assert.equal(body.hint, null);
});

test("a streamed scan puts storage on the progress line and in the report", async () => {
  calls.length = 0;
  const response = await fetch(`${app.base}/api/setup/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ consent: true, target: "192.168.77.0/24", includeStorage: true }),
  });
  assert.equal(response.status, 200);
  const lines = (await response.text())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; storage?: unknown; report?: ScanBody });

  const progress = lines.find((line) => line.type === "progress");
  assert.ok(progress, "the tick reached the stream");
  assert.deepEqual(progress.storage, [TRUENAS]);

  const report = lines.find((line) => line.type === "report")?.report;
  assert.deepEqual(report?.storage, [TRUENAS]);
  assert.equal(report?.storageProbes, 4);
  assert.equal(report?.probes, 1);
});

test("a streamed scan records a device before the report line", async () => {
  // The Folders step is a different screen and is reachable while the sweep
  // runs. A row written only at the end leaves that screen empty for a minute,
  // so the route writes each device as its tick goes out.
  storageCandidates = [MID_SWEEP];
  storedBeforeReport = false;
  calls.length = 0;

  const response = await fetch(`${app.base}/api/setup/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({
      consent: true,
      target: "192.168.77.0/24",
      includeStorage: true,
      persist: true,
    }),
  });
  assert.equal(response.status, 200);
  const lines = (await response.text())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; report?: ScanBody });

  const report = lines.find((line) => line.type === "report")?.report;
  assert.deepEqual(report?.recorded, { saved: 1, names: ["mid-sweep.local"] });
  assert.equal(
    storedBeforeReport,
    true,
    "the row existed when the tick went out, not only when the report did",
  );

  const stored = (await storedDevices()).find((device) => device.host === MID_SWEEP.host);
  assert.ok(stored, "and the Folders step's route reads it");
});

test("the storage flag does not unlock a public target or waive consent", async () => {
  calls.length = 0;
  const noConsent = await postJson(app, "/api/setup/scan", {
    target: "192.168.77.71",
    includeStorage: true,
  });
  assert.equal(noConsent.status, 400);
  assert.match(String((noConsent.body as ScanBody).error?.message), /explicit consent/);

  const publicTarget = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "8.8.8.0/24",
    includeStorage: true,
  });
  assert.equal(publicTarget.status, 400);
  assert.match(String((publicTarget.body as ScanBody).error?.message), /not a private address/);

  assert.equal(calls.length, 0, "a refused scan never reaches the sweep");
});

async function storedDevices(): Promise<readonly StoredDevice[]> {
  const listed = await callJson(app, "/api/storage");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  return (listed.body as { devices: StoredDevice[] }).devices;
}

test("persist records the confirmed file server, and the default scan stays read-only", async () => {
  storageCandidates = [SMB_NAS];
  calls.length = 0;

  assert.equal(
    (await storedDevices()).some((device) => device.host === SMB_NAS.host),
    false,
    "the device is unknown before the scan that records it",
  );

  // A scan that only asks for the pass writes nothing, so its report does not
  // claim a recording either.
  const readOnly = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
  });
  assert.equal(readOnly.status, 200, JSON.stringify(readOnly.body));
  assert.equal("recorded" in (readOnly.body as ScanBody), false);
  assert.equal(
    (await storedDevices()).some((device) => device.host === SMB_NAS.host),
    false,
    "includeStorage without persist is still a read",
  );

  const recorded = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
    persist: true,
  });
  assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
  assert.deepEqual((recorded.body as ScanBody).recorded, {
    saved: 1,
    names: ["nas.local"],
  });

  // Read back from a second route: the scan's own answer is not the proof.
  const stored = (await storedDevices()).find((device) => device.host === SMB_NAS.host);
  assert.ok(stored, "the confirmed device became a row");
  assert.equal(stored.name, "nas.local");
  assert.equal(stored.serverGuid, "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0");
  assert.equal(stored.confidence, "confirmed");
});

test("a forgotten device comes back in place when a later scan records it again", async () => {
  storageCandidates = [SMB_NAS];
  calls.length = 0;

  const first = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
    persist: true,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const saved = (await storedDevices()).find((device) => device.host === SMB_NAS.host);
  assert.ok(saved);

  // Forget, the way the page does it.
  const forgotten = await fetch(`${app.base}/api/storage/${encodeURIComponent(saved.id)}`, {
    method: "DELETE",
  });
  assert.equal(forgotten.status, 200);
  assert.equal(
    (await storedDevices()).some((device) => device.id === saved.id),
    false,
    "an archived row leaves the list",
  );

  // The promise the page makes: the next scan lists it again — as itself.
  const again = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
    persist: true,
  });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  const revived = (await storedDevices()).find((device) => device.host === SMB_NAS.host);
  assert.equal(revived?.id, saved.id, "one device keeps one row");
  assert.equal(revived?.archivedAt, undefined);
});

test("persist skips a possible candidate: a guess is not an inventory fact", async () => {
  storageCandidates = [POSSIBLE];
  calls.length = 0;

  const response = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
    persist: true,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual((response.body as ScanBody).recorded, { saved: 0, names: [] });
  assert.equal(
    (await storedDevices()).some((device) => device.host === POSSIBLE.host),
    false,
    "one hint never becomes a device row",
  );
});

test("a streamed scan reports the recording, and a known GUID updates its row", async () => {
  storageCandidates = [SMB_NAS];
  calls.length = 0;

  const response = await fetch(`${app.base}/api/setup/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({
      consent: true,
      target: "192.168.77.0/24",
      includeStorage: true,
      persist: true,
    }),
  });
  assert.equal(response.status, 200);
  const lines = (await response.text())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; report?: ScanBody });

  const report = lines.find((line) => line.type === "report")?.report;
  assert.deepEqual(report?.recorded, { saved: 1, names: ["nas.local"] });

  // The GUID names the row the first persist wrote: one device, one row.
  const matches = (await storedDevices()).filter(
    (device) => device.serverGuid === SMB_NAS.serverGuid,
  );
  assert.equal(matches.length, 1, "the second pass updated the row instead of adding one");
});

test("a store refusal is reported, never thrown, and the rest are still recorded", async () => {
  const refused: StorageCandidate = {
    ...SMB_NAS,
    host: "192.168.77.82",
    name: "refused.local",
    serverGuid: "99999999-3333-4444-5555-666677778888",
  };
  const healthy: StorageCandidate = {
    ...SMB_NAS,
    host: "192.168.77.83",
    name: "healthy.local",
    serverGuid: "aaaaaaaa-3333-4444-5555-666677778888",
  };
  storageCandidates = [refused, healthy];
  refusedHost = refused.host;
  calls.length = 0;

  try {
    const response = await postJson(app, "/api/setup/scan", {
      consent: true,
      target: "192.168.77.0/24",
      includeStorage: true,
      persist: true,
    });
    // One refused row must not turn the scan into a failure.
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const recorded = (response.body as ScanBody).recorded;
    assert.equal(recorded?.saved, 1, "the healthy device was still written");
    assert.deepEqual(recorded?.names, ["healthy.local"]);
    assert.equal(recorded?.refusals?.length, 1);
    assert.match(String(recorded?.refusals?.[0]), /archived/);

    const devices = await storedDevices();
    assert.equal(
      devices.some((device) => device.host === refused.host),
      false,
      "the refused device has no row",
    );
    assert.equal(
      devices.some((device) => device.host === healthy.host),
      true,
      "the device after the refusal was not skipped",
    );
  } finally {
    refusedHost = null;
  }
});

test("persist without includeStorage is a 400, and a non-boolean is too", async () => {
  calls.length = 0;

  const missingPass = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    persist: true,
  });
  assert.equal(missingPass.status, 400);
  assert.match(
    String((missingPass.body as ScanBody).error?.message),
    /persist needs includeStorage/,
  );

  const badType = await postJson(app, "/api/setup/scan", {
    consent: true,
    target: "192.168.77.0/24",
    includeStorage: true,
    persist: "yes",
  });
  assert.equal(badType.status, 400);
  assert.match(String((badType.body as ScanBody).error?.message), /persist must be a boolean/);

  assert.equal(calls.length, 0, "a refused scan never reaches the sweep");
});
