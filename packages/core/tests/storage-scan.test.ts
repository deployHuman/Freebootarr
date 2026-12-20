/**
 * The storage pass's ranker, over injected observations.
 *
 * Every probe is replaced, so the shapes are the measured devices and nothing
 * here touches a LAN: a TrueNAS that names itself in its certificate and lists
 * NFS exports, a Synology that names itself three ways, an SMB host that only
 * adds up to two hints, and the refusals that must never become rows.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  HttpObservation,
  MdnsObservation,
  NbstatObservation,
  NfsObservation,
  SmbNegotiateObservation,
  TlsObservation,
} from "../src/storage/observations.js";
import { scanStorageHost, type StorageCandidate, type StorageScanOperations } from "../src/storage/scan.js";
import { storageInputOfCandidate } from "../src/storage/device-input.js";
import type { SmbSharesObservation } from "../src/storage/smb.js";
import { PROBE_PORTS } from "../src/discovery/catalogue.js";
import { runScan } from "../src/discovery/scan.js";

const REFUSED = { open: false, failure: "ECONNREFUSED" } as const;
const SILENT = { open: false, failure: "timeout" } as const;

interface Fixtures {
  readonly tls?: Readonly<Record<number, TlsObservation>>;
  /** Keyed `${port}${path}`, the same pair the probe is called with. */
  readonly http?: Readonly<Record<string, HttpObservation>>;
  readonly nbstat?: NbstatObservation;
  readonly mdns?: MdnsObservation;
  readonly nfs?: NfsObservation;
  readonly smb?: SmbNegotiateObservation;
  readonly smbShares?: SmbSharesObservation;
}

interface Injected {
  readonly operations: StorageScanOperations;
  /** Every probe attempted, in order, so a count can be checked against it. */
  readonly attempted: string[];
}

function injected(fixtures: Fixtures): Injected {
  const attempted: string[] = [];
  const operations: StorageScanOperations = {
    probeTls: async (_host, port) => {
      attempted.push(`tls:${port}`);
      return fixtures.tls?.[port] ?? REFUSED;
    },
    probeHttp: async (_host, port, path) => {
      attempted.push(`http:${port}${path}`);
      return fixtures.http?.[`${port}${path}`] ?? REFUSED;
    },
    probeNbstat: async () => {
      attempted.push("nbstat");
      return fixtures.nbstat ?? { ...SILENT, names: [] };
    },
    probeMdns: async () => {
      attempted.push("mdns");
      return fixtures.mdns ?? { ...SILENT, services: [], addresses: [] };
    },
    probeNfs: async () => {
      attempted.push("nfs");
      return fixtures.nfs ?? { ...SILENT, exports: [] };
    },
    probeSmb: async () => {
      attempted.push("smb");
      return fixtures.smb ?? REFUSED;
    },
    listSmbShares: async () => {
      attempted.push("smb-shares");
      return fixtures.smbShares ?? { open: false, shares: [], failure: "ECONNREFUSED" };
    },
  };
  return { operations, attempted };
}

const SYNO_API = "/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=all";
const SYNO_ENTRY = "/webapi/entry.cgi?api=SYNO.API.Info&version=1&method=query&query=all";

/** The measured certificate organisations, flattened the way the decoder does. */
const TRUENAS_CERT: TlsObservation = {
  open: true,
  subject: "CN=*, O=iXsystems, C=US",
  issuer: "O=iXsystems, C=US",
};

const SYNOLOGY_CERT: TlsObservation = {
  open: true,
  subject: "CN=DiskStation, O=Synology Inc., C=TW",
  issuer: "O=Synology Inc., C=TW",
};

const SYNOLOGY_TITLE: HttpObservation = {
  open: true,
  status: 200,
  body: "<html><head><title>DiskStation -&nbsp;Synology&nbsp;DiskStation</title></head></html>",
  headers: { "content-type": "text/html" },
};

const SYNO_API_INFO: HttpObservation = {
  open: true,
  status: 200,
  body: '{"data":{"SYNO.API.Auth":{"path":"auth.cgi"},"SYNO.FileStation.List":{"path":"entry.cgi"}},"success":true}',
  headers: { "content-type": "application/json" },
};

