import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { checkClient, ClientError } from "../src/clients/index.js";
import { TransmissionClient } from "../src/clients/transmission.js";
import { NOOP_LOGGER } from "../src/logs/root.js";

const BASE = "http://127.0.0.1:9091";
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

/** Transmission's own status numbers, named so a fixture reads as a fact. */
const STOPPED = 0;
const CHECK_WAIT = 1;
const CHECKING = 2;
const DOWNLOAD_WAIT = 3;
const DOWNLOADING = 4;
const SEED_WAIT = 5;
const SEEDING = 6;

interface Row {
  readonly hash: string;
  readonly name: string;
  readonly status: number;
  readonly percentDone: number;
  readonly totalSize: number;
  readonly leftUntilDone: number;
  readonly uploadRatio: number;
  readonly peersConnected: number;
  readonly peersSendingToUs: number;
  readonly downloadDir: string;
  readonly errorString: string;
  readonly labels: readonly string[];
}

function wire(row: Row, withLabels: boolean): Record<string, unknown> {
  return {
    hashString: row.hash,
    name: row.name,
    status: row.status,
    percentDone: row.percentDone,
    totalSize: row.totalSize,
    leftUntilDone: row.leftUntilDone,
    uploadRatio: row.uploadRatio,
    peersConnected: row.peersConnected,
    peersSendingToUs: row.peersSendingToUs,
    downloadDir: row.downloadDir,
    errorString: row.errorString,
    ...(withLabels ? { labels: [...row.labels] } : {}),
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * A Transmission-shaped fake at the fetch seam. It performs the 409 session
 * handshake, because the adapter's one retry is part of the contract under
 * test: a fake that ignored the header would pass a broken adapter.
 */
class FakeTransmission {
  readonly rows = new Map<string, Row>();
  readonly methods: string[] = [];
  readonly addArgs: Record<string, unknown>[] = [];
  rejectAuth = false;
  unreachable = false;
  rpcVersion = 17;
  sessionDownloadDir = "/downloads";
  sessionId = "transmission-session-1";

  seed(partial: Partial<Row> & { hash: string }): string {
    const row: Row = {
      name: partial.hash,
      status: STOPPED,
      percentDone: 0,
      totalSize: 1_000,
      leftUntilDone: 1_000,
      uploadRatio: 0,
      peersConnected: 0,
      peersSendingToUs: 0,
      downloadDir: "/downloads",
      errorString: "",
      labels: [],
      ...partial,
    };
    this.rows.set(row.hash, row);
    return row.hash;
  }

  countCalls(method: string): number {
    return this.methods.filter((name) => name === method).length;
  }

  readonly fetch: typeof fetch = async (_input, init) => {
    if (this.unreachable) throw new TypeError("fetch failed");
    const headers = new Headers(init?.headers);
    if (this.rejectAuth) return new Response("unauthorized", { status: 401 });

    // Transmission answers an unrecognised session with 409 and the id to use;
    // a client that does not echo it is refused forever.
    if (headers.get("x-transmission-session-id") !== this.sessionId) {
      return new Response("conflict", {
        status: 409,
        headers: { "x-transmission-session-id": this.sessionId },
      });
    }

    const body = typeof init?.body === "string" ? init.body : "{}";
    const request = JSON.parse(body) as {
      method?: string;
      arguments?: Record<string, unknown>;
    };
    const method = request.method ?? "";
    const args = request.arguments ?? {};
    this.methods.push(method);

    switch (method) {
      case "session-get":
        return jsonResponse({
          result: "success",
          arguments: {
            "rpc-version": this.rpcVersion,
            "download-dir": this.sessionDownloadDir,
          },
        });

      case "torrent-get": {
        const ids = Array.isArray(args["ids"]) ? (args["ids"] as unknown[]) : null;
        const fields = Array.isArray(args["fields"]) ? (args["fields"] as string[]) : [];
        const rows = [...this.rows.values()].filter(
          (row) =>
            ids === null || ids.some((id) => String(id).toLowerCase() === row.hash),
        );
        return jsonResponse({
          result: "success",
          arguments: { torrents: rows.map((row) => wire(row, fields.includes("labels"))) },
        });
      }

      case "torrent-add": {
        this.addArgs.push(args);
        const metainfo = typeof args["metainfo"] === "string" ? args["metainfo"] : null;
        const filename = args["filename"];
        const link = typeof filename === "string" ? filename : "";
        const hash =
          metainfo !== null
            ? createHash("sha1").update(metainfo).digest("hex")
            : /urn:btih:([0-9a-f]{40})/i.exec(link)?.[1]?.toLowerCase() ?? "";
        const existing = this.rows.get(hash);
        if (existing !== undefined) {
          return jsonResponse({
            result: "success",
            arguments: { "torrent-duplicate": wire(existing, true) },
          });
        }
        const name = metainfo !== null ? "payload" : new URL(link).searchParams.get("dn") ?? hash;
        this.seed({ hash, name });
        const added = this.rows.get(hash);
        return jsonResponse({
          result: "success",
          arguments: { "torrent-added": wire(added as Row, true) },
        });
      }

      case "torrent-remove": {
        const ids = Array.isArray(args["ids"]) ? (args["ids"] as unknown[]) : [];
        for (const id of ids) this.rows.delete(String(id).toLowerCase());
        return jsonResponse({ result: "success", arguments: {} });
      }

      case "torrent-set": {
        const ids = Array.isArray(args["ids"]) ? (args["ids"] as unknown[]) : [];
        const labels = Array.isArray(args["labels"])
          ? (args["labels"] as unknown[]).map((label) => String(label))
          : null;
        if (labels !== null) {
          for (const row of this.rows.values()) {
            if (ids.some((id) => String(id).toLowerCase() === row.hash)) {
              this.rows.set(row.hash, { ...row, labels });
            }
          }
        }
        return jsonResponse({ result: "success", arguments: {} });
      }

      default:
        return jsonResponse({ result: "no such method", arguments: {} });
    }
  };
}

function clientFor(
  fake: FakeTransmission,
  options: Partial<ConstructorParameters<typeof TransmissionClient>[0]> = {},
): TransmissionClient {
  return new TransmissionClient({
    baseUrl: BASE,
    fetch: fake.fetch,
    logger: NOOP_LOGGER,
    ...options,
  });
}

test("list maps every Transmission status to the canonical five", async () => {
  const fake = new FakeTransmission();
  const cases: readonly {
    status: number;
    progress: number;
    state: string;
    detail: string;
  }[] = [
    { status: STOPPED, progress: 0.4, state: "paused", detail: "stopped" },
    { status: STOPPED, progress: 1, state: "finished", detail: "stopped" },
    { status: CHECK_WAIT, progress: 0, state: "queued", detail: "check-wait" },
    { status: CHECKING, progress: 0, state: "queued", detail: "checking" },
    { status: DOWNLOAD_WAIT, progress: 0, state: "queued", detail: "download-wait" },
    { status: DOWNLOADING, progress: 0.35, state: "downloading", detail: "downloading" },
    { status: SEED_WAIT, progress: 1, state: "finished", detail: "seed-wait" },
    { status: SEEDING, progress: 1, state: "finished", detail: "seeding" },
    { status: 99, progress: 0.5, state: "failed", detail: "status 99" },
  ];

  const names = new Map<string, string>();
  cases.forEach((entry, index) => {
    const hash = hashFor(index);
    const name = `case-${index}`;
    names.set(name, hash);
    fake.seed({
      hash,
      name,
      status: entry.status,
      percentDone: entry.progress,
      leftUntilDone: Math.round(1_000 * (1 - entry.progress)),
    });
  });

  const items = await clientFor(fake).list();
  assert.equal(items.length, cases.length);

  const byName = new Map(items.map((item) => [item.name, item]));
  cases.forEach((entry, index) => {
    const item = byName.get(`case-${index}`);
    assert.ok(item !== undefined, `case-${index} was dropped from the listing`);
    assert.equal(item.state, entry.state, `status ${entry.status}`);
    assert.equal(item.detail, entry.detail, `status ${entry.status} detail`);
    assert.equal(item.id, names.get(`case-${index}`));
    assert.equal(item.progress, entry.progress);
  });
});

test("get reads one torrent by hash and returns null when it is absent", async () => {
  const fake = new FakeTransmission();
  fake.seed({
    hash: HASH_A,
    name: "alpha",
    status: DOWNLOADING,
    percentDone: 0.5,
    leftUntilDone: 500,
    peersSendingToUs: 3,
    peersConnected: 7,
    uploadRatio: 0.25,
    labels: ["tv"],
  });

  const client = clientFor(fake);
  const item = await client.get(HASH_A);
  assert.ok(item !== null);
  assert.equal(item.id, HASH_A);
  assert.equal(item.name, "alpha");
  assert.equal(item.state, "downloading");
  assert.equal(item.progress, 0.5);
  assert.equal(item.seeds, 3);
  assert.equal(item.peers, 7);
  assert.equal(item.ratio, 0.25);
  assert.equal(item.savePath, "/downloads");
  assert.deepEqual(item.tags, ["tv"]);

  assert.equal(await client.get(HASH_B), null);
  // An id that cannot name one torrent is never forwarded; `ids: []` would.
  assert.equal(await client.get("not-a-hash"), null);
});

test("a refused credential is an auth error", async () => {
  const fake = new FakeTransmission();
  fake.rejectAuth = true;
  const client = clientFor(fake, { username: "admin", password: "secret" });

  await assert.rejects(
    () => client.test(),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "auth");
      return true;
    },
  );
});

