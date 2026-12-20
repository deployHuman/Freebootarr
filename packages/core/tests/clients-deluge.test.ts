import { test } from "node:test";
import assert from "node:assert/strict";

import { checkClient, ClientError } from "../src/clients/index.js";
import { DelugeClient } from "../src/clients/deluge.js";
import { NOOP_LOGGER } from "../src/logs/root.js";

const BASE = "http://127.0.0.1:8112";
const PASSWORD = "deluge";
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
  readonly name: string;
  readonly state: string;
  /** Deluge reports a percentage, not a fraction. */
  readonly progress: number;
  readonly total_size: number | null;
  readonly total_done: number | null;
  readonly num_seeds: number;
  readonly num_peers: number;
  readonly ratio: number;
  readonly save_path: string;
  readonly label: string;
  readonly message: string;
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * A Deluge-shaped fake at the fetch seam. It models the two facts the adapter
 * exists for: a real session cookie, and a daemon that reports a lost session
 * as a fault inside a 200 rather than as HTTP 401.
 */
class FakeDeluge {
  readonly rows = new Map<string, Row>();
  readonly methods: string[] = [];
  readonly addParams: unknown[][] = [];
  readonly magnetCalls: unknown[][] = [];
  downloadLocation = "/downloads";
  unreachable = false;
  refuseLogin = false;
  cookie = "_session_id=deluge-session";
  private sequence = 0;

  seed(hash: string, partial: Partial<Row> = {}): string {
    const row: Row = {
      name: hash,
      state: "Queued",
      progress: 0,
      total_size: 1_000,
      total_done: 0,
      num_seeds: 0,
      num_peers: 0,
      ratio: 0,
      save_path: "/downloads",
      label: "",
      message: "",
      ...partial,
    };
    this.rows.set(hash, row);
    return hash;
  }

  countCalls(method: string): number {
    return this.methods.filter((name) => name === method).length;
  }

  readonly fetch: typeof fetch = async (_input, init) => {
    if (this.unreachable) throw new TypeError("fetch failed");
    const body = typeof init?.body === "string" ? init.body : "{}";
    const request = JSON.parse(body) as {
      method?: string;
      params?: unknown[];
      id?: number;
    };
    const method = request.method ?? "";
    const params = request.params ?? [];
    this.methods.push(method);

    if (method === "auth.login") {
      const accepted = !this.refuseLogin && params[0] === PASSWORD;
      // A refused login answers `false` and sets no cookie at all.
      return jsonResponse(
        { result: accepted, id: request.id },
        accepted ? { "set-cookie": `${this.cookie}; HttpOnly; Path=/` } : {},
      );
    }

    const headers = new Headers(init?.headers);
    if (headers.get("cookie") !== this.cookie) {
      return jsonResponse({
        result: null,
        error: { message: "Not authenticated", code: 1 },
        id: request.id,
      });
    }

    switch (method) {
      case "core.get_session_state":
        return jsonResponse({ result: [...this.rows.keys()], id: request.id });

      case "core.get_config":
        return jsonResponse({
          result: { download_location: this.downloadLocation },
          id: request.id,
        });

      case "core.get_torrents_status": {
        const filter = (params[0] ?? {}) as { id?: unknown };
        const ids = Array.isArray(filter.id) ? filter.id.map(String) : null;
        const statuses: Record<string, Row> = {};
        for (const [hash, row] of this.rows) {
          if (ids === null || ids.includes(hash)) statuses[hash] = row;
        }
        return jsonResponse({ result: statuses, id: request.id });
      }

      case "core.add_torrent_magnet": {
        this.magnetCalls.push(params);
        const link = typeof params[0] === "string" ? params[0] : "";
        const hash = /urn:btih:([0-9a-f]{40})/i.exec(link)?.[1]?.toLowerCase() ?? "";
        if (!this.rows.has(hash)) {
          const name = new URL(link).searchParams.get("dn") ?? hash;
          this.seed(hash, { name });
        }
        return jsonResponse({ result: hash, id: request.id });
      }

      case "core.add_torrent_url": {
        this.sequence += 1;
        const hash = this.sequence.toString(16).padStart(2, "0").repeat(20);
        this.seed(hash, { name: typeof params[0] === "string" ? params[0] : hash });
        return jsonResponse({ result: hash, id: request.id });
      }

      case "core.add_torrent_file": {
        this.addParams.push(params);
        this.sequence += 1;
        const hash = this.sequence.toString(16).padStart(2, "0").repeat(20);
        this.seed(hash, { name: typeof params[0] === "string" ? params[0] : hash });
        return jsonResponse({ result: hash, id: request.id });
      }

      case "core.remove_torrent": {
        const hash = typeof params[0] === "string" ? params[0] : "";
        this.rows.delete(hash);
        return jsonResponse({ result: true, id: request.id });
      }

      default:
        return jsonResponse({
          result: null,
          error: { message: `Unknown method ${method}`, code: 1 },
          id: request.id,
        });
    }
  };
}

