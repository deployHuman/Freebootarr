import { test } from "node:test";
import assert from "node:assert/strict";

import { checkClient, ClientError } from "../src/clients/index.js";
import { RtorrentClient } from "../src/clients/rtorrent.js";
import { NOOP_LOGGER } from "../src/logs/root.js";

const BASE = "http://127.0.0.1:5000";
const HASH_A = "1".repeat(40);
const HASH_B = "2".repeat(40);

function magnet(hash: string, name: string): string {
  return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name)}`;
}

function hashFor(index: number): string {
  return (index + 1)
    .toString(16)
    .padStart(2, "0")
    .repeat(20);
}

interface Row {
  readonly hash: string;
  readonly name: string;
  readonly active: boolean;
  readonly complete: boolean;
  readonly checking: boolean;
  readonly size: number;
  readonly done: number;
  readonly uploaded: number;
  readonly seeds: number;
  readonly peers: number;
  readonly directory: string;
  readonly label: string;
  readonly message: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** The subset of XML-RPC rTorrent answers with, in the adapter's own shapes. */
function xmlValue(value: unknown): string {
  if (value === null) return "<value><nil/></value>";
  if (typeof value === "string") {
    return `<value><string>${escapeXml(value)}</string></value>`;
  }
  if (typeof value === "boolean") return `<value><boolean>${value ? 1 : 0}</boolean></value>`;
  if (typeof value === "number") return `<value><i8>${value}</i8></value>`;
  if (Array.isArray(value)) {
    return `<value><array><data>${value.map((entry) => xmlValue(entry)).join("")}</data></array></value>`;
  }
  const members = Object.entries(value as Record<string, unknown>)
    .map(([name, entry]) => `<member><name>${escapeXml(name)}</name>${xmlValue(entry)}</member>`)
    .join("");
  return `<value><struct>${members}</struct></value>`;
}

function xmlResponse(value: unknown): Response {
  return new Response(
    `<?xml version="1.0"?><methodResponse><params><param>${xmlValue(value)}</param></params></methodResponse>`,
    { status: 200, headers: { "content-type": "text/xml" } },
  );
}

function xmlFault(message: string): Response {
  const fault = {
    faultCode: 1,
    faultString: message,
  };
  return new Response(
    `<?xml version="1.0"?><methodResponse><fault>${xmlValue(fault)}</fault></methodResponse>`,
    { status: 200, headers: { "content-type": "text/xml" } },
  );
}

function fieldValue(row: Row, field: string): unknown {
  switch (field) {
    case "d.hash=":
      return row.hash;
    case "d.name=":
      return row.name;
    case "d.is_active=":
      return row.active ? 1 : 0;
    case "d.complete=":
      return row.complete ? 1 : 0;
    case "d.is_hash_checking=":
      return row.checking ? 1 : 0;
    case "d.size_bytes=":
      return row.size;
    case "d.bytes_done=":
      return row.done;
    case "d.up.total=":
      return row.uploaded;
    case "d.peers_complete=":
      return row.seeds;
    case "d.peers_connected=":
      return row.peers;
    case "d.directory=":
      return row.directory;
    case "d.custom1=":
      return row.label;
    case "d.message=":
      return row.message;
    default:
      return "";
  }
}

/**
 * An rTorrent-shaped fake at the fetch seam. It answers the XML-RPC the
 * adapter actually sends — including `system.multicall` for one hash — so a
 * wrong method name or field order fails here rather than on a real box.
 */
class FakeRtorrent {
  readonly rows = new Map<string, Row>();
  readonly methods: string[] = [];
  readonly bodies: string[] = [];
  rejectAuth = false;
  unreachable = false;

  seed(partial: Partial<Row> & { hash: string }): string {
    const row: Row = {
      name: partial.hash,
      active: false,
      complete: false,
      checking: false,
      size: 1_000,
      done: 0,
      uploaded: 0,
      seeds: 0,
      peers: 0,
      directory: "/downloads",
      label: "",
      message: "",
      ...partial,
    };
    this.rows.set(row.hash.toUpperCase(), row);
    return row.hash.toUpperCase();
  }

  countCalls(method: string): number {
    return this.methods.filter((name) => name === method).length;
  }

  readonly fetch: typeof fetch = async (_input, init) => {
    if (this.unreachable) throw new TypeError("fetch failed");
    if (this.rejectAuth) return new Response("unauthorized", { status: 401 });

    const body = typeof init?.body === "string" ? init.body : "";
    this.bodies.push(body);
    const method = /<methodName>([^<]+)<\/methodName>/.exec(body)?.[1] ?? "";
    const strings = [...body.matchAll(/<string>([^<]*)<\/string>/g)].map((match) =>
      decodeXml(match[1] ?? ""),
    );
    this.methods.push(method);

    switch (method) {
      case "system.listMethods":
        return xmlResponse([
          "system.listMethods",
          "system.multicall",
          "d.multicall2",
          "d.hash",
          "d.name",
          "d.erase",
          "load.start",
        ]);

      case "d.multicall2": {
        const fields = strings.filter((value) => value.startsWith("d."));
        const rows = [...this.rows.values()].map((row) =>
          fields.map((field) => fieldValue(row, field)),
        );
        return xmlResponse(rows);
      }

      case "system.multicall": {
        const fields = strings.filter((value) => value.endsWith("="));
        const hash = strings.find((value) => /^[0-9a-f]{40}$/i.test(value))?.toUpperCase() ?? "";
        const row = this.rows.get(hash);
        // A hash the daemon does not hold faults every call in the set; the
        // adapter reads that as absence.
        if (row === undefined) return xmlResponse(fields.map(() => []));
        return xmlResponse(fields.map((field) => [fieldValue(row, field)]));
      }

      case "load.start": {
        const link = strings.find((value) => value.startsWith("magnet:")) ?? "";
        if (link.length === 0) {
          // A URL add has no hash until the daemon fetches the metainfo. This
          // fake names the new row in the next listing, which is what the
          // adapter's before/after diff identifies.
          this.seed({ hash: HASH_B, name: "release.torrent", active: true });
          return xmlResponse(0);
        }
        const hash = /urn:btih:([0-9a-f]{40})/i.exec(link)?.[1]?.toUpperCase() ?? "";
        if (hash.length === 0) return xmlFault("no hash in the link");
        if (!this.rows.has(hash)) {
          const name = new URL(link).searchParams.get("dn") ?? hash;
          this.seed({ hash, name, active: true });
        }
        return xmlResponse(0);
      }

      case "load.raw_start": {
        if (!this.rows.has(HASH_B)) {
          this.seed({ hash: HASH_B, name: "payload", active: true });
        }
        return xmlResponse(0);
      }

      case "d.erase": {
        const hash = strings.find((value) => /^[0-9a-f]{40}$/i.test(value))?.toUpperCase() ?? "";
        this.rows.delete(hash);
        return xmlResponse(0);
      }

      case "d.directory.set": {
        const hash = strings[0]?.toUpperCase() ?? "";
        const row = this.rows.get(hash);
        if (row !== undefined && strings[1] !== undefined) {
          this.rows.set(hash, { ...row, directory: strings[1] });
        }
        return xmlResponse(0);
      }

      case "d.custom1.set": {
        const hash = strings[0]?.toUpperCase() ?? "";
        const row = this.rows.get(hash);
        if (row !== undefined && strings[1] !== undefined) {
          this.rows.set(hash, { ...row, label: strings[1] });
        }
        return xmlResponse(0);
      }

      default:
        return xmlFault(`unknown method ${method}`);
    }
  };
}

function clientFor(
  fake: FakeRtorrent,
  options: Partial<ConstructorParameters<typeof RtorrentClient>[0]> = {},
): RtorrentClient {
  return new RtorrentClient({
    baseUrl: BASE,
    fetch: fake.fetch,
    logger: NOOP_LOGGER,
    ...options,
  });
}

test("list derives every state from the rTorrent flags", async () => {
  const fake = new FakeRtorrent();
  const rows: readonly { partial: Partial<Row>; state: string; detail: string }[] = [
    {
      partial: { checking: true, active: false, complete: false, done: 250 },
      state: "queued",
      detail: "hashing",
    },
    {
      partial: { active: true, complete: true },
      state: "finished",
      detail: "seeding",
    },
    {
      partial: { active: true, complete: false },
      state: "downloading",
      detail: "downloading",
    },
    {
      partial: { active: false, complete: false, message: "Error: tracker unreachable" },
      state: "failed",
      detail: "Error: tracker unreachable",
    },
    {
      partial: { active: false, complete: true },
      state: "finished",
      detail: "stopped, complete",
    },
    {
      partial: { active: false, complete: false },
      state: "paused",
      detail: "stopped",
    },
    {
      // A tracker warning on a stopped torrent is not a failure; reading it as
      // one would re-download a good release.
      partial: { active: false, complete: false, message: "Tracker: warning" },
      state: "paused",
      detail: "Tracker: warning",
    },
    {
      // Activity outranks a stale error message.
      partial: { active: true, complete: false, message: "Error: transient" },
      state: "downloading",
      detail: "Error: transient",
    },
  ];

  rows.forEach((entry, index) => {
    fake.seed({ hash: hashFor(index), name: `case-${index}`, ...entry.partial });
  });

  const items = await clientFor(fake).list();
  assert.equal(items.length, rows.length);

  const byName = new Map(items.map((item) => [item.name, item]));
  rows.forEach((entry, index) => {
    const item = byName.get(`case-${index}`);
    assert.ok(item !== undefined, `case-${index} was dropped from the listing`);
    assert.equal(item.state, entry.state, `case-${index}`);
    assert.equal(item.detail, entry.detail, `case-${index} detail`);
  });
});

test("progress, ratio and counts come from bytes and peers", async () => {
  const fake = new FakeRtorrent();
  fake.seed({
    hash: HASH_A,
    name: "alpha",
    active: true,
    complete: false,
    size: 2_000,
    done: 500,
    uploaded: 1_000,
    seeds: 6,
    peers: 9,
    label: "tv",
  });

  const item = await clientFor(fake).get(HASH_A);
  assert.ok(item !== null);
  assert.equal(item.progress, 0.25);
  assert.equal(item.bytesLeft, 1_500);
  assert.equal(item.ratio, 0.5);
  assert.equal(item.seeds, 6);
  assert.equal(item.peers, 9);
  assert.equal(item.savePath, "/downloads");
  assert.equal(item.category, "tv", "d.custom1 is the category");
  assert.deepEqual(item.tags, ["tv"]);
});

test("get reads one torrent by hash and returns null when it is absent", async () => {
  const fake = new FakeRtorrent();
  fake.seed({ hash: HASH_A, name: "alpha", active: true });

  const client = clientFor(fake);
  const item = await client.get(HASH_A);
  assert.ok(item !== null);
  assert.equal(item.id, HASH_A);
  assert.equal(item.name, "alpha");

  assert.equal(await client.get(HASH_B), null);
  assert.equal(await client.get("not-a-hash"), null);
});

test("a refused proxy credential is an auth error", async () => {
  const fake = new FakeRtorrent();
  fake.rejectAuth = true;

  await assert.rejects(
    () => clientFor(fake).test(),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "auth");
      return true;
    },
  );
});

test("an unreachable daemon is unavailable, not an empty list", async () => {
  const fake = new FakeRtorrent();
  fake.unreachable = true;

  await assert.rejects(
    () => clientFor(fake).list(),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unavailable");
      return true;
    },
  );
});

test("add is idempotent by info hash and reports the duplicate", async () => {
  const fake = new FakeRtorrent();
  const client = clientFor(fake);
  const link = magnet(HASH_A, "alpha");

  const first = await client.add({ link });
  assert.deepEqual(first, { id: HASH_A, duplicate: false });
  assert.equal(fake.rows.size, 1);

  // A magnet carries its identity before it is sent, so the adapter can
  // refuse a second load instead of asking rTorrent to hold two.
  const second = await client.add({ link });
  assert.deepEqual(second, { id: HASH_A, duplicate: true });
  assert.equal(fake.rows.size, 1, "a second add created a second torrent");
  assert.equal(fake.countCalls("load.start"), 1);
});

test("a URL add with a category is labelled once the daemon names it", async () => {
  const fake = new FakeRtorrent();
  const client = clientFor(fake);

  const result = await client.add({
    link: "https://tracker.test/release.torrent",
    category: "movies",
  });

  assert.deepEqual(result, { id: HASH_B, duplicate: false });
  assert.equal(fake.countCalls("load.start"), 1, "the grab is sent, not refused");
  assert.equal(fake.countCalls("d.custom1.set"), 1, "the label is written after the row exists");
  assert.equal(fake.rows.get(HASH_B)?.label, "movies");
});

test("remove is idempotent and never erases a hash the daemon lacks", async () => {
  const fake = new FakeRtorrent();
  fake.seed({ hash: HASH_A, name: "alpha" });
  const client = clientFor(fake);

  await client.remove(HASH_A);
  assert.equal(await client.get(HASH_A), null);

  // `d.erase` faults on a hash the daemon does not hold, so the adapter must
  // not ask twice.
  await client.remove(HASH_A);
  assert.equal(fake.countCalls("d.erase"), 1);

  await client.remove("not-a-hash");
  assert.equal(fake.countCalls("d.erase"), 1);
});

test("RtorrentClient passes the download-client conformance kit", async () => {
  const fake = new FakeRtorrent();
  const violations = await checkClient(clientFor(fake), {
    link: magnet(HASH_A, "conformance"),
    missingId: HASH_B,
  });
  assert.deepEqual(violations, []);
  // The kit is only meaningful if it actually drove the add and remove paths.
  assert.equal(fake.countCalls("load.start"), 1);
  assert.equal(fake.countCalls("d.erase"), 1);
});

test("add uploads a payload as XML-RPC base64 through load.raw_start", async () => {
  const fake = new FakeRtorrent();
  const client = clientFor(fake);
  const bytes = new TextEncoder().encode("d8:announce4:teste");

  const result = await client.add({
    link: "https://private.example.test/download/1.torrent",
    payload: {
      bytes,
      filename: "1.torrent",
      contentType: "application/x-bittorrent",
    },
    category: "movies",
  });

  assert.deepEqual(result, { id: HASH_B, duplicate: false });
  assert.equal(fake.countCalls("load.raw_start"), 1);
  assert.equal(fake.countCalls("load.start"), 0);
  const body = fake.bodies.find((entry) => entry.includes("load.raw_start")) ?? "";
  assert.ok(body.includes(`<base64>${Buffer.from(bytes).toString("base64")}</base64>`));
  assert.equal(fake.rows.get(HASH_B)?.label, "movies");
});

test("a canonical media category is sent to its sub-folder of the configured root", async () => {
  const fake = new FakeRtorrent();
  const client = clientFor(fake, { savePath: "/downloads" });
  await client.add({ link: magnet(HASH_A, "film"), category: "movies" });

  assert.equal(fake.rows.get(HASH_A.toUpperCase())?.directory, "/downloads/movies");
  assert.equal(fake.rows.get(HASH_A.toUpperCase())?.label, "movies");
});

test("a custom category keeps the configured root and an explicit path wins", async () => {
  const fake = new FakeRtorrent();
  const client = clientFor(fake, { savePath: "/downloads" });
  await client.add({ link: magnet(HASH_A, "custom"), category: "custom" });
  assert.equal(fake.rows.get(HASH_A.toUpperCase())?.directory, "/downloads");

  await client.add({
    link: magnet(HASH_B, "exact"),
    category: "music",
    savePath: "/exact",
  });
  assert.equal(fake.rows.get(HASH_B.toUpperCase())?.directory, "/exact");
});

test("with no configured root rTorrent sets no destination of its own", async () => {
  const fake = new FakeRtorrent();
  const client = clientFor(fake);
  await client.add({ link: magnet(HASH_A, "video"), category: "tv" });

  assert.equal(fake.countCalls("d.directory.set"), 0);
  assert.equal(fake.rows.get(HASH_A.toUpperCase())?.directory, "/downloads");
});
