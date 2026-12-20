/**
 * The anonymous SMB share enumeration: pure decoders over wire fixtures, and
 * the socket wrapper against loopback only.
 *
 * The NDR fixture follows the layout the measured TrueNAS replies with; the
 * long one is that reply's own bytes, so the decoder is checked against the
 * appliance and not only against a builder that shares its assumptions. The DCE
 * bind ack is likewise a recorded reply. Truncations and garbage are fed to
 * every decoder because a stranger's pipe must never be a throw. No test
 * touches the owner's LAN.
 */

import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import { test } from "node:test";

import {
  decodeDceBindAck,
  decodeDceReply,
  decodeShareEnum1,
  listSmbSharesAnonymous,
} from "../src/storage/smb.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

function utf16(value: string): Buffer {
  return Buffer.from(value, "utf16le");
}

/** A conformant-varying NDR string, terminator included the way Samba sends it. */
function ndrString(value: string): Buffer {
  const chars = Buffer.concat([utf16(value), Buffer.alloc(2)]);
  const padding = (4 - (chars.length % 4)) % 4;
  const string = Buffer.alloc(12 + chars.length + padding);
  string.writeUInt32LE(value.length + 1, 0); // maximum count
  string.writeUInt32LE(0, 4); // offset
  string.writeUInt32LE(value.length + 1, 8); // actual count
  chars.copy(string, 12);
  return string;
}

interface FixtureShare {
  readonly name: string;
  readonly type: number;
  readonly comment: string;
}

/**
 * A level-1 `NetrShareEnum` reply: the struct and union tags, the container,
 * the `SHARE_INFO_1` array, then every entry's deferred name and remark.
 */
function shareEnumStub(entries: readonly FixtureShare[]): Buffer {
  const head = Buffer.alloc(24 + entries.length * 12);
  head.writeUInt32LE(1, 0); // Level
  head.writeUInt32LE(1, 4); // union discriminant
  head.writeUInt32LE(0x0002000c, 8); // container pointer
  head.writeUInt32LE(entries.length, 12); // EntriesRead
  head.writeUInt32LE(0x00020010, 16); // Buffer pointer
  head.writeUInt32LE(entries.length, 20); // array maximum count
  entries.forEach((entry, index) => {
    head.writeUInt32LE(0x00020014 + index * 8, 24 + index * 12);
    head.writeUInt32LE(entry.type, 28 + index * 12);
    head.writeUInt32LE(0x00020018 + index * 8, 32 + index * 12);
  });
  return Buffer.concat([
    head,
    ...entries.flatMap((entry) => [ndrString(entry.name), ndrString(entry.comment)]),
  ]);
}

/** One DCE/RPC response PDU carrying (part of) a stub. */
function dceResponse(
  callId: number,
  piece: Buffer,
  stubLength: number,
  flags: number,
): Buffer {
  const reply = Buffer.alloc(16 + 8 + piece.length);
  reply.writeUInt8(5, 0); // version
  reply.writeUInt8(0, 1); // minor
  reply.writeUInt8(2, 2); // ptype: response
  reply.writeUInt8(flags, 3);
  reply.writeUInt32LE(0x00000010, 4); // little-endian data representation
  reply.writeUInt16LE(reply.length, 8);
  reply.writeUInt16LE(0, 10); // auth_length
  reply.writeUInt32LE(callId, 12);
  reply.writeUInt32LE(stubLength, 16); // alloc_hint
  reply.writeUInt16LE(0, 20); // context_id
  piece.copy(reply, 24);
  return reply;
}

/** The bind ack measured from the TrueNAS `srvsvc` pipe. */
const DCE_BIND_ACK = Buffer.from(
  "05000c03100000004400000001000000b810b810232c00000d005c706970655c73727673766300" +
    "000100000000000000045d888aeb1cc9119fe808002b10486002000000",
  "hex",
);

const TWO_DISK_AND_IPC = shareEnumStub([
  { name: "Musik", type: 0, comment: "" },
  { name: "Filmer", type: 0, comment: "Films" },
  { name: "IPC$", type: 0x80000003, comment: "IPC Service (TrueNAS Server)" },
]);

/**
 * The recorded reply layout with neutral names: ten entries, nine disk shares
 * and IPC$. The byte layout is the one an appliance produced; the share names
 * are generic.
 */