function clientFor(
  fake: FakeDeluge,
  options: Partial<ConstructorParameters<typeof DelugeClient>[0]> = {},
): DelugeClient {
  return new DelugeClient({
    baseUrl: BASE,
    password: PASSWORD,
    fetch: fake.fetch,
    logger: NOOP_LOGGER,
    ...options,
  });
}

test("list maps every Deluge state word to the canonical five", async () => {
  const fake = new FakeDeluge();
  const cases: readonly { word: string; state: string }[] = [
    { word: "Queued", state: "queued" },
    { word: "Allocating", state: "queued" },
    { word: "Checking", state: "queued" },
    { word: "Down", state: "downloading" },
    { word: "Downloading", state: "downloading" },
    { word: "Up", state: "finished" },
    { word: "Seeding", state: "finished" },
    { word: "Paused", state: "paused" },
    { word: "Error", state: "failed" },
    // Whole but still being relocated: not importable yet.
    { word: "Moving", state: "downloading" },
    { word: "Wibble", state: "failed" },
  ];

  cases.forEach((entry, index) => {
    fake.seed(hashFor(index), {
      name: `case-${index}`,
      state: entry.word,
      progress: entry.word === "Seeding" || entry.word === "Up" ? 100 : 40,
      total_done: entry.word === "Seeding" || entry.word === "Up" ? 1_000 : 400,
    });
  });

  const items = await clientFor(fake).list();
  assert.equal(items.length, cases.length);

  const byName = new Map(items.map((item) => [item.name, item]));
  cases.forEach((entry, index) => {
    const item = byName.get(`case-${index}`);
    assert.ok(item !== undefined, `case-${index} was dropped from the listing`);
    assert.equal(item.state, entry.state, entry.word);
    // The client's own word is always visible, so a lossy mapping can be
    // diagnosed without a second call.
    assert.equal(item.detail, entry.word);
  });
});

test("progress is a percentage in Deluge and a fraction on the port", async () => {
  const fake = new FakeDeluge();
  fake.seed(HASH_A, { name: "alpha", state: "Downloading", progress: 42, total_done: 420 });
  const item = await clientFor(fake).get(HASH_A);

  assert.ok(item !== null);
  assert.equal(item.progress, 0.42);
  assert.equal(item.bytesLeft, 580);
});

test("get reads one torrent by hash and returns null when it is absent", async () => {
  const fake = new FakeDeluge();
  fake.seed(HASH_A, {
    name: "alpha",
    state: "Seeding",
    progress: 100,
    total_done: 1_000,
    num_seeds: 4,
    num_peers: 2,
    ratio: 1.5,
    label: "tv",
  });

  const client = clientFor(fake);
  const item = await client.get(HASH_A);
  assert.ok(item !== null);
  assert.equal(item.id, HASH_A);
  assert.equal(item.name, "alpha");
  assert.equal(item.state, "finished");
  assert.equal(item.seeds, 4);
  assert.equal(item.peers, 2);
  assert.equal(item.ratio, 1.5);
  assert.equal(item.category, "tv", "the Label plugin's label is the category");
  assert.deepEqual(item.tags, ["tv"]);

  assert.equal(await client.get(HASH_B), null);
  assert.equal(await client.get("not-a-hash"), null);
});

test("a refused password is an auth error", async () => {
  const fake = new FakeDeluge();
  fake.refuseLogin = true;

  await assert.rejects(
    () => clientFor(fake).test(),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "auth");
      return true;
    },
  );
});

