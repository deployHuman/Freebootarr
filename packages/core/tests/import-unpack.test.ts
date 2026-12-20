/**
 * The unpack half of the import pass: what may be extracted, and what a
 * refusal must leave untouched.
 *
 * Every archive here is built byte by byte, so a test can state exactly the
 * field it is about — a wrong CRC, an encrypted flag, a parent segment — and
 * the module is judged on that field rather than on a tool's output. The
 * scratch directories are the only places written, and the traversal test
 * lists the parent afterwards so "nothing left the destination" is evidence,
 * not an assumption.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

import type { UnpackLimits } from "../src/import/archive-policy.js";
import {
  classifyArchive,
  extractUnpacked,
  planUnpack,
  unpackSpaceRefusal,
  writeRefusalFor,
  type PlannedEntry,
  type UnpackPlan,
} from "../src/import/unpack.js";

const roots: string[] = [];

after(async () => {
  for (const root of roots) await fs.rm(root, { recursive: true, force: true });
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freebootarr-unpack-"));
  roots.push(root);
  return root;
}

function limits(overrides: Partial<UnpackLimits> = {}): UnpackLimits {
  return {
    maxEntries: 64,
    maxTotalBytes: 8 * 1024 * 1024,
    maxEntryBytes: 2 * 1024 * 1024,
    maxRatio: 500,
    ...overrides,
  };
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crcOf(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  readonly name: string;
  readonly data?: Buffer;
  readonly method?: number;
  readonly flags?: number;
  readonly crc?: number;
  readonly externalAttributes?: number;
  readonly compressedSize?: number;
  readonly uncompressedSize?: number;
}

interface EndOverride {
  readonly disk?: number;
  readonly centralDisk?: number;
  readonly totalEntries?: number;
  readonly centralSize?: number;
  readonly centralOffset?: number;
}

interface ZipSpec {
  readonly entries: readonly ZipEntry[];
  readonly end?: EndOverride;
}

function buildZip(spec: ZipSpec): Buffer {
  const body: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of spec.entries) {
    const data = entry.data ?? Buffer.alloc(0);
    const method = entry.method ?? 0;
    const payload = method === 8 ? deflateRawSync(data) : data;
    const crc = entry.crc ?? crcOf(data);
    const flags = entry.flags ?? 0;
    const nameBytes = Buffer.from(entry.name, "utf8");
    const compressedSize = entry.compressedSize ?? payload.length;
    const uncompressedSize = entry.uncompressedSize ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    body.push(local, nameBytes, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(entry.externalAttributes ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);

    offset += 30 + nameBytes.length + payload.length;
  }

  const directory = Buffer.concat(centrals);
  const total = spec.end?.totalEntries ?? spec.entries.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(spec.end?.disk ?? 0, 4);
  end.writeUInt16LE(spec.end?.centralDisk ?? 0, 6);
  end.writeUInt16LE(total, 8);
  end.writeUInt16LE(total, 10);
  end.writeUInt32LE(spec.end?.centralSize ?? directory.length, 12);
  end.writeUInt32LE(spec.end?.centralOffset ?? offset, 16);

  return Buffer.concat([...body, directory, end]);
}

async function writeArchive(root: string, name: string, spec: ZipSpec): Promise<string> {
  const archivePath = path.join(root, name);
  await fs.writeFile(archivePath, buildZip(spec));
  return archivePath;
}

function zipPlan(plan: UnpackPlan): Extract<UnpackPlan, { kind: "zip" }> {
  assert.equal(plan.kind, "zip", `expected a zip plan, got ${plan.kind}`);
  if (plan.kind !== "zip") throw new Error("unreachable");
  return plan;
}

test("classifyArchive names each container by its magic", async () => {
  const root = await makeRoot();
  const cases: readonly { readonly kind: string; readonly bytes: readonly number[]; readonly at257?: boolean }[] = [
    { kind: "zip", bytes: [0x50, 0x4b, 0x03, 0x04] },
    { kind: "rar", bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00] },
    { kind: "7z", bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
    { kind: "gzip", bytes: [0x1f, 0x8b, 0x08] },
    { kind: "bzip2", bytes: [0x42, 0x5a, 0x68, 0x39] },
    { kind: "xz", bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
    { kind: "tar", bytes: [], at257: true },
  ];
  for (const [index, entry] of cases.entries()) {
    const content = Buffer.alloc(512);
    Buffer.from(entry.bytes).copy(content, 0);
    if (entry.at257 === true) Buffer.from("ustar").copy(content, 257);
    const archivePath = path.join(root, `kind-${index}.bin`);
    await fs.writeFile(archivePath, content);
    assert.equal(await classifyArchive(archivePath), entry.kind, `magic ${entry.kind}`);
  }
  assert.equal(await classifyArchive(path.join(root, "missing.bin")), "unknown");
});

test("stored entries round-trip, and a directory entry is skipped silently", async () => {
  const root = await makeRoot();
  const content = Buffer.from("the feature, stored");
  const archivePath = await writeArchive(root, "stored.zip", {
    entries: [
      { name: "folder/", externalAttributes: 0x41ed0010 },
      { name: "folder/Movie.mkv", data: content },
    ],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  assert.equal(plan.entries.length, 1);
  assert.deepEqual(plan.refusals, []);
  assert.equal(plan.entries[0]?.relativeName, "folder/Movie.mkv");

  const destination = path.join(root, "out-stored");
  const result = await extractUnpacked(plan, destination, limits());
  assert.deepEqual(result.refusals, []);
  assert.deepEqual(result.extracted, [
    { relativeName: "folder/Movie.mkv", sizeBytes: content.length },
  ]);
  assert.equal(await fs.readFile(path.join(destination, "folder/Movie.mkv"), "utf8"), content.toString());
});

test("deflate entries round-trip", async () => {
  const root = await makeRoot();
  const content = Buffer.from("deflate this subtitle ".repeat(200));
  const archivePath = await writeArchive(root, "deflate.zip", {
    entries: [{ name: "Movie.eng.srt", data: content, method: 8 }],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  assert.equal(plan.entries[0]?.method, 8);
  assert.equal(plan.entries[0]?.compressedSize, deflateRawSync(content).length);

  const destination = path.join(root, "out-deflate");
  const result = await extractUnpacked(plan, destination, limits());
  assert.deepEqual(result.refusals, []);
  assert.deepEqual(result.extracted, [
    { relativeName: "Movie.eng.srt", sizeBytes: content.length },
  ]);
  assert.deepEqual(await fs.readFile(path.join(destination, "Movie.eng.srt")), content);
});

test("an absolute entry name is refused while the good entry still plans", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "absolute.zip", {
    entries: [
      { name: "/etc/passwd", data: Buffer.from("x") },
      { name: "real.txt", data: Buffer.from("kept") },
    ],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  assert.deepEqual(plan.entries.map((entry) => entry.relativeName), ["real.txt"]);
  assert.equal(plan.refusals.length, 1);
  assert.equal(plan.refusals[0]?.code, "archive-entry-unsafe");
  assert.match(plan.refusals[0]?.message ?? "", /absolute/);
});

test("a parent-segment entry name is refused", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "parent.zip", {
    entries: [{ name: "../escape.mkv", data: Buffer.from("x") }],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  assert.deepEqual(plan.entries, []);
  assert.equal(plan.refusals[0]?.code, "archive-entry-unsafe");
  assert.match(plan.refusals[0]?.message ?? "", /\.\./);
});

test("a link entry is refused", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "link.zip", {
    entries: [
      {
        name: "shortcut.mkv",
        data: Buffer.from("/etc/passwd"),
        externalAttributes: (0o120777 << 16) >>> 0,
      },
    ],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  assert.deepEqual(plan.entries, []);
  assert.equal(plan.refusals[0]?.code, "archive-entry-unsafe");
  assert.match(plan.refusals[0]?.message ?? "", /link/);
});

test("the entry-count cap refuses the whole archive", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "count.zip", {
    entries: [
      { name: "a.txt", data: Buffer.from("a") },
      { name: "b.txt", data: Buffer.from("b") },
      { name: "c.txt", data: Buffer.from("c") },
    ],
  });

  const plan = await planUnpack(archivePath, limits({ maxEntries: 2 }));
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-cap");
  assert.match(plan.refusal.message, /3 entries/);
  assert.match(plan.refusal.message, /cap is 2/);
});

test("the total-size cap states the total and the cap", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "total.zip", {
    entries: [
      { name: "a.bin", data: Buffer.alloc(10, 1) },
      { name: "b.bin", data: Buffer.alloc(10, 2) },
    ],
  });

  const plan = await planUnpack(archivePath, limits({ maxTotalBytes: 15 }));
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-cap");
  assert.match(plan.refusal.message, /20 bytes/);
  assert.match(plan.refusal.message, /cap is 15 bytes/);
});

test("the expansion-ratio cap refuses a compressed bomb", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "ratio.zip", {
    entries: [{ name: "zeros.bin", data: Buffer.alloc(4096), method: 8 }],
  });

  const plan = await planUnpack(archivePath, limits({ maxRatio: 2 }));
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-cap");
  assert.match(plan.refusal.message, /expands/);
  assert.match(plan.refusal.message, /cap is 2 times/);
});

test("an encrypted entry is refused as unsupported", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "encrypted.zip", {
    entries: [{ name: "secret.mkv", data: Buffer.from("ciphertext"), flags: 0x0001 }],
  });

  const plan = await planUnpack(archivePath, limits());
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-unsupported");
  assert.match(plan.refusal.message, /encrypted/);
});

test("zip64 markers are refused as unsupported", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "zip64.zip", {
    entries: [{ name: "a.txt", data: Buffer.from("a") }],
    end: { totalEntries: 0xffff },
  });

  const plan = await planUnpack(archivePath, limits());
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-unsupported");
  assert.match(plan.refusal.message, /zip64/);
});

test("a bad CRC is damage and writes nothing", async () => {
  const root = await makeRoot();
  const content = Buffer.from("content the checksum will disagree with");
  const archivePath = await writeArchive(root, "bad-crc.zip", {
    entries: [{ name: "Movie.mkv", data: content, crc: (crcOf(content) ^ 0xffffffff) >>> 0 }],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  const destination = path.join(root, "out-bad-crc");
  const result = await extractUnpacked(plan, destination, limits());
  assert.deepEqual(result.extracted, []);
  assert.equal(result.refusals[0]?.code, "archive-damaged");
  assert.match(result.refusals[0]?.message ?? "", /CRC-32/);
  assert.deepEqual(await fs.readdir(destination), []);
});

test("a non-ZIP archive names its kind in the refusal", async () => {
  const root = await makeRoot();
  const archivePath = path.join(root, "release.rar");
  await fs.writeFile(archivePath, Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, ...Buffer.from("body")]));

  assert.equal(await classifyArchive(archivePath), "rar");
  const plan = await planUnpack(archivePath, limits());
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-unsupported");
  assert.match(plan.refusal.message, /rar/);
});

test("extraction refuses a name that is already taken and keeps the original bytes", async () => {
  const root = await makeRoot();
  const archivePath = await writeArchive(root, "taken.zip", {
    entries: [{ name: "Movie.mkv", data: Buffer.from("new copy") }],
  });

  const plan = zipPlan(await planUnpack(archivePath, limits()));
  const destination = path.join(root, "out-taken");
  const first = await extractUnpacked(plan, destination, limits());
  assert.equal(first.refusals.length, 0);

  const target = path.join(destination, "Movie.mkv");
  await fs.writeFile(target, "original");

  const second = await extractUnpacked(plan, destination, limits());
  assert.deepEqual(second.extracted, []);
  assert.equal(second.refusals[0]?.code, "archive-entry-unsafe");
  assert.match(second.refusals[0]?.message ?? "", /already taken/);
  assert.equal(await fs.readFile(target, "utf8"), "original");
});

test("a forged traversal plan leaves nothing outside the destination", async () => {
  const root = await makeRoot();
  const content = Buffer.from("escape me");
  const archivePath = await writeArchive(root, "traversal.zip", {
    entries: [{ name: "../escaped.txt", data: content }],
  });
  const forgedEntry: PlannedEntry = {
    relativeName: "../escaped.txt",
    method: 0,
    compressedSize: content.length,
    uncompressedSize: content.length,
    crc32: crcOf(content),
  };
  const forged = {
    kind: "zip" as const,
    archivePath,
    entries: [forgedEntry],
    refusals: [],
  };

  const destination = path.join(root, "destination");
  const result = await extractUnpacked(forged, destination, limits());
  assert.deepEqual(result.extracted, []);
  assert.equal(result.refusals[0]?.code, "archive-entry-unsafe");
  assert.deepEqual((await fs.readdir(root)).sort(), ["destination", "traversal.zip"]);
  assert.deepEqual(await fs.readdir(destination), []);
});

test("the space check asks for the whole set plus the margin, and refuses short", () => {
  const entries: PlannedEntry[] = [
    { relativeName: "a.mkv", method: 0, compressedSize: 10, uncompressedSize: 4_000, crc32: 0 },
    { relativeName: "b.mkv", method: 0, compressedSize: 10, uncompressedSize: 6_000, crc32: 0 },
  ];

  const needed = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0);
  assert.equal(unpackSpaceRefusal("/d/x.zip", needed, 10_016, 16), null, "exactly enough with the margin");
  const short = unpackSpaceRefusal("/d/x.zip", needed, 10_000, 16);
  assert.equal(short?.code, "no-space");
  assert.match(String(short?.message), /10000 bytes free/);
  assert.match(String(short?.message), /16 bytes are kept spare/);
  assert.equal(
    unpackSpaceRefusal("/d/x.zip", needed, null, 16),
    null,
    "a filesystem that cannot be asked is not a refusal",
  );
});

test("a full disk is its own refusal code, and any other write failure stays an entry refusal", () => {
  const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });

  assert.equal(writeRefusalFor(full), "no-space");
  assert.equal(writeRefusalFor(denied), "archive-entry-unsafe");
  assert.equal(writeRefusalFor(null), "archive-entry-unsafe");
});

test("a large entry is streamed to disk instead of allocated whole", async () => {
  const root = await makeRoot();
  // Stored, so this is the entry buffer itself rather than zlib's own output:
  // 4 MiB is far past any chunk the extractor should need, and small enough to
  // write in a test.
  const content = Buffer.alloc(4 * 1024 * 1024, 7);
  const archivePath = await writeArchive(root, "large.zip", {
    entries: [{ name: "Movie.mkv", data: content }],
  });

  const used = limits({
    maxEntryBytes: 8 * 1024 * 1024,
    maxTotalBytes: 16 * 1024 * 1024,
  });
  const plan = zipPlan(await planUnpack(archivePath, used));
  assert.equal(plan.entries[0]?.uncompressedSize, content.length);

  const allocated: number[] = [];
  const originalAlloc = Buffer.alloc.bind(Buffer);
  const originalAllocUnsafe = Buffer.allocUnsafe.bind(Buffer);
  Buffer.alloc = function alloc(size: number, fill?: unknown, encoding?: unknown): Buffer {
    allocated.push(size);
    return originalAlloc(size, fill as never, encoding as never);
  } as unknown as typeof Buffer.alloc;
  Buffer.allocUnsafe = function allocUnsafe(size: number): Buffer {
    allocated.push(size);
    return originalAllocUnsafe(size);
  } as unknown as typeof Buffer.allocUnsafe;

  const result = await (async () => {
    try {
      return await extractUnpacked(plan, path.join(root, "out-large"), used);
    } finally {
      Buffer.alloc = originalAlloc;
      Buffer.allocUnsafe = originalAllocUnsafe;
    }
  })();

  assert.deepEqual(result.refusals, []);
  assert.deepEqual(result.extracted, [
    { relativeName: "Movie.mkv", sizeBytes: content.length },
  ]);
  const written = await fs.stat(path.join(root, "out-large", "Movie.mkv"));
  assert.equal(written.size, content.length, "the whole entry reached the file");
  assert.deepEqual(await fs.readFile(path.join(root, "out-large", "Movie.mkv")), content);

  const largest = Math.max(...allocated);
  assert.ok(
    largest < 1024 * 1024,
    `a ${content.length}-byte entry was never held whole; the largest allocation was ${largest} bytes`,
  );
});

test("a deflated entry that inflates past the cap is refused with its partial file removed", async () => {
  const root = await makeRoot();
  const content = Buffer.alloc(512 * 1024, 9);
  const archivePath = await writeArchive(root, "bomb.zip", {
    // The header claims a kilobyte; the deflate stream delivers half a
    // megabyte. The plan can only see the claim, so the cap has to hold as the
    // bytes arrive during extraction.
    entries: [{ name: "bomb.bin", data: content, method: 8, uncompressedSize: 1024 }],
  });

  const planned = zipPlan(
    await planUnpack(
      archivePath,
      limits({ maxEntryBytes: 1_000_000, maxTotalBytes: 2_000_000, maxRatio: 1_000 }),
    ),
  );
  const destination = path.join(root, "out-bomb");
  const extracted = await extractUnpacked(
    planned,
    destination,
    limits({ maxEntryBytes: 128 * 1024, maxTotalBytes: 2_000_000, maxRatio: 1_000 }),
  );

  assert.deepEqual(extracted.extracted, []);
  assert.equal(extracted.refusals[0]?.code, "archive-cap");
  assert.match(extracted.refusals[0]?.message ?? "", /inflates past the 131072-byte per-entry cap/);
  assert.deepEqual(await fs.readdir(destination), [], "the partial file was removed");
});

test("a descriptor that writes short is looped, not trusted", async () => {
  const root = await makeRoot();
  const content = Buffer.alloc(300 * 1024, 5);
  const archivePath = await writeArchive(root, "short-write.zip", {
    entries: [{ name: "Movie.mkv", data: content }],
  });
  const used = limits({ maxEntryBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024 });
  const plan = zipPlan(await planUnpack(archivePath, used));
  const destination = path.join(root, "out-short-write");

  // A real descriptor may take fewer bytes than it is given. The shim makes
  // that the rule, so a single-shot write cannot pass by luck on loopback.
  const probe = await fs.open(archivePath, "r");
  const proto = Object.getPrototypeOf(probe) as {
    write: (
      buffer: Buffer,
      offset?: number,
      length?: number,
      position?: number | null,
    ) => Promise<{ bytesWritten: number; buffer: Buffer }>;
  };
  await probe.close();
  const original = proto.write;
  proto.write = function shortWrite(
    this: unknown,
    buffer: Buffer,
    offset?: number,
    length?: number,
    position?: number | null,
  ) {
    const from = offset ?? 0;
    const want = Math.min(length ?? buffer.length, 4 * 1024);
    return original.call(this, buffer, from, want, position ?? null);
  };
  const result = await (async () => {
    try {
      return await extractUnpacked(plan, destination, used);
    } finally {
      proto.write = original;
    }
  })();

  assert.deepEqual(result.refusals, []);
  const written = await fs.readFile(path.join(destination, "Movie.mkv"));
  assert.equal(written.length, content.length, "every byte of every chunk reached the file");
  assert.deepEqual(written, content);
});

test("a huge claimed central directory is read record by record, not allocated whole", async () => {
  const root = await makeRoot();
  const total = 64 * 1024 * 1024;
  const archivePath = path.join(root, "huge-central.zip");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10); // totalEntries
  end.writeUInt32LE(total - 22, 12); // centralSize
  end.writeUInt32LE(0, 16); // centralOffset
  const handle = await fs.open(archivePath, "w");
  try {
    await handle.truncate(total);
    await handle.write(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 0, 4, 0);
    await handle.write(end, 0, end.length, total - end.length);
  } finally {
    await handle.close();
  }

  const originalAlloc = Buffer.alloc.bind(Buffer);
  let largest = 0;
  Buffer.alloc = function trackedAlloc(size: number, ...rest: unknown[]): Buffer {
    if (typeof size === "number") largest = Math.max(largest, size);
    return (originalAlloc as (...args: unknown[]) => Buffer).call(Buffer, size, ...rest);
  } as typeof Buffer.alloc;
  let plan: UnpackPlan;
  try {
    plan = await planUnpack(archivePath, limits({ maxEntries: 512 }));
  } finally {
    Buffer.alloc = originalAlloc;
  }
  assert.equal(plan.kind, "refused");
  if (plan.kind !== "refused") return;
  assert.equal(plan.refusal.code, "archive-damaged");
  assert.ok(largest < 1024 * 1024, `allocated ${largest} bytes for a 64 MiB claimed directory`);
});
