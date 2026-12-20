import { test } from "node:test";
import assert from "node:assert/strict";

import { checkClient, ClientError } from "../src/clients/index.js";
import { Aria2Client } from "../src/clients/aria2.js";
import { NOOP_LOGGER } from "../src/logs/root.js";

const BASE = "http://127.0.0.1:6800";
const SECRET = "s3cret";
const HASH_A = "1".repeat(40);
const HASH_B = "2".repeat(40);

function magnet(hash: string, name: string): string {
  return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name)}`;
}

function gidFor(index: number): string {
  return (index + 1).toString(16).padStart(16, "0");
}

/** aria2 sends every number as a string; the fixture keeps it that way. */
interface Row {
  readonly gid: string;
  readonly status: string;
  readonly totalLength: string;
  readonly completedLength: string;
  readonly uploadLength: string;
  readonly numSeeders: string;
  readonly connections: string;
  readonly dir: string;
  readonly infoHash: string;
  readonly files: readonly {
    path: string;
    length: string;
    completedLength: string;
    uris: readonly { uri: string; status: string }[];
  }[];
  readonly bittorrent?: { info: { name: string } };
  readonly errorMessage?: string;
}

const KNOWN_STATES = new Set(["active", "waiting", "paused", "error", "complete", "removed"]);

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", ...(body as object) }), {
    headers: { "content-type": "application/json" },
  });
}

function fault(id: unknown, code: number, message: string): Response {
  return jsonResponse({ id, error: { code, message } });
}

function reply(id: unknown, result: unknown): Response {
  return jsonResponse({ id, result });
}

/**
 * An aria2-shaped fake at the fetch seam. It checks the token position, keeps
 * the three lists separate, and moves a removed download through `removed` so
 * the adapter's stop-then-clear sequence is the thing under test.
 */
class FakeAria2 {
  readonly rows = new Map<string, Row>();
  readonly methods: string[] = [];
  readonly addTorrentArgs: unknown[][] = [];
  /** The `token:<secret>` every call must carry; null accepts anything. */
  expectedToken: string | null = `token:${SECRET}`;
  globalDir = "/downloads";
  unreachable = false;
  private sequence = 0;

  seed(partial: Partial<Row> & { gid: string }): string {
    const row: Row = {
      status: "waiting",
      totalLength: "1000",
      completedLength: "0",
      uploadLength: "0",
      numSeeders: "0",
      connections: "0",
      dir: "/downloads",
      infoHash: "",
      files: [],
      ...partial,
    };
    this.rows.set(row.gid, row);
    return row.gid;
  }

  countCalls(method: string): number {
    return this.methods.filter((name) => name === method).length;
  }

  readonly fetch: typeof fetch = async (_input, init) => {
    if (this.unreachable) throw new TypeError("fetch failed");
    const body = typeof init?.body === "string" ? init.body : "{}";
    const request = JSON.parse(body) as {
      id?: unknown;
      method?: string;
      params?: unknown[];
    };
    const method = request.method ?? "";
    const params = request.params ?? [];
    this.methods.push(method);

    const token = typeof params[0] === "string" && params[0].startsWith("token:") ? params[0] : null;
    if (this.expectedToken !== null && token !== this.expectedToken) {
      // A wrong secret is a fault inside HTTP 200, not a 401.
      return fault(request.id, 1, "Unauthorized");
    }
    const args = token === null ? params : params.slice(1);

    switch (method) {
      case "aria2.getVersion":
        return reply(request.id, { version: "1.37.0", enabledFeatures: ["BitTorrent"] });

      case "aria2.getGlobalOption":
        return reply(request.id, { dir: this.globalDir });

      case "aria2.tellActive":
        return reply(
          request.id,
          [...this.rows.values()].filter(
            (row) => row.status === "active" || !KNOWN_STATES.has(row.status),
          ),
        );

      case "aria2.tellWaiting":
        return reply(
          request.id,
          [...this.rows.values()].filter(
            (row) => row.status === "waiting" || row.status === "paused",
          ),
        );

      case "aria2.tellStopped":
        return reply(
          request.id,
          [...this.rows.values()].filter(
            (row) => row.status === "complete" || row.status === "error" || row.status === "removed",
          ),
        );

      case "aria2.tellStatus": {
        const gid = typeof args[0] === "string" ? args[0] : "";
        const row = this.rows.get(gid);
        if (row === undefined) return fault(request.id, 3, `GID ${gid} is not found`);
        return reply(request.id, row);
      }

      case "aria2.addUri": {
        const uris = Array.isArray(args[0]) ? (args[0] as unknown[]).map(String) : [];
        const options = (args[1] ?? {}) as Record<string, string>;
        const link = uris[0] ?? "";
        this.sequence += 1;
        const gid = this.sequence.toString(16).padStart(16, "0");
        const hash = /urn:btih:([0-9a-f]{40})/i.exec(link)?.[1]?.toLowerCase() ?? "";
        const name =
          hash.length > 0
            ? (new URL(link).searchParams.get("dn") ?? gid)
            : decodeURIComponent(link.split("/").pop() ?? gid);
        const dir = options["dir"] ?? "/downloads";
        this.seed({
          gid,
          status: options["pause"] === "true" ? "paused" : "waiting",
          dir,
          infoHash: hash,
          files: [
            {
              path: `${dir}/${name}`,
              length: "0",
              completedLength: "0",
              uris: [{ uri: link, status: "used" }],
            },
          ],
          ...(hash.length > 0 ? { bittorrent: { info: { name } } } : {}),
        });
        return reply(request.id, gid);
      }

      case "aria2.addTorrent": {
        this.addTorrentArgs.push(args);
        this.sequence += 1;
        const gid = this.sequence.toString(16).padStart(16, "0");
        const options = (args[2] ?? {}) as Record<string, string>;
        this.seed({
          gid,
          status: options["pause"] === "true" ? "paused" : "waiting",
          dir: options["dir"] ?? "/downloads",
          files: [],
        });
        return reply(request.id, gid);
      }

      case "aria2.remove": {
        const gid = typeof args[0] === "string" ? args[0] : "";
        const row = this.rows.get(gid);
        if (row === undefined || !["active", "waiting", "paused"].includes(row.status)) {
          return fault(request.id, 1, `Could not remove download ${gid}`);
        }
        this.rows.set(gid, { ...row, status: "removed" });
        return reply(request.id, gid);
      }

      case "aria2.removeDownloadResult": {
        const gid = typeof args[0] === "string" ? args[0] : "";
        const row = this.rows.get(gid);
        if (row === undefined || !["complete", "error", "removed"].includes(row.status)) {
          return fault(request.id, 1, `Could not remove download result of ${gid}`);
        }
        this.rows.delete(gid);
        return reply(request.id, "OK");
      }

      default:
        return fault(request.id, 1, `unknown method ${method}`);
    }
  };
}

function clientFor(
  fake: FakeAria2,
  options: Partial<ConstructorParameters<typeof Aria2Client>[0]> = {},
): Aria2Client {
  return new Aria2Client({
    baseUrl: BASE,
    secret: SECRET,
    fetch: fake.fetch,
    logger: NOOP_LOGGER,
    ...options,
  });
}

test("list merges active, waiting and stopped and maps every state", async () => {
  const fake = new FakeAria2();
  const cases: readonly {
    status: string;
    state: string;
    detail: string;
    completed: string;
    error?: string;
  }[] = [
    { status: "active", state: "downloading", detail: "active", completed: "250" },
    { status: "waiting", state: "queued", detail: "waiting", completed: "0" },
    { status: "paused", state: "paused", detail: "paused", completed: "400" },
    { status: "complete", state: "finished", detail: "complete", completed: "1000" },
    {
      status: "error",
      state: "failed",
      detail: "error: Connection refused",
      completed: "0",
      error: "Connection refused",
    },
    // Lossy on purpose: the port has no `removed`, and `finished` would make a
    // partial payload importable.
    { status: "removed", state: "failed", detail: "removed", completed: "600" },
    { status: "wibble", state: "failed", detail: "wibble", completed: "100" },
  ];

  cases.forEach((entry, index) => {
    fake.seed({
      gid: gidFor(index),
      status: entry.status,
      totalLength: "1000",
      completedLength: entry.completed,
      ...(entry.error === undefined ? {} : { errorMessage: entry.error }),
      files: [
        {
          path: `/downloads/case-${index}/file.bin`,
          length: "1000",
          completedLength: entry.completed,
          uris: [],
        },
      ],
      bittorrent: { info: { name: `case-${index}` } },
    });
  });

  const items = await clientFor(fake).list();
  assert.equal(items.length, cases.length, "a download was dropped from the merged lists");

  const byName = new Map(items.map((item) => [item.name, item]));
  cases.forEach((entry, index) => {
    const item = byName.get(`case-${index}`);
    assert.ok(item !== undefined, `case-${index} was dropped`);
    assert.equal(item.id, gidFor(index));
    assert.equal(item.state, entry.state, entry.status);
    assert.equal(item.detail, entry.detail, `${entry.status} detail`);
  });

  assert.equal(byName.get("case-0")?.progress, 0.25);
  // A finished download with no declared length is whole, not zero.
  const emptyTotal = fake.seed({
    gid: gidFor(cases.length),
    status: "complete",
    totalLength: "0",
    completedLength: "0",
    bittorrent: { info: { name: "empty-total" } },
  });
  const after = await clientFor(fake).list();
  assert.equal(after.find((item) => item.id === emptyTotal)?.progress, 1);
});

test("get returns one download and null when the GID is unknown", async () => {
  const fake = new FakeAria2();
  fake.seed({
    gid: gidFor(0),
    status: "active",
    totalLength: "2000",
    completedLength: "500",
    uploadLength: "1000",
    numSeeders: "6",
    connections: "9",
    infoHash: HASH_A,
    files: [
      {
        path: "/downloads/alpha/one.mkv",
        length: "2000",
        completedLength: "500",
        uris: [{ uri: magnet(HASH_A, "alpha"), status: "used" }],
      },
    ],
    bittorrent: { info: { name: "alpha" } },
  });

  const client = clientFor(fake);
  const item = await client.get(gidFor(0));
  assert.ok(item !== null);
  assert.equal(item.id, gidFor(0));
  assert.equal(item.name, "alpha");
  assert.equal(item.state, "downloading");
  assert.equal(item.progress, 0.25);
  assert.equal(item.bytesLeft, 1_500);
  assert.equal(item.ratio, 0.5);
  assert.equal(item.seeds, 6);
  assert.equal(item.peers, 9);
  assert.equal(item.savePath, "/downloads");
  assert.deepEqual(item.tags, []);
  // File names are relative to the download root, as the port requires.
  assert.deepEqual(item.files, [{ name: "alpha/one.mkv", sizeBytes: 2_000, progress: 0.25 }]);

  assert.equal(await client.get(gidFor(9)), null);
  assert.equal(await client.get(""), null);
});

test("a wrong RPC secret is an auth error although HTTP answered 200", async () => {
  const fake = new FakeAria2();
  fake.expectedToken = "token:right";

  await assert.rejects(
    () => clientFor(fake, { secret: "wrong" }).test(),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "auth");
      return true;
    },
  );
});

test("an unreachable daemon is unavailable, not an empty list", async () => {
  const fake = new FakeAria2();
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

test("add is idempotent by info hash and by URI", async () => {
  const fake = new FakeAria2();
  const client = clientFor(fake);
  const link = magnet(HASH_A, "alpha");

  const first = await client.add({ link });
  assert.equal(first.duplicate, false);
  assert.equal(fake.rows.size, 1);

  const second = await client.add({ link });
  assert.deepEqual(second, { id: first.id, duplicate: true });
  assert.equal(fake.rows.size, 1, "a second add created a second download");
  assert.equal(fake.countCalls("aria2.addUri"), 1);

  // A URL carries no hash before it is sent, so the URI it was added by is the
  // only identity the second add can compare.
  const url = "https://indexer.test/releases/alpha.torrent";
  const urlFirst = await client.add({ link: url });
  const urlSecond = await client.add({ link: url });
  assert.equal(urlFirst.duplicate, false);
  assert.deepEqual(urlSecond, { id: urlFirst.id, duplicate: true });
  assert.equal(fake.rows.size, 2);
});

test("add refuses a link aria2 cannot fetch and plants neither category nor tags", async () => {
  const fake = new FakeAria2();
  const client = clientFor(fake);

  await assert.rejects(
    () => client.add({ link: "file:///downloads/alpha.torrent" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unsupported");
      return true;
    },
  );

  const added = await client.add({
    link: magnet(HASH_A, "alpha"),
    category: "tv",
    tags: ["freebootarr"],
  });
  assert.equal(added.duplicate, false);
  // aria2 has no field for either, and the listing says so rather than
  // inventing a label the client will never report back.
  const item = await client.get(added.id);
  assert.deepEqual(item?.tags, []);
});

test("remove stops a live download, clears its result, and is idempotent", async () => {
  const fake = new FakeAria2();
  fake.seed({ gid: gidFor(0), status: "active", totalLength: "1000", completedLength: "400" });
  const client = clientFor(fake);

  await client.remove(gidFor(0));
  assert.equal(fake.countCalls("aria2.remove"), 1);
  assert.equal(fake.countCalls("aria2.removeDownloadResult"), 1);
  assert.equal(await client.get(gidFor(0)), null);

  await client.remove(gidFor(0));
  assert.equal(fake.countCalls("aria2.remove"), 1);
  assert.equal(fake.countCalls("aria2.removeDownloadResult"), 1);
});

test("remove clears a finished download without asking aria2 to stop it", async () => {
  const fake = new FakeAria2();
  fake.seed({ gid: gidFor(0), status: "complete", totalLength: "1000", completedLength: "1000" });
  const client = clientFor(fake);

  await client.remove(gidFor(0));
  assert.equal(fake.countCalls("aria2.remove"), 0);
  assert.equal(fake.countCalls("aria2.removeDownloadResult"), 1);
  assert.equal(await client.get(gidFor(0)), null);
});

test("removing data is refused before anything is touched", async () => {
  const fake = new FakeAria2();
  fake.seed({ gid: gidFor(0), status: "active" });

  await assert.rejects(
    () => clientFor(fake).remove(gidFor(0), { deleteFiles: true }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unsupported");
      return true;
    },
  );
  assert.equal(fake.countCalls("aria2.remove"), 0);
  assert.notEqual(await clientFor(fake).get(gidFor(0)), null);
});

test("Aria2Client passes the download-client conformance kit", async () => {
  const fake = new FakeAria2();
  const violations = await checkClient(clientFor(fake), {
    link: magnet(HASH_A, "conformance"),
    missingId: HASH_B,
  });
  assert.deepEqual(violations, []);
  // The kit is only meaningful if it actually drove the add and remove paths.
  assert.equal(fake.countCalls("aria2.addUri"), 1);
  assert.equal(fake.countCalls("aria2.remove"), 1);
  assert.equal(fake.countCalls("aria2.removeDownloadResult"), 1);
});

test("add uploads a payload with aria2.addTorrent instead of addUri", async () => {
  const fake = new FakeAria2();
  const client = clientFor(fake);
  const bytes = new TextEncoder().encode("d8:announce4:teste");

  const added = await client.add({
    link: "https://private.example.test/download/1.torrent",
    payload: {
      bytes,
      filename: "1.torrent",
      contentType: "application/x-bittorrent",
    },
  });

  assert.equal(added.duplicate, false);
  assert.equal(fake.countCalls("aria2.addTorrent"), 1);
  assert.equal(fake.countCalls("aria2.addUri"), 0);
  assert.equal(fake.addTorrentArgs[0]?.[0], Buffer.from(bytes).toString("base64"));
});

test("a canonical media category is sent to its sub-folder of the configured root", async () => {
  const fake = new FakeAria2();
  const client = clientFor(fake, { savePath: "/downloads" });
  const added = await client.add({ link: magnet(HASH_A, "film"), category: "movies" });

  assert.equal((await client.get(added.id))?.savePath, "/downloads/movies");
  assert.equal(fake.countCalls("aria2.getGlobalOption"), 0);
});

test("without a configured root aria2's global dir is the base", async () => {
  const fake = new FakeAria2();
  fake.globalDir = "/srv/downloads";
  const client = clientFor(fake);
  const added = await client.add({ link: magnet(HASH_A, "album"), category: "music" });

  assert.equal((await client.get(added.id))?.savePath, "/srv/downloads/music");
  assert.equal(fake.countCalls("aria2.getGlobalOption"), 1);
});

test("a custom category keeps the configured root and an explicit path wins", async () => {
  const fake = new FakeAria2();
  const client = clientFor(fake, { savePath: "/downloads" });
  const custom = await client.add({ link: magnet(HASH_A, "custom"), category: "custom" });
  assert.equal((await client.get(custom.id))?.savePath, "/downloads");

  const exact = await client.add({
    link: magnet(HASH_B, "exact"),
    category: "tv",
    savePath: "/exact",
  });
  assert.equal((await client.get(exact.id))?.savePath, "/exact");
});
