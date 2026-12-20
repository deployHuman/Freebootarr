/**
 * The storage transports and fingerprint rules.
 *
 * The decoders are fed hand-built packets shaped like the measured devices —
 * `TRUENAS <00/03/20>`, `_smb._tcp.local`, the Synology and TrueNAS export
 * replies, an SMB2 3.1.1 negotiate, the two vendor certificates. Every one is
 * also fed truncated and noisy input, because a stranger's packet must never be
 * a throw. The socket wrappers are only tested against a closed loopback port
 * and a caller abort: no test touches the owner's LAN.
 */

import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { test } from "node:test";

import { MAX_UDP_DATAGRAM_BYTES, MAX_UDP_REPLIES, udpExchange } from "../src/storage/transports-udp.js";
import {
  evidenceFor,
  vendorFromCertificate,
  vendorFromNbstat,
  vendorFromSynologyApi,
  vendorFromTitle,
  vendorFromTrueNasApi,
  vendorFromWebdavRealm,
} from "../src/storage/fingerprints.js";
import {
  decodeMdnsResponse,
  decodeNbstatResponse,
  decodeNfsExportReply,
  decodePortmapperReply,
  decodeSmb2Negotiate,
  decodeTlsNames,
  probeSmbNegotiate,
  probeStorageHttp,
  probeTlsCertificate,
} from "../src/storage/transports.js";

/* -------------------------------------------------------------------------- */
/* Wire fixtures                                                               */
/* -------------------------------------------------------------------------- */

function u16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value >>> 0);
  return bytes;
}

function dnsName(name: string): Buffer {
  return Buffer.concat([
    ...name
      .split(".")
      .filter((label) => label.length > 0)
      .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, "latin1")])),
    Buffer.from([0x00]),
  ]);
}

interface FixtureNbstatName {
  readonly name: string;
  readonly suffix: number;
  readonly group: boolean;
}

const NBSTAT_NAMES: readonly FixtureNbstatName[] = [
  { name: "TRUENAS", suffix: 0x00, group: false },
  { name: "TRUENAS", suffix: 0x03, group: false },
  { name: "TRUENAS", suffix: 0x20, group: false },
  { name: "WORKGROUP", suffix: 0x00, group: true },
];

const NBSTAT_ENCODED_NAME = Buffer.concat([
  Buffer.from([0x20]),
  Buffer.from("CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "ascii"),
  Buffer.from([0x00]),
]);

function nbstatEntries(names: readonly FixtureNbstatName[]): Buffer {
  return Buffer.concat(
    names.map((entry) => {
      const bytes = Buffer.alloc(18);
      bytes.write(entry.name.slice(0, 15), 0, "latin1");
      bytes.writeUInt8(entry.suffix, 15);
      bytes.writeUInt16BE(entry.group ? 0x8000 : 0, 16);
      return bytes;
    }),
  );
}

/**
 * The compact reply the plan records has no question section, so its count byte
 * is at offset 56; the fuller RFC-shaped reply repeats the question and
 * compresses the answer name to a pointer.
 */
function nbstatReply(
  names: readonly FixtureNbstatName[],
  layout: "compact" | "question",
): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0xabcd, 0);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(layout === "question" ? 1 : 0, 4);
  header.writeUInt16BE(1, 6);
  const question =
    layout === "question"
      ? Buffer.concat([NBSTAT_ENCODED_NAME, u16(0x0021), u16(0x0001)])
      : Buffer.alloc(0);
  const answerName =
    layout === "question" ? Buffer.from([0xc0, 0x0c]) : NBSTAT_ENCODED_NAME;
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(0x0021, 0);
  fixed.writeUInt16BE(0x0001, 2);
  fixed.writeUInt32BE(0, 4);
  fixed.writeUInt16BE(1 + names.length * 18, 8);
  return Buffer.concat([
    header,
    question,
    answerName,
    fixed,
    Buffer.from([names.length]),
    nbstatEntries(names),
  ]);
}