test("a TrueNAS is confirmed by its certificate and its NFS exports", async () => {
  const { operations, attempted } = injected({
    tls: { 443: TRUENAS_CERT },
    nfs: {
      open: true,
      detail: "portmapper and mountd answered",
      exports: [
        { path: "/mnt/storage/Filmer", clients: ["*"] },
        { path: "/mnt/storage/Serier", clients: ["*"] },
      ],
    },
  });

  const outcome = await scanStorageHost("192.168.77.71", { operations });
  assert.equal(outcome.candidates.length, 1);
  const candidate = outcome.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.vendor, "truenas");
  assert.equal(candidate.label, "TrueNAS");
  assert.equal(candidate.product, "TrueNAS");
  assert.equal(candidate.confidence, "confirmed");
  assert.deepEqual(candidate.protocols, ["nfs"]);
  assert.deepEqual(candidate.shares, [
    {
      protocol: "nfs",
      name: "/mnt/storage/Filmer",
      path: "/mnt/storage/Filmer",
      access: "anonymous",
    },
    {
      protocol: "nfs",
      name: "/mnt/storage/Serier",
      path: "/mnt/storage/Serier",
      access: "anonymous",
    },
  ]);
  assert.equal(candidate.evidence.length, 2);
  assert.ok(
    candidate.evidence.some(
      (entry) => entry.strength === "confirm" && entry.seen.includes("iXsystems"),
    ),
  );
  assert.ok(candidate.evidence.some((entry) => entry.strength === "confirm" && entry.seen.startsWith("NFS exports")));
  assert.equal(candidate.name, undefined);
  // No probe saw a server GUID, so the candidate carries none.
  assert.equal(candidate.serverGuid, undefined);
  assert.deepEqual(outcome.answers, []);
  assert.equal(outcome.probes, attempted.length);
});

test("a Synology is confirmed by its certificate, its title and its API", async () => {
  const { operations } = injected({
    tls: { 443: SYNOLOGY_CERT },
    http: {
      [`80/`]: SYNOLOGY_TITLE,
      [`5000${SYNO_API}`]: SYNO_API_INFO,
    },
  });

  const outcome = await scanStorageHost("192.168.77.126", { operations });
  const candidate = outcome.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.vendor, "synology");
  assert.equal(candidate.label, "Synology DSM");
  assert.equal(candidate.confidence, "confirmed");
  assert.equal(candidate.evidence.filter((entry) => entry.strength === "confirm").length, 3);
  assert.ok(candidate.evidence.some((entry) => entry.seen === "page title named Synology DSM"));
  assert.ok(candidate.evidence.some((entry) => entry.seen.includes("SYNO.API.Info")));
  // No file service answered, so no protocol is claimed.
  assert.deepEqual(candidate.protocols, []);
  // The API answered on the first call, so the alternate entry was not asked.
  assert.equal(outcome.probes, 10);
});

test("the alternate SYNO.API entry is asked only where the first call named nothing", async () => {
  const { operations, attempted } = injected({
    http: {
      [`5000${SYNO_API}`]: { open: true, status: 302, body: "", headers: { location: "/" } },
      [`5000${SYNO_ENTRY}`]: SYNO_API_INFO,
    },
  });

  const outcome = await scanStorageHost("192.168.77.126", { operations });
  assert.equal(outcome.candidates[0]?.vendor, "synology");
  assert.equal(outcome.probes, 11);
  assert.equal(outcome.probes, attempted.length);
  assert.ok(attempted.includes(`http:5000${SYNO_ENTRY}`));
});

test("an SMB host with two hints is confirmed without naming a vendor", async () => {
  const { operations } = injected({
    nbstat: {
      open: true,
      names: [
        { name: "DISKSTATION", suffix: 0x00, group: false },
        { name: "WORKGROUP", suffix: 0x00, group: true },
        { name: "DISKSTATION", suffix: 0x20, group: false },
      ],
    },
    smb: { open: true, dialect: "3.1.1", serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
  });

  const outcome = await scanStorageHost("192.168.77.50", { operations });
  const candidate = outcome.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.vendor, "generic");
  assert.equal(candidate.label, "File server");
  assert.equal(candidate.product, undefined);
  assert.equal(candidate.confidence, "confirmed");
  assert.deepEqual(candidate.protocols, ["smb"]);
  assert.deepEqual(candidate.shares, []);
  // The workstation name is `<00>`; the group entry is never a host name.
  assert.equal(candidate.name, "DISKSTATION");
  assert.deepEqual(
    candidate.evidence.map((entry) => entry.strength),
    ["hint", "hint"],
  );
});