const RECORDED_REPLY = Buffer.from(
  "01000000010000000c0002000a000000100002000a0000001400020000000000180002001c00020000000000200002002400" +
  "020000000000280002002c00020000000000300002003400020000000000380002003c000200000000004000020044000200" +
  "00000000480002004c00020000000000500002005400020000000000580002005c00020003000080600002000a0000000000" +
  "00000a00000044006f00630075006d0065006e00740073000000010000000000000001000000000000000500000000000000" +
  "05000000440075006d007000000000000100000000000000010000000000000008000000000000000800000069006e007300" +
  "740061006c006c000000010000000000000001000000000000000600000000000000060000004d007500730069006b000000" +
  "0100000000000000010000000000000007000000000000000700000053006500720069006500720000000000010000000000" +
  "00000100000000000000070000000000000007000000460069006c006d006500720000000000010000000000000001000000" +
  "000000000c000000000000000c0000004200610063006b0075007000460069006c0065007300000001000000000000000100" +
  "0000000000000800000000000000080000006100700070006400610074006100000001000000000000000100000000000000" +
  "0c000000000000000c0000004f006c006400500072006f006a00650063007400730000001400000000000000140000004700" +
  "65006e006500720069006300200076006900640065006f002000660069006c00650073000000050000000000000005000000" +
  "4900500043002400000000001d000000000000001d0000004900500043002000530065007200760069006300650020002800" +
  "54007200750065004e004100530020005300650072007600650072002900000000000a000000640002000000000000000000",
  "hex",
);

/* -------------------------------------------------------------------------- */
/* Pure decoders                                                               */
/* -------------------------------------------------------------------------- */

test("a level-1 reply yields its disk shares and drops IPC$", () => {
  const shares = decodeShareEnum1(TWO_DISK_AND_IPC);
  assert.deepEqual(shares, [
    { name: "Musik", disk: true },
    { name: "Filmer", comment: "Films", disk: true },
  ]);
});

test("the recorded reply decodes to its nine disk shares", () => {
  const shares = decodeShareEnum1(RECORDED_REPLY);
  assert.ok(shares !== null);
  assert.deepEqual(
    shares.map((share) => share.name),
    [
      "Documents",
      "Dump",
      "install",
      "Musik",
      "Serier",
      "Filmer",
      "BackupFiles",
      "appdata",
      "OldProjects",
    ],
  );
  assert.ok(shares.every((share) => share.disk));
  assert.deepEqual(
    shares.filter((share) => share.comment !== undefined),
    [{ name: "OldProjects", comment: "Generic video files", disk: true }],
  );
});

test("an empty level-1 reply is an empty list, not a malformed one", () => {
  const empty = Buffer.alloc(20);
  empty.writeUInt32LE(1, 0);
  empty.writeUInt32LE(1, 4);
  assert.deepEqual(decodeShareEnum1(empty), []);
});

test("a bind ack carries the transfer sizes and the pipe name", () => {
  const reply = decodeDceReply(DCE_BIND_ACK);
  assert.ok(reply !== null);
  assert.equal(reply.ptype, 12);
  assert.equal(reply.callId, 1);
  assert.equal(reply.consumed, DCE_BIND_ACK.length);
  assert.deepEqual(decodeDceBindAck(reply.stub), {
    accepted: true,
    maxXmit: 0x10b8,
    maxRecv: 0x10b8,
    secondaryAddress: "\\pipe\\srvsvc",
  });
});

test("a response reassembles across fragments and refuses to answer early", () => {
  const stub = TWO_DISK_AND_IPC;
  const split = 37;
  const first = dceResponse(2, stub.subarray(0, split), stub.length, 0x01);
  const last = dceResponse(2, stub.subarray(split), stub.length, 0x02);

  assert.equal(decodeDceReply(first), null);
  const whole = decodeDceReply(Buffer.concat([first, last]));
  assert.ok(whole !== null);
  assert.equal(whole.ptype, 2);
  assert.equal(whole.callId, 2);
  assert.deepEqual(whole.stub, stub);
  assert.equal(whole.consumed, first.length + last.length);
  assert.deepEqual(decodeShareEnum1(whole.stub), decodeShareEnum1(stub));
});

test("a single-fragment response decodes without a fragment round trip", () => {
  const stub = TWO_DISK_AND_IPC;
  const reply = decodeDceReply(dceResponse(3, stub, stub.length, 0x03));
  assert.ok(reply !== null);
  assert.deepEqual(reply.stub, stub);
});

test("every truncation of every fixture is refused, never thrown", () => {
  const fixtures = [TWO_DISK_AND_IPC, RECORDED_REPLY, DCE_BIND_ACK];
  for (const fixture of fixtures) {
    for (let length = 0; length <= fixture.length; length += 1) {
      assert.doesNotThrow(() => decodeShareEnum1(fixture.subarray(0, length)));
      assert.doesNotThrow(() => decodeDceReply(fixture.subarray(0, length)));
      assert.doesNotThrow(() => {
        const reply = decodeDceReply(fixture.subarray(0, length));
        if (reply !== null) decodeDceBindAck(reply.stub);
      });
    }
  }
  const fragment = dceResponse(2, TWO_DISK_AND_IPC.subarray(0, 37), TWO_DISK_AND_IPC.length, 0x01);
  for (let length = 0; length <= fragment.length; length += 1) {
    assert.equal(decodeDceReply(fragment.subarray(0, length)), null);
  }
});