function mdnsReply(): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // mDNS id
  header.writeUInt16BE(0x8400, 2); // response + authoritative
  header.writeUInt16BE(1, 4); // questions
  header.writeUInt16BE(1, 6); // answers
  header.writeUInt16BE(0, 8); // authority
  header.writeUInt16BE(2, 10); // additional

  const pointer = Buffer.from([0xc0, 0x0c]);
  const question = Buffer.concat([dnsName("_smb._tcp.local"), u16(12), u16(1)]);
  const ptrAnswer = Buffer.concat([pointer, u16(12), u16(1), u32(120), u16(2), pointer]);
  const srvStart = 12 + question.length + ptrAnswer.length;
  const srvTargetOffset = srvStart + 2 + 10 + 6;
  const srvData = Buffer.concat([u16(0), u16(0), u16(445), dnsName("truenas.local")]);
  const srvAnswer = Buffer.concat([
    pointer,
    u16(33),
    u16(1),
    u32(120),
    u16(srvData.length),
    srvData,
  ]);
  const addressAnswer = Buffer.concat([
    Buffer.from([0xc0, srvTargetOffset]),
    u16(1),
    u16(1),
    u32(120),
    u16(4),
    Buffer.from([192, 168, 77, 71]),
  ]);
  return Buffer.concat([header, question, ptrAnswer, srvAnswer, addressAnswer]);
}

/** One accepted RPC reply with an AUTH_NULL verifier and a SUCCESS accept status. */
function rpcAccepted(body: Buffer): Buffer {
  return Buffer.concat([
    u32(0x1234_5678), // xid
    u32(1), // REPLY
    u32(0), // MSG_ACCEPTED
    u32(0), // verifier flavor
    u32(0), // verifier length
    u32(0), // accept_stat SUCCESS
    body,
  ]);
}

function rpcDenied(): Buffer {
  return Buffer.concat([u32(0x1234_5678), u32(1), u32(1)]);
}

function xdrBool(present: boolean): Buffer {
  return u32(present ? 1 : 0);
}

function xdrString(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([
    u32(bytes.length),
    bytes,
    Buffer.alloc((4 - (bytes.length % 4)) % 4),
  ]);
}

function xdrStringList(values: readonly string[]): Buffer {
  return Buffer.concat([
    ...values.map((value) => Buffer.concat([xdrBool(true), xdrString(value)])),
    xdrBool(false),
  ]);
}

function nfsExportList(
  exports: readonly { readonly path: string; readonly clients: readonly string[] }[],
): Buffer {
  return Buffer.concat([
    ...exports.map((entry) =>
      Buffer.concat([xdrBool(true), xdrString(entry.path), xdrStringList(entry.clients)]),
    ),
    xdrBool(false),
  ]);
}

function smb2NegotiateReply(dialect: number, guid: Buffer): Buffer {
  const header = Buffer.alloc(64);
  Buffer.from([0xfe, 0x53, 0x4d, 0x42]).copy(header, 0);
  header.writeUInt16LE(64, 4);
  header.writeUInt16LE(1, 6);
  header.writeUInt32LE(0, 8); // STATUS_SUCCESS
  header.writeUInt16LE(0, 12); // NEGOTIATE
  header.writeUInt16LE(0x20, 14);
  header.writeUInt32LE(0x0000_0001, 16); // SMB2_FLAGS_SERVER_TO_REDIR
  const body = Buffer.alloc(64);
  body.writeUInt16LE(65, 0); // StructureSize
  body.writeUInt16LE(0x0003, 2); // SecurityMode: signing enabled and required
  body.writeUInt16LE(dialect, 4);
  guid.copy(body, 8);
  header.writeUInt16LE(0x20, 14);
  return Buffer.concat([header, body]);
}

function noise(length: number): Buffer {
  const bytes = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) {
    bytes[index] = (index * 37 + 11) & 0xff;
  }
  return bytes;
}

/* -------------------------------------------------------------------------- */
/* Decoders                                                                    */
/* -------------------------------------------------------------------------- */

test("the NBSTAT decoder reads the measured name table and group flags", () => {
  const compact = nbstatReply(NBSTAT_NAMES, "compact");
  // The plan's offset: header 12 + answer name 34 + RR fixed part 10.
  assert.equal(compact[56], NBSTAT_NAMES.length);
  assert.deepEqual(decodeNbstatResponse(compact), [
    { name: "TRUENAS", suffix: 0x00, group: false },
    { name: "TRUENAS", suffix: 0x03, group: false },
    { name: "TRUENAS", suffix: 0x20, group: false },
    { name: "WORKGROUP", suffix: 0x00, group: true },
  ]);

  // A reply that repeats the question and compresses the answer name decodes
  // to the same table.
  assert.deepEqual(decodeNbstatResponse(nbstatReply(NBSTAT_NAMES, "question")), [
    { name: "TRUENAS", suffix: 0x00, group: false },
    { name: "TRUENAS", suffix: 0x03, group: false },
    { name: "TRUENAS", suffix: 0x20, group: false },
    { name: "WORKGROUP", suffix: 0x00, group: true },
  ]);
});