test("an unreachable client is unavailable, not empty", async () => {
  const fake = new FakeTransmission();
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
  const fake = new FakeTransmission();
  const client = clientFor(fake);
  const link = magnet(HASH_A, "alpha");

  const first = await client.add({ link });
  assert.deepEqual(first, { id: HASH_A, duplicate: false });
  assert.equal(fake.rows.size, 1);

  const second = await client.add({ link });
  assert.deepEqual(second, { id: HASH_A, duplicate: true });
  assert.equal(fake.rows.size, 1, "a second add created a second torrent");
  assert.equal(fake.countCalls("torrent-add"), 2);

  // The client itself refuses to hold two rows for one hash; the adapter must
  // report that refusal as the duplicate it is.
  fake.rows.set(HASH_A, { ...(fake.rows.get(HASH_A) as Row), status: SEEDING });
  const third = await client.add({ link });
  assert.equal(third.duplicate, true);
  assert.equal(third.id, HASH_A);
});

test("remove is idempotent and never forwards an empty id set", async () => {
  const fake = new FakeTransmission();
  fake.seed({ hash: HASH_A, name: "alpha" });
  const client = clientFor(fake);

  await client.remove(HASH_A);
  assert.equal(await client.get(HASH_A), null);

  // A second removal resolves: Transmission answers success for an unknown
  // hash, so the adapter needs no presence check before sending it.
  await client.remove(HASH_A);

  // An id that cannot name one torrent is never forwarded: `ids: []` would
  // delete every torrent the client holds.
  const forwarded = fake.countCalls("torrent-remove");
  await client.remove("not-a-hash");
  assert.equal(fake.countCalls("torrent-remove"), forwarded);
});