test("noisy input never throws and never invents a share", () => {
  let state = 0x12345678;
  const next = (): number => {
    state = (state * 1_103_515_245 + 12_345) & 0x7fffffff;
    return state;
  };
  for (let round = 0; round < 200; round += 1) {
    const length = next() % 256;
    const noise = Buffer.alloc(length);
    for (let index = 0; index < length; index += 1) noise[index] = next() & 0xff;
    assert.doesNotThrow(() => decodeShareEnum1(noise));
    assert.doesNotThrow(() => decodeDceReply(noise));
    assert.doesNotThrow(() => decodeDceBindAck(noise));
  }
  // A plausible header with an impossible array count is refused, not trusted.
  const hostile = Buffer.from(TWO_DISK_AND_IPC);
  hostile.writeUInt32LE(0xffffffff, 12);
  assert.equal(decodeShareEnum1(hostile), null);
  hostile.writeUInt32LE(3, 12);
  hostile.writeUInt32LE(0xffffffff, 20);
  assert.equal(decodeShareEnum1(hostile), null);
});

/* -------------------------------------------------------------------------- */
/* The socket wrapper                                                          */
/* -------------------------------------------------------------------------- */

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function close(server: Server, sockets: Iterable<Socket> = []): Promise<void> {
  // A server that accepted a socket and never read it stays "connected" to the
  // OS, and `close()` waits for it: the client may have destroyed its end on the
  // timer while the accepted handle still holds the server open. Drop those
  // handles explicitly, then wait.
  for (const socket of sockets) socket.destroy();
  return new Promise((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await listen(server);
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const port = address.port;
  await close(server);
  return port;
}

test("a closed port is a refusal inside the timeout", async () => {
  const port = await closedPort();
  const started = Date.now();
  const result = await listSmbSharesAnonymous("127.0.0.1", 500, undefined, port);
  assert.equal(result.open, false);
  assert.deepEqual(result.shares, []);
  assert.equal(typeof result.failure, "string");
  assert.ok(Date.now() - started < 2_000);
});

test("a server that accepts and stays silent ends at the timer", async () => {
  const accepted = new Set<Socket>();
  const server = createServer((socket) => {
    // Accept the connection and answer nothing: the timer is the answer.
    accepted.add(socket);
  });
  await listen(server);
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const started = Date.now();
    const result = await listSmbSharesAnonymous("127.0.0.1", 300, undefined, address.port);
    assert.equal(result.open, true);
    assert.deepEqual(result.shares, []);
    assert.equal(result.failure, "timeout");
    assert.ok(Date.now() - started < 2_000);
  } finally {
    await close(server, accepted);
  }
});

test("a peer that floods replies is stopped at the queued-frame cap", async () => {
  // A valid NEGOTIATE success answers the first request, so the flood is what
  // fails the exchange rather than a malformed first frame.
  const message = Buffer.alloc(128);
  Buffer.from("fe534d42", "hex").copy(message, 0);
  message.writeUInt16LE(64, 4); // StructureSize
  message.writeUInt16LE(0, 12); // NEGOTIATE
  message.writeUInt32LE(0x00000001, 16); // SERVER_TO_REDIR
  message.writeUInt16LE(0x0302, 64 + 4); // DialectRevision
  const header = Buffer.alloc(4);
  header.writeUInt32BE(message.length, 0);
  const frame = Buffer.concat([header, message]);
  const accepted = new Set<Socket>();
  const server = createServer((socket) => {
    accepted.add(socket);
    socket.on("close", () => accepted.delete(socket));
    socket.write(Buffer.concat(Array.from({ length: 20 }, () => frame)));
  });
  await listen(server);
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const result = await listSmbSharesAnonymous("127.0.0.1", 1_000, undefined, address.port);
    assert.equal(result.open, true);
    assert.equal(result.failure, "body-over-cap");
    assert.deepEqual(result.shares, []);
  } finally {
    await close(server, accepted);
  }
});

test("a caller abort rejects instead of inventing a share list", async () => {
  await assert.rejects(
    listSmbSharesAnonymous("127.0.0.1", 500, AbortSignal.abort()),
    (error: unknown) => (error as { name?: string }).name === "AbortError",
  );
});