test("the mDNS decoder follows compression and collects services, host and address", () => {
  assert.deepEqual(decodeMdnsResponse(mdnsReply()), {
    services: ["_smb._tcp.local"],
    hostname: "truenas.local",
    addresses: ["192.168.77.71"],
  });
});

test("the portmapper and mountd decoders read the measured export shapes", () => {
  assert.equal(decodePortmapperReply(rpcAccepted(u32(2049))), 2049);
  assert.equal(decodePortmapperReply(rpcAccepted(u32(0))), 0);
  assert.equal(decodePortmapperReply(rpcDenied()), null);

  const truenas = rpcAccepted(
    nfsExportList([
      { path: "/mnt/storage/Dump", clients: ["192.168.77.0/24"] },
      { path: "/mnt/storage/appdata", clients: ["*"] },
    ]),
  );
  assert.deepEqual(decodeNfsExportReply(truenas), [
    { path: "/mnt/storage/Dump", clients: ["192.168.77.0/24"] },
    { path: "/mnt/storage/appdata", clients: ["*"] },
  ]);

  // `/volumeN` is the placeholder the plan uses for the Synology volume path.
  const synology = rpcAccepted(
    nfsExportList([{ path: "/volumeN/Proxmox", clients: ["*"] }]),
  );
  assert.deepEqual(decodeNfsExportReply(synology), [
    { path: "/volumeN/Proxmox", clients: ["*"] },
  ]);

  assert.equal(decodeNfsExportReply(rpcDenied()), null);
});

test("the SMB2 negotiate decoder reads dialect, security mode and ServerGuid", () => {
  const guid = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  assert.deepEqual(decodeSmb2Negotiate(smb2NegotiateReply(0x0311, guid)), {
    dialect: "3.1.1",
    serverGuid: "33221100-5544-7766-8899-aabbccddeeff",
    securityMode: 0x0003,
  });
  assert.equal(decodeSmb2Negotiate(smb2NegotiateReply(0x02ff, guid))?.dialect, "unknown");
  assert.equal(decodeSmb2Negotiate(smb2NegotiateReply(0x0302, guid))?.dialect, "3.0.2");
});

test("the TLS name decoder flattens a stranger's certificate without throwing", () => {
  assert.deepEqual(
    decodeTlsNames({
      subject: { O: "iXsystems", CN: "localhost" },
      issuer: { O: "iXsystems", CN: "localhost" },
    }),
    { subject: "CN=localhost, O=iXsystems", issuer: "CN=localhost, O=iXsystems" },
  );

  const stranger = decodeTlsNames({
    subject: { CN: ["first", "second"], O: 7, nested: { deep: true } },
    issuer: null,
  });
  assert.deepEqual(stranger, { subject: "CN=first; second, O=7" });
  assert.deepEqual(decodeTlsNames({ subject: undefined, issuer: undefined }), {});
});