test("an unreachable daemon is unavailable, not an empty session", async () => {
  const fake = new FakeDeluge();
  fake.unreachable = true;

  await assert.rejects(
    () => clientFor(fake).test(),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unavailable");
      return true;
    },
  );
});

test("add is idempotent by info hash and reports the duplicate", async () => {
  const fake = new FakeDeluge();
  const client = clientFor(fake);
  const link = magnet(HASH_A, "alpha");

  const first = await client.add({ link });
  assert.deepEqual(first, { id: HASH_A, duplicate: false });
  assert.equal(fake.rows.size, 1);

  const second = await client.add({ link });
  assert.deepEqual(second, { id: HASH_A, duplicate: true });
  assert.equal(fake.rows.size, 1, "a second add created a second torrent");
});

test("remove is idempotent and settles absence before asking the daemon", async () => {
  const fake = new FakeDeluge();
  fake.seed(HASH_A, { name: "alpha" });
  const client = clientFor(fake);

  await client.remove(HASH_A);
  assert.equal(await client.get(HASH_A), null);

  // Deluge faults for a hash it no longer holds, so the adapter must not ask
  // twice.
  await client.remove(HASH_A);
  assert.equal(fake.countCalls("core.remove_torrent"), 1);

  await client.remove("not-a-hash");
  assert.equal(fake.countCalls("core.remove_torrent"), 1);
});

test("DelugeClient passes the download-client conformance kit", async () => {
  const fake = new FakeDeluge();
  const violations = await checkClient(clientFor(fake), {
    link: magnet(HASH_A, "conformance"),
    missingId: HASH_B,
  });
  assert.deepEqual(violations, []);
  // The kit is only meaningful if it actually drove the add and remove paths.
  assert.equal(fake.countCalls("core.add_torrent_magnet"), 2);
  assert.equal(fake.countCalls("core.remove_torrent"), 1);
});

test("add uploads torrent bytes through core.add_torrent_file", async () => {
  const fake = new FakeDeluge();
  const client = clientFor(fake);
  const bytes = new TextEncoder().encode("d8:announce4:teste");

  const added = await client.add({
    link: "https://private.example.test/download/1.torrent",
    payload: {
      bytes,
      filename: "1.torrent",
      contentType: "application/x-bittorrent",
    },
    category: "movies",
  });

  assert.equal(added.duplicate, false);
  assert.equal(fake.countCalls("core.add_torrent_file"), 1);
  assert.equal(fake.countCalls("core.add_torrent_url"), 0);
  const params = fake.addParams[0];
  assert.equal(params?.[0], "1.torrent");
  assert.equal(params?.[1], Buffer.from(bytes).toString("base64"));
  assert.equal((params?.[2] as Record<string, unknown>)?.["label"], "movies");
});

test("a canonical media category is sent to its sub-folder of the configured root", async () => {
  const fake = new FakeDeluge();
  const client = clientFor(fake, { savePath: "/downloads" });
  await client.add({ link: magnet(HASH_A, "film"), category: "movies" });

  const options = fake.magnetCalls.at(-1)?.[1] as Record<string, unknown>;
  assert.equal(options["download_location"], "/downloads/movies");
  assert.equal(options["label"], "movies");
});

test("without a configured path Deluge's own download_location is the base", async () => {
  const fake = new FakeDeluge();
  fake.downloadLocation = "/srv/downloads";
  const client = clientFor(fake);
  await client.add({ link: magnet(HASH_A, "album"), category: "music" });

  const options = fake.magnetCalls.at(-1)?.[1] as Record<string, unknown>;
  assert.equal(options["download_location"], "/srv/downloads/music");
  assert.equal(fake.countCalls("core.get_config"), 1);
});

test("a custom category keeps the configured path and an explicit path wins", async () => {
  const fake = new FakeDeluge();
  const client = clientFor(fake, { savePath: "/downloads" });
  await client.add({ link: magnet(HASH_A, "custom"), category: "custom" });
  assert.equal(
    (fake.magnetCalls.at(-1)?.[1] as Record<string, unknown>)["download_location"],
    "/downloads",
  );

  await client.add({
    link: magnet(HASH_B, "exact"),
    category: "movies",
    savePath: "/exact",
  });
  assert.equal(
    (fake.magnetCalls.at(-1)?.[1] as Record<string, unknown>)["download_location"],
    "/exact",
  );
});