test("an anonymous SMB share list is data and confirms the file service", async () => {
  const { operations, attempted } = injected({
    smb: { open: true, dialect: "3.0.2", serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
    smbShares: {
      open: true,
      shares: [
        { name: "Photos", disk: true },
        { name: "MovieClips", comment: "Movie clips", disk: true },
      ],
    },
  });

  const outcome = await scanStorageHost("192.168.77.71", { operations });
  const candidate = outcome.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.confidence, "confirmed");
  assert.deepEqual(candidate.protocols, ["smb"]);
  assert.deepEqual(candidate.shares, [
    { protocol: "smb", name: "Photos", access: "anonymous" },
    { protocol: "smb", name: "MovieClips", comment: "Movie clips", access: "anonymous" },
  ]);
  // The negotiate's GUID is the device's stable identity; the share list is a
  // snapshot and the address can move, so the store matches rows by this.
  assert.equal(candidate.serverGuid, "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0");
  assert.deepEqual(
    candidate.evidence.map((entry) => ({ seen: entry.seen, strength: entry.strength })),
    [
      { seen: "SMB negotiate answered (dialect 3.0.2)", strength: "hint" },
      { seen: "SMB shares listed 2: Photos, MovieClips", strength: "confirm" },
    ],
  );
  // The probe and the list it unlocked are both counted.
  assert.equal(outcome.probes, 11);
  assert.equal(outcome.probes, attempted.length);
});