test("every decoder refuses a truncated or noisy packet without throwing", () => {
  const nbstat = nbstatReply(NBSTAT_NAMES, "compact");
  for (let end = 0; end < nbstat.length; end += 1) {
    assert.deepEqual(decodeNbstatResponse(nbstat.subarray(0, end)), []);
  }

  const mdns = mdnsReply();
  for (let end = 0; end < mdns.length; end += 1) {
    assert.deepEqual(decodeMdnsResponse(mdns.subarray(0, end)), {
      services: [],
      addresses: [],
    });
  }

  const portmapper = rpcAccepted(u32(2049));
  for (let end = 0; end < portmapper.length; end += 1) {
    assert.equal(decodePortmapperReply(portmapper.subarray(0, end)), null);
  }

  const exports = rpcAccepted(nfsExportList([{ path: "/mnt/storage/Dump", clients: ["*"] }]));
  for (let end = 0; end < exports.length; end += 1) {
    assert.equal(decodeNfsExportReply(exports.subarray(0, end)), null);
  }

  const smb = smb2NegotiateReply(0x0311, Buffer.alloc(16, 0x11));
  for (let end = 0; end < 64 + 24; end += 1) {
    assert.equal(decodeSmb2Negotiate(smb.subarray(0, end)), null);
  }

  for (const length of [0, 1, 2, 3, 4, 5, 7, 8, 11, 12, 13, 20, 31, 44, 63, 64, 65, 100]) {
    const packet = noise(length);
    assert.doesNotThrow(() => decodeNbstatResponse(packet));
    assert.doesNotThrow(() => decodeMdnsResponse(packet));
    assert.doesNotThrow(() => decodePortmapperReply(packet));
    assert.doesNotThrow(() => decodeNfsExportReply(packet));
    assert.doesNotThrow(() => decodeSmb2Negotiate(packet));
    assert.doesNotThrow(() =>
      decodeTlsNames({ subject: packet, issuer: { weird: packet } }),
    );
  }
});

/* -------------------------------------------------------------------------- */
/* Fingerprints                                                                */
/* -------------------------------------------------------------------------- */

test("certificate organisations and the measured titles name the two vendors", () => {
  assert.equal(
    vendorFromCertificate({
      open: true,
      subject: "CN=localhost, O=iXsystems",
      issuer: "CN=localhost, O=iXsystems",
    }),
    "truenas",
  );
  assert.equal(
    vendorFromCertificate({
      open: true,
      subject: "CN=diskstation, O=Synology Inc.",
      issuer: "CN=Synology",
    }),
    "synology",
  );
  assert.equal(vendorFromCertificate({ open: true }), null);

  assert.deepEqual(
    vendorFromTitle("<title>DiskStation -&nbsp;Synology&nbsp;DiskStation</title>"),
    { vendor: "synology", product: "Synology DSM" },
  );
  assert.deepEqual(vendorFromTitle("<title>NAS - Synology RackStation</title>"), {
    vendor: "synology",
    product: "Synology DSM",
  });
  // The measured TrueNAS UI: an empty title, base href="/ui/", no `truenas`
  // string. There is deliberately no title rule that would name it.
  assert.equal(
    vendorFromTitle('<title id="main-page-title"></title><base href="/ui/" />'),
    null,
  );
});

test("the Synology API JSON and WebDAV realm are confirmations", () => {
  assert.equal(
    vendorFromSynologyApi(
      JSON.stringify({
        data: {
          "SYNO.API.Auth": { path: "auth.cgi" },
          "SYNO.FileStation.List": { path: "entry.cgi" },
        },
        success: true,
      }),
    ),
    "synology",
  );
  assert.equal(vendorFromSynologyApi('{"success":false,"data":{}}'), null);
  assert.equal(vendorFromSynologyApi('{"success":true,"data":{}}'), null);
  assert.equal(vendorFromSynologyApi("not json"), null);
  assert.equal(vendorFromSynologyApi(undefined), null);

  assert.equal(
    vendorFromWebdavRealm({ "www-authenticate": 'Basic realm="SYNO_WebDAV Storage"' }),
    "synology",
  );
  assert.equal(vendorFromWebdavRealm({ "WWW-Authenticate": 'Basic realm="restricted"' }), null);
  assert.equal(vendorFromWebdavRealm(undefined), null);
});

test("the TrueNAS 401 shape is a hint, and a plain nginx page is nothing", () => {
  const unauthorised = {
    open: true,
    status: 401,
    body: "401: Unauthorized",
    headers: { server: "nginx", "content-type": "text/plain" },
  } as const;
  assert.equal(vendorFromTrueNasApi(unauthorised), "truenas");
  assert.equal(evidenceFor("truenas", "truenas-api", "401: Unauthorized behind nginx").strength, "hint");

  assert.deepEqual(evidenceFor("synology", "page-title", "Synology DiskStation"), {
    vendor: "synology",
    product: "Synology DSM",
    seen: "Synology DiskStation",
    strength: "confirm",
  });
  assert.equal(evidenceFor("truenas", "tls-cert", "O=iXsystems").strength, "confirm");

  assert.equal(
    vendorFromTrueNasApi({
      open: true,
      status: 200,
      body: "<html>welcome</html>",
      headers: { server: "nginx" },
    }),
    null,
  );
  assert.equal(
    vendorFromTrueNasApi({ open: true, status: 401, body: "401: Unauthorized" }),
    null,
  );
});