test("TransmissionClient passes the download-client conformance kit", async () => {
  const fake = new FakeTransmission();
  const violations = await checkClient(clientFor(fake), {
    link: magnet(HASH_A, "conformance"),
    missingId: HASH_B,
  });
  assert.deepEqual(violations, []);
  // The kit is only meaningful if it actually drove the add and remove paths.
  assert.equal(fake.countCalls("torrent-add"), 2);
  assert.equal(fake.countCalls("torrent-remove"), 2);
});

test("add uploads a payload as base64 metainfo instead of a URL", async () => {
  const fake = new FakeTransmission();
  const client = clientFor(fake);
  const bytes = new TextEncoder().encode("d8:announce4:teste");

  const added = await client.add({
    link: "https://private.example.test/download/1.torrent",
    payload: {
      bytes,
      filename: "1.torrent",
      contentType: "application/x-bittorrent",
    },
    name: "Payload release",
  });

  assert.equal(added.duplicate, false);
  assert.equal(fake.rows.get(added.id)?.name, "payload");
  const args = fake.addArgs[0];
  assert.equal(args?.["filename"], undefined);
  assert.equal(args?.["metainfo"], Buffer.from(bytes).toString("base64"));
});

test("a canonical media category is sent to its sub-folder of the configured directory", async () => {
  const fake = new FakeTransmission();
  const client = clientFor(fake, { downloadDir: "/downloads" });
  await client.add({ link: magnet(HASH_A, "series"), category: "tv" });

  assert.equal(fake.addArgs.at(-1)?.["download-dir"], "/downloads/tv");
});

test("without a configured directory Transmission's session download-dir is the base", async () => {
  const fake = new FakeTransmission();
  fake.sessionDownloadDir = "/srv/downloads";
  const client = clientFor(fake);
  await client.add({ link: magnet(HASH_A, "film"), category: "movies" });

  assert.equal(fake.addArgs.at(-1)?.["download-dir"], "/srv/downloads/movies");
});

test("a custom category keeps the configured directory and an explicit path wins", async () => {
  const fake = new FakeTransmission();
  const client = clientFor(fake, { downloadDir: "/downloads" });
  await client.add({ link: magnet(HASH_A, "custom"), category: "custom" });
  assert.equal(fake.addArgs.at(-1)?.["download-dir"], "/downloads");

  await client.add({
    link: magnet(HASH_B, "exact"),
    category: "music",
    savePath: "/exact",
  });
  assert.equal(fake.addArgs.at(-1)?.["download-dir"], "/exact");
});

test("removeTags keeps the remaining labels and is a no-op before 4.0", async () => {
  const fake = new FakeTransmission();
  const marker = "freebootarr-13a180aa-874d-44b9-a301-d944a48a8c27";
  const hash = fake.seed({ hash: HASH_A, name: "alpha", labels: ["tv", marker, "4k"] });
  const client = clientFor(fake);

  await client.removeTags(hash, [marker]);
  assert.deepEqual(fake.rows.get(hash)?.labels, ["tv", "4k"]);

  const older = new FakeTransmission();
  older.rpcVersion = 16;
  const olderHash = older.seed({ hash: HASH_A, name: "alpha", labels: [] });
  await clientFor(older).removeTags(olderHash, [marker]);
  assert.equal(older.countCalls("torrent-set"), 0);
});