test("a refused or empty SMB share list adds nothing and stays a hint", async () => {
  for (const smbShares of [
    { open: true, shares: [] } as const,
    {
      open: true,
      shares: [],
      failure: "refused",
      detail: "the server refused an anonymous SMB session (STATUS_ACCESS_DENIED)",
    } as const,
  ]) {
    const { operations } = injected({
      smb: { open: true, dialect: "3.0.2", serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
      smbShares,
    });

    const outcome = await scanStorageHost("192.168.77.71", { operations });
    const candidate = outcome.candidates[0];
    assert.ok(candidate);
    assert.equal(candidate.confidence, "possible");
    assert.deepEqual(candidate.shares, []);
    assert.deepEqual(
      candidate.evidence.map((entry) => entry.strength),
      ["hint"],
    );
  }
});

test("one hint is possible, and a bare negotiate is a hint rather than a row on its own", async () => {
  const { operations } = injected({
    smb: { open: true, dialect: "3.1.1", serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
  });

  const outcome = await scanStorageHost("192.168.77.50", { operations });
  const candidate = outcome.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.confidence, "possible");
  assert.deepEqual(candidate.protocols, ["smb"]);
  assert.deepEqual(
    candidate.evidence.map((entry) => ({ seen: entry.seen, strength: entry.strength })),
    [{ seen: "SMB negotiate answered (dialect 3.1.1)", strength: "hint" }],
  );
});

test("a port that answered while nothing named it is an answer, not a candidate", async () => {
  const { operations } = injected({
    http: {
      "80/": {
        open: true,
        status: 200,
        body: "<html><title>Router</title></html>",
        headers: { server: "lighttpd" },
      },
    },
  });

  const outcome = await scanStorageHost("192.168.77.1", { operations });
  assert.deepEqual(outcome.candidates, []);
  assert.deepEqual(outcome.answers, [
    { host: "192.168.77.1", protocol: "http", port: 80, detail: "/ answered; the page named no vendor" },
  ]);
  // `/ui/` on the same port is the same service: one line, not two.
  assert.equal(outcome.probes, 10);
});

test("a host that refuses every probe yields nothing at all", async () => {
  const { operations, attempted } = injected({});
  const outcome = await scanStorageHost("192.168.77.99", { operations });
  assert.deepEqual(outcome.candidates, []);
  assert.deepEqual(outcome.answers, []);
  // Both certificates, the three pages, the Synology query and the four
  // protocol probes were attempted; a refusal is still a probe.
  assert.equal(outcome.probes, 10);
  assert.equal(outcome.probes, attempted.length);
});

test("the mDNS name wins over the NetBIOS workstation name", async () => {
  const { operations } = injected({
    mdns: {
      open: true,
      services: ["_smb._tcp.local", "_http._tcp.local"],
      hostname: "truenas.local",
      addresses: ["192.168.77.71"],
    },
    nbstat: {
      open: true,
      names: [{ name: "TRUENAS", suffix: 0x00, group: false }],
    },
    smb: { open: true, dialect: "3.1.1", serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
  });

  const outcome = await scanStorageHost("192.168.77.71", { operations });
  assert.equal(outcome.candidates[0]?.name, "truenas.local");
});

test("an empty NFS export list is a possible file server with no share", async () => {
  const { operations } = injected({
    nfs: { open: true, detail: "portmapper and mountd answered", exports: [] },
  });

  const outcome = await scanStorageHost("192.168.77.40", { operations });
  const candidate = outcome.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.confidence, "possible");
  assert.deepEqual(candidate.protocols, ["nfs"]);
  assert.deepEqual(candidate.shares, []);
});

test("an aborted signal rejects instead of inventing an observation", async () => {
  const { operations } = injected({});
  await assert.rejects(
    scanStorageHost("192.168.77.71", { operations, signal: AbortSignal.abort() }),
    (error: unknown) => (error as { name?: string }).name === "AbortError",
  );
});

test("the storage pass runs alongside the app probes and keeps `probes` app-only", async () => {
  const { operations: storageOperations, attempted } = injected({
    smb: { open: true, dialect: "3.1.1", serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
  });
  const ticks: (readonly StorageCandidate[] | undefined)[] = [];
  const report = await runScan("192.168.1.50", {
    hosts: ["192.168.1.50"],
    operations: {
      async probeConnect() {
        return "closed" as const;
      },
    },
    includeStorage: true,
    storageOperations,
    onProgress: (tick) => ticks.push(tick.storage),
  });

  assert.equal(report.storage?.length, 1);
  assert.equal(report.storage[0]?.host, "192.168.1.50");
  assert.equal(report.storage[0]?.confidence, "possible");
  // The storage count is its own field; `probes` is still one per host and app
  // port, which is the route's existing contract.
  assert.equal(report.storageProbes, 11);
  assert.equal(report.storageProbes, attempted.length);
  assert.equal(report.probes, PROBE_PORTS.length);
  assert.deepEqual(report.candidates, []);
  // Two ticks for one host: the app findings first, the devices second. The
  // split is the point — a person sees services without waiting for a
  // certificate and a share list.
  assert.deepEqual(ticks, [undefined, report.storage]);
});

test("the app findings are reported without waiting for a slow storage pass", async () => {
  let release = (): void => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { operations: storageOperations } = injected({});
  const slowSmb: StorageScanOperations = {
    ...storageOperations,
    async probeSmb() {
      await released;
      return REFUSED;
    },
  };
  const ticks: (readonly StorageCandidate[] | undefined)[] = [];
  const running = runScan("192.168.1.50", {
    hosts: ["192.168.1.50"],
    operations: {
      async probeConnect() {
        return "closed" as const;
      },
    },
    includeStorage: true,
    storageOperations: slowSmb,
    onProgress: (tick) => ticks.push(tick.storage),
  });

  // The app tick is out while the storage probe is still parked, which is the
  // behaviour that was missing when the two passes ran in series.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(ticks, [undefined], "the app tick is reported, the device tick is not");

  release();
  await running;
  assert.deepEqual(ticks, [undefined, []]);
});

test("a sweep that did not ask for storage omits both fields", async () => {
  const report = await runScan("192.168.1.50", {
    hosts: ["192.168.1.50"],
    operations: {
      async probeConnect() {
        return "closed" as const;
      },
    },
  });
  assert.equal("storage" in report, false);
  assert.equal("storageProbes" in report, false);
  assert.equal(report.probes, PROBE_PORTS.length);
});

test("a candidate maps to a saveable device carrying its name and GUID", () => {
  const candidate: StorageCandidate = {
    host: "192.168.77.71",
    name: "truenas.local",
    vendor: "truenas",
    label: "TrueNAS",
    product: "TrueNAS",
    serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
    confidence: "confirmed",
    protocols: ["nfs", "smb"],
    shares: [{ protocol: "smb", name: "Photos", access: "anonymous" }],
    evidence: [{ seen: "SMB shares listed 1: Photos", strength: "confirm" }],
  };

  assert.deepEqual(storageInputOfCandidate(candidate), {
    host: "192.168.77.71",
    name: "truenas.local",
    vendor: "truenas",
    product: "TrueNAS",
    serverGuid: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
    confidence: "confirmed",
    addresses: ["192.168.77.71"],
    protocols: ["nfs", "smb"],
    shares: [{ protocol: "smb", name: "Photos", access: "anonymous" }],
    evidence: [{ seen: "SMB shares listed 1: Photos", strength: "confirm" }],
  });
});

test("a device with neither a name nor a GUID maps without inventing either", () => {
  const candidate: StorageCandidate = {
    host: "192.168.77.40",
    vendor: "generic",
    label: "File server",
    confidence: "possible",
    protocols: ["nfs"],
    shares: [],
    evidence: [{ seen: "NFS mountd answered; no exports listed", strength: "hint" }],
  };

  const input = storageInputOfCandidate(candidate);
  // The label is the only name the device gave, so the row's name is that.
  assert.equal(input.name, "File server");
  assert.equal("product" in input, false);
  assert.equal("serverGuid" in input, false);
  assert.deepEqual(input.addresses, ["192.168.77.40"]);
});