test("a NetBIOS name is shown but never treated as a vendor", () => {
  assert.equal(vendorFromNbstat({ open: true, names: NBSTAT_NAMES }), "TRUENAS");
  assert.equal(
    vendorFromNbstat({ open: true, names: NBSTAT_NAMES.filter((entry) => entry.group) }),
    null,
  );
  assert.equal(vendorFromNbstat({ open: false, names: [] }), null);
});

/* -------------------------------------------------------------------------- */
/* Socket wrappers                                                             */
/* -------------------------------------------------------------------------- */

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

function portOf(server: Server): number {
  const address: AddressInfo | string | null = server.address();
  assert.ok(address !== null && typeof address === "object");
  return address.port;
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await listen(server);
  const port = portOf(server);
  await close(server);
  return port;
}

test("a refused TLS or SMB port resolves an observation inside the timeout", async () => {
  const port = await closedPort();
  const started = Date.now();

  const tls = await probeTlsCertificate("127.0.0.1", port, 500);
  assert.equal(tls.open, false);
  assert.equal(typeof tls.failure, "string");

  const smb = await probeSmbNegotiate("127.0.0.1", 500, undefined, port);
  assert.equal(smb.open, false);
  assert.equal(typeof smb.failure, "string");

  assert.ok(Date.now() - started < 2_000);
});

test("a caller abort rejects instead of inventing an observation", async () => {
  const already = new AbortController();
  already.abort();
  await assert.rejects(probeTlsCertificate("127.0.0.1", 9, 500, already.signal), {
    name: "AbortError",
  });
  await assert.rejects(probeSmbNegotiate("127.0.0.1", 500, already.signal), {
    name: "AbortError",
  });

  // A server that accepts and stays silent: the abort is what ends the probe.
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await listen(server);
  try {
    const during = new AbortController();
    const probe = probeTlsCertificate("127.0.0.1", portOf(server), 10_000, during.signal);
    setTimeout(() => during.abort(), 25);
    await assert.rejects(probe, { name: "AbortError" });
  } finally {
    for (const socket of sockets) socket.destroy();
    await close(server);
  }
});

test("the HTTP probe keeps the fingerprint headers and bounds the body", async () => {
  const server = createHttpServer((_request, response) => {
    response.writeHead(401, {
      server: "nginx",
      "content-type": "text/plain",
      "www-authenticate": 'Basic realm="SYNO_WebDAV Storage"',
    });
    response.end(`401: Unauthorized${"x".repeat(20_000)}`);
  });
  await listen(server);
  try {
    const observation = await probeStorageHttp(
      "127.0.0.1",
      portOf(server),
      "/api/v2.0/system/version",
      1_000,
    );
    assert.equal(observation.open, true);
    assert.equal(observation.status, 401);
    assert.equal(observation.headers?.server, "nginx");
    assert.equal(
      observation.headers?.["www-authenticate"],
      'Basic realm="SYNO_WebDAV Storage"',
    );
    assert.equal((observation.body ?? "").length, 8_192);
  } finally {
    await close(server);
  }
});

test("a UDP flood is kept to a bounded, owned set of replies", async () => {
  const server = createSocket("udp4");
  const payload = Buffer.alloc(4_096, 7);
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", resolve));
  const address = server.address();
  server.on("message", (_message, remote) => {
    for (let index = 0; index < 200; index += 1) {
      server.send(payload, remote.port, remote.address);
    }
  });
  try {
    const outcome = await udpExchange(
      "127.0.0.1",
      address.port,
      [Buffer.from("q")],
      500,
      undefined,
      { untilFirst: false },
    );
    assert.ok(outcome.replies.length > 0, "at least one reply arrived");
    assert.ok(outcome.replies.length <= MAX_UDP_REPLIES);
    for (const reply of outcome.replies) {
      assert.equal(reply.data.length, MAX_UDP_DATAGRAM_BYTES);
      assert.equal(reply.from, "127.0.0.1");
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
