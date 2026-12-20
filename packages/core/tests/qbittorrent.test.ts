import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";

import { ClientError, checkClient } from "../src/clients/index.js";
import { CONFIG } from "../src/config/index.js";
import { QbittorrentClient } from "../src/clients/qbittorrent.js";

interface FakeFile {
  name: string;
  size: number;
  progress?: number;
}

interface FakeTorrent {
  hash: string;
  name: string;
  state: string;
  progress: number;
  size?: number;
  total_size?: number;
  amount_left?: number;
  num_seeds?: number;
  num_leechs?: number;
  ratio?: number;
  save_path?: string;
  content_path?: string;
  infohash_v1?: string;
  infohash_v2?: string;
  files?: FakeFile[];
  category?: string;
  tags?: string;
}

function magnetHash(link: string): string | null {
  try {
    const url = new URL(link);
    for (const xt of url.searchParams.getAll("xt")) {
      if (xt.toLowerCase().startsWith("urn:btih:")) {
        return xt.slice("urn:btih:".length).toLowerCase();
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * A qBittorrent-shaped server: the routes, the cookie session and the Referer
 * rule the real one enforces, with counters so a test can prove how many
 * requests an adapter made.
 */
class FakeQbittorrent {
  readonly username = "admin";
  readonly password = "correct-horse-battery-staple";

  loginHits = 0;
  versionHits = 0;
  infoHits = 0;
  filesHits = 0;
  addHits = 0;
  deleteHits = 0;
  /** Requests refused because the Referer did not match Host. */
  foreignHits = 0;

  /** Set to "Fails." to model an older client refusing the link in the body. */
  addResponse: "Ok." | "Fails." = "Ok.";
  /** Refuses every authenticated call, as if the account were disabled. */
  rejectApi = false;
  /** When set, the torrent list answers 429 with this Retry-After value. */
  retryAfter: string | null = null;

  lastAdd: URLSearchParams | null = null;
  lastPayload: { filename: string; bytes: Buffer } | null = null;
  /** The categories the client holds, name to save path ("" = the default path). */
  readonly categories = new Map<string, string>([["tv", ""], ["Movies", "/downloads/Movies"]]);
  categoryHits = 0;
  preferencesHits = 0;
  readonly createCategoryForms: URLSearchParams[] = [];
  readonly editCategoryForms: URLSearchParams[] = [];
  readonly setCategoryForms: URLSearchParams[] = [];
  readonly removeTagsForms: URLSearchParams[] = [];
  /** A status other than 200 models a client whose category list is unreadable. */
  categoriesStatus: number | null = null;

  get createCategoryHits(): readonly string[] {
    return this.createCategoryForms.map((form) => form.get("category") ?? "");
  }

  private session: string | null = null;
  private server: http.Server | null = null;
  private port = 0;
  private readonly torrents = new Map<string, FakeTorrent>();

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    const server = http.createServer((request, response) => {
      void this.handle(request, response);
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    this.port = (server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    this.server = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }

  seed(torrent: FakeTorrent): void {
    this.torrents.set(torrent.hash, torrent);
  }

  hasTorrent(hash: string): boolean {
    return this.find(hash) !== undefined;
  }

  /** Drops the session without telling the client, as a restart would. */
  expireSession(): void {
    this.session = null;
  }

  private find(hash: string): FakeTorrent | undefined {
    const wanted = hash.toLowerCase();
    for (const torrent of this.torrents.values()) {
      if (
        torrent.hash.toLowerCase() === wanted ||
        torrent.infohash_v1?.toLowerCase() === wanted ||
        torrent.infohash_v2?.toLowerCase() === wanted
      ) {
        return torrent;
      }
    }
    return undefined;
  }

  private async handle(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const raw = await readBody(request);
    const body = raw.toString("utf8");
    const route = `${request.method ?? "GET"} ${url.pathname}`;

    if (request.headers.referer !== this.origin) {
      this.foreignHits += 1;
      send(response, 403, "Forbidden");
      return;
    }

    if (route === "POST /api/v2/auth/login") {
      this.loginHits += 1;
      const form = new URLSearchParams(body);
      if (
        form.get("username") !== this.username ||
        form.get("password") !== this.password
      ) {
        send(response, 200, "Fails.");
        return;
      }
      this.session = randomUUID();
      send(response, 200, "Ok.", { "set-cookie": `SID=${this.session}; path=/; HttpOnly` });
      return;
    }

    const cookie = parseCookies(request.headers.cookie).get("SID") ?? null;
    if (this.session === null || cookie !== this.session) {
      send(response, 403, "Forbidden");
      return;
    }
    if (this.rejectApi) {
      send(response, 403, "Forbidden");
      return;
    }

    switch (route) {
      case "GET /api/v2/app/version":
        this.versionHits += 1;
        send(response, 200, "v5.0.0");
        return;

      case "GET /api/v2/torrents/categories": {
        this.categoryHits += 1;
        if (this.categoriesStatus !== null) {
          send(response, this.categoriesStatus, "Refused");
          return;
        }
        const body = Object.fromEntries(
          [...this.categories].map(([name, savePath]) => [name, { name, savePath }]),
        );
        send(response, 200, JSON.stringify(body));
        return;
      }

      case "GET /api/v2/app/preferences":
        this.preferencesHits += 1;
        send(response, 200, JSON.stringify({ save_path: "/downloads", queueing_enabled: true }));
        return;

      case "POST /api/v2/torrents/createCategory": {
        const form = new URLSearchParams(body);
        const name = form.get("category") ?? "";
        this.createCategoryForms.push(form);
        if (name.length > 0) this.categories.set(name, form.get("savePath") ?? "");
        send(response, 200, "");
        return;
      }

      case "POST /api/v2/torrents/editCategory": {
        const form = new URLSearchParams(body);
        const name = form.get("category") ?? "";
        this.editCategoryForms.push(form);
        if (name.length > 0) this.categories.set(name, form.get("savePath") ?? "");
        send(response, 200, "");
        return;
      }

      case "POST /api/v2/torrents/setCategory": {
        const form = new URLSearchParams(body);
        this.setCategoryForms.push(form);
        const target = this.find(form.get("hashes") ?? "");
        if (target !== undefined) target.category = form.get("category") ?? "";
        send(response, 200, "");
        return;
      }

      case "POST /api/v2/torrents/removeTags": {
        const form = new URLSearchParams(body);
        this.removeTagsForms.push(form);
        const target = this.find(form.get("hashes") ?? "");
        const removed = new Set(
          (form.get("tags") ?? "").split(",").map((tag) => tag.trim()).filter((tag) => tag.length > 0),
        );
        if (target !== undefined) {
          target.tags = (target.tags ?? "")
            .split(",")
            .map((tag) => tag.trim())
            .filter((tag) => tag.length > 0 && !removed.has(tag))
            .join(",");
        }
        send(response, 200, "");
        return;
      }

      case "GET /api/v2/torrents/info":
        this.infoHits += 1;
        if (this.retryAfter !== null) {
          send(response, 429, "Too Many Requests", { "retry-after": this.retryAfter });
          return;
        }
        send(response, 200, JSON.stringify([...this.torrents.values()]));
        return;

      case "GET /api/v2/torrents/files": {
        this.filesHits += 1;
        const torrent = this.find(url.searchParams.get("hash") ?? "");
        if (torrent === undefined) {
          send(response, 404, "Not Found");
          return;
        }
        send(response, 200, JSON.stringify(torrent.files ?? []));
        return;
      }

      case "POST /api/v2/torrents/add": {
        this.addHits += 1;
        const boundary = multipartBoundary(request.headers["content-type"] ?? "");
        const parsed = boundary === null ? null : parseMultipart(raw, boundary);
        const form = parsed?.fields ?? new URLSearchParams(body);
        this.lastAdd = form;
        this.lastPayload = parsed?.file ?? null;
        if (this.addResponse === "Fails.") {
          send(response, 200, "Fails.");
          return;
        }
        const link = form.get("urls") ?? "";
        const hash = magnetHash(link) ?? randomUUID().replace(/-/g, "").padEnd(40, "0");
        const paused = form.get("paused") === "true";
        this.torrents.set(hash, {
          hash,
          name: parsed?.file?.filename.replace(/\.torrent$/i, "") ?? hash,
          state: paused ? "stoppedDL" : "queuedDL",
          progress: 0,
          size: 0,
          amount_left: 0,
        });
        send(response, 200, "Ok.");
        return;
      }

      case "POST /api/v2/torrents/delete": {
        this.deleteHits += 1;
        const form = new URLSearchParams(body);
        // Like the real endpoint, only the id the client itself reports is
        // honoured; an alias such as a v2 info hash matches nothing.
        for (const hash of (form.get("hashes") ?? "").split("|")) {
          this.torrents.delete(hash.toLowerCase());
        }
        send(response, 200, "");
        return;
      }

      default:
        send(response, 404, "Not Found");
    }
  }
}

function send(
  response: http.ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
  response.end(body);
}

async function readBody(request: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

function multipartBoundary(contentType: string): string | null {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const value = match?.[1] ?? match?.[2]?.trim();
  return value === undefined || value.length === 0 ? null : value;
}

/** Enough of a multipart reader for the one text field and one file this test sends. */
function parseMultipart(
  raw: Buffer,
  boundary: string,
): { fields: URLSearchParams; file: { filename: string; bytes: Buffer } | null } {
  const fields = new URLSearchParams();
  let file: { filename: string; bytes: Buffer } | null = null;
  const text = raw.toString("latin1");
  for (const part of text.split(`--${boundary}`).slice(1, -1)) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) continue;
    const headers = part.slice(0, headerEnd);
    let content = part.slice(headerEnd + 4);
    if (content.endsWith("\r\n")) content = content.slice(0, -2);
    const name = /name="([^"]+)"/.exec(headers)?.[1];
    if (name === undefined) continue;
    const filename = /filename="([^"]+)"/.exec(headers)?.[1];
    if (filename === undefined) fields.set(name, content);
    else file = { filename, bytes: Buffer.from(content, "latin1") };
  }
  return { fields, file };
}

function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

async function withFake(run: (fake: FakeQbittorrent) => Promise<void>): Promise<void> {
  const fake = new FakeQbittorrent();
  await fake.start();
  try {
    await run(fake);
  } finally {
    await fake.stop();
  }
}

function clientFor(fake: FakeQbittorrent, overrides: Partial<ConstructorParameters<typeof QbittorrentClient>[0]> = {}): QbittorrentClient {
  return new QbittorrentClient({
    baseUrl: fake.origin,
    username: fake.username,
    password: fake.password,
    ...overrides,
  });
}

function torrent(hashIndex: number, patch: Partial<FakeTorrent> & { state: string; progress: number }): FakeTorrent {
  return {
    hash: hashIndex.toString(16).padStart(40, "0"),
    name: `torrent-${hashIndex}`,
    ...patch,
  };
}

test("the adapter reports no conformance violations", async () => {
  await withFake(async (fake) => {
    const violations = await checkClient(clientFor(fake));
    assert.deepEqual(violations, []);
    // The fake refuses any request whose Referer does not match its Host.
    assert.equal(fake.foreignHits, 0);
  });
});

test("one login is reused across calls", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    assert.deepEqual(await client.list(), []);
    assert.deepEqual(await client.list(), []);
    assert.equal(fake.loginHits, 1);
    assert.equal(fake.infoHits, 2);
  });
});

test("setCategory files a torrent under the client's spelling and creates a missing category", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    const ebenezer = torrent(1, { state: "uploading", progress: 1, category: "tv" });
    const other = torrent(2, { state: "uploading", progress: 1, category: "tv" });
    fake.seed(ebenezer);
    fake.seed(other);

    await client.setCategory(ebenezer.hash, "movies");
    assert.equal(fake.setCategoryForms[0]?.get("hashes"), ebenezer.hash);
    assert.equal(fake.setCategoryForms[0]?.get("category"), "Movies", "reuses the client's spelling");
    assert.equal((await client.get(ebenezer.hash))?.category, "Movies");

    await client.setCategory(other.hash, "freebootarr");
    assert.equal((await client.get(other.hash))?.category, "freebootarr");
    assert.equal(fake.categories.get("freebootarr"), "/downloads/freebootarr");

    await assert.rejects(
      client.setCategory("not-a-hash", "tv"),
      (error: unknown) => ClientError.is(error) && error.kind === "rejected",
    );
  });
});

test("a 403 mid-session re-logs in exactly once and the call succeeds", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    await client.test();
    assert.equal(fake.loginHits, 1);

    fake.expireSession();
    fake.seed(torrent(1, { state: "downloading", progress: 0.2, size: 100, amount_left: 80 }));

    const items = await client.list();
    assert.equal(items.length, 1);
    assert.equal(fake.loginHits, 2);
  });
});

test("a client that never accepts the session is asked to log in only once more", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    await client.test();
    assert.equal(fake.loginHits, 1);

    fake.rejectApi = true;
    await assert.rejects(
      () => client.list(),
      (error: unknown) => ClientError.is(error) && error.kind === "auth",
    );
    assert.equal(fake.loginHits, 2, "one retry, not a login loop");
  });
});

test("every qBittorrent state maps onto the canonical five", async () => {
  await withFake(async (fake) => {
    const cases: ReadonlyArray<{ state: string; progress: number; expect: string }> = [
      { state: "queuedDL", progress: 0, expect: "queued" },
      { state: "queuedUP", progress: 1, expect: "queued" },
      { state: "metaDL", progress: 0, expect: "queued" },
      { state: "forcedMetaDL", progress: 0, expect: "queued" },
      { state: "checkingDL", progress: 0.3, expect: "queued" },
      { state: "checkingUP", progress: 1, expect: "queued" },
      { state: "checkingResumeData", progress: 0.3, expect: "queued" },
      { state: "allocating", progress: 0, expect: "queued" },
      { state: "downloading", progress: 0.4, expect: "downloading" },
      { state: "forcedDL", progress: 0.4, expect: "downloading" },
      { state: "stalledDL", progress: 0.4, expect: "downloading" },
      // A seeding word below 100% is still transferring data.
      { state: "uploading", progress: 0.4, expect: "downloading" },
      { state: "forcedUP", progress: 0.4, expect: "downloading" },
      { state: "stalledUP", progress: 0.4, expect: "downloading" },
      // 100% is the import signal, so the upload states become finished.
      { state: "uploading", progress: 1, expect: "finished" },
      { state: "forcedUP", progress: 1, expect: "finished" },
      { state: "stalledUP", progress: 1, expect: "finished" },
      { state: "pausedUP", progress: 1, expect: "finished" },
      { state: "stoppedUP", progress: 1, expect: "finished" },
      { state: "pausedDL", progress: 0.4, expect: "paused" },
      { state: "pausedUP", progress: 0.4, expect: "paused" },
      { state: "stoppedDL", progress: 0.4, expect: "paused" },
      { state: "stoppedUP", progress: 0.4, expect: "paused" },
      { state: "error", progress: 0.4, expect: "failed" },
      { state: "missingFiles", progress: 1, expect: "failed" },
      { state: "someFutureState", progress: 0.9, expect: "failed" },
    ];

    const hashes = new Map<number, string>();
    cases.forEach((entry, index) => {
      const seeded = torrent(index, { state: entry.state, progress: entry.progress });
      fake.seed(seeded);
      hashes.set(index, seeded.hash);
    });

    const listed = await clientFor(fake).list();
    const byHash = new Map(listed.map((item) => [item.id, item]));
    assert.equal(listed.length, cases.length);

    cases.forEach((entry, index) => {
      const hash = hashes.get(index);
      assert.ok(hash !== undefined);
      const item = byHash.get(hash);
      assert.ok(item !== undefined, `missing ${entry.state} at ${entry.progress}`);
      assert.equal(item.state, entry.expect, `${entry.state} at ${entry.progress}`);
      assert.equal(item.detail, entry.state, "detail is the client's own word");
    });

    // The one requirement a table cannot state: an unknown word is a failure
    // and never a guess at "downloading".
    const unknown = byHash.get(hashes.get(cases.length - 1) ?? "");
    assert.ok(unknown !== undefined);
    assert.equal(unknown.state, "failed");
    assert.equal(unknown.detail, "someFutureState");
  });
});

test("progress, sizes, peers and paths are translated, and progress is clamped", async () => {
  await withFake(async (fake) => {
    const seeded = torrent(1, {
      state: "downloading",
      progress: 0.25,
      size: 4_000,
      amount_left: 3_000,
      num_seeds: 7,
      num_leechs: 3,
      ratio: 0.5,
      save_path: "/downloads/tv",
      content_path: "/downloads/tv/Show",
    });
    fake.seed(seeded);
    // An out-of-range progress must not break the port's 0..1 contract.
    const overflowing = torrent(2, { state: "downloading", progress: 1.7 });
    fake.seed(overflowing);

    const byHash = new Map((await clientFor(fake).list()).map((item) => [item.id, item]));
    const item = byHash.get(seeded.hash);
    assert.ok(item !== undefined);
    assert.equal(item.progress, 0.25);
    assert.equal(item.sizeBytes, 4_000);
    assert.equal(item.bytesLeft, 3_000);
    assert.equal(item.seeds, 7);
    assert.equal(item.peers, 3);
    assert.equal(item.ratio, 0.5);
    assert.equal(item.savePath, "/downloads/tv");
    assert.equal(item.contentPath, "/downloads/tv/Show");
    assert.equal(byHash.get(overflowing.hash)?.progress, 1);
  });
});

test("files are fetched only for a finished torrent, and only then", async () => {
  await withFake(async (fake) => {
    const downloading = torrent(1, { state: "downloading", progress: 0.5 });
    const finished = torrent(2, {
      state: "uploading",
      progress: 1,
      files: [
        { name: "Show/Episode 1.mkv", size: 1_024 },
        { name: "Show/Episode 2.mkv", size: 2_048, progress: 0.5 },
      ],
    });
    fake.seed(downloading);
    fake.seed(finished);

    const client = clientFor(fake);

    // A poll is a state read: a seeding box must not pay one file request per
    // finished torrent.
    const listed = new Map((await client.list()).map((item) => [item.id, item]));
    assert.equal(fake.filesHits, 0, "list() must not fetch file manifests");
    assert.deepEqual(listed.get(finished.hash)?.files, []);

    // The import path asks for one job by id and gets its manifest.
    const downloadingItem = await client.get(downloading.hash);
    assert.deepEqual(downloadingItem?.files, []);
    assert.equal(fake.filesHits, 0, "an unfinished job has no manifest to fetch");

    const finishedItem = await client.get(finished.hash);
    assert.equal(fake.filesHits, 1, "one request, for the finished torrent only");
    const files = finishedItem?.files ?? [];
    assert.deepEqual(
      files.map((file) => file.name),
      ["Show/Episode 1.mkv", "Show/Episode 2.mkv"],
    );
    assert.equal(files[0]?.sizeBytes, 1_024);
    assert.equal(files[1]?.progress, 0.5);
  });
});

test("adding the same magnet twice adds one torrent and reports the duplicate", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "tv", savePath: "/downloads/tv" });
    const hash = "ab".repeat(20);
    const link = `magnet:?xt=urn:btih:${hash}&dn=conformance`;

    const first = await client.add({ link, name: "conformance", tags: ["freebootarr"] });
    const second = await client.add({ link, name: "conformance" });

    assert.deepEqual(first, { id: hash, duplicate: false });
    assert.deepEqual(second, { id: hash, duplicate: true });
    assert.equal(fake.addHits, 1, "a duplicate must never reach the client");
    assert.equal(fake.lastAdd?.get("category"), "tv");
    assert.equal(fake.lastAdd?.get("savepath"), "/downloads/tv");
    assert.equal(fake.lastAdd?.get("tags"), "freebootarr");
    assert.equal(fake.lastAdd?.get("urls"), link);
    assert.equal(fake.lastAdd?.get("paused"), null);
  });
});

test("an existing category is reused in the client's own spelling", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "movies" });
    await client.add({ link: `magnet:?xt=urn:btih:${"12".repeat(20)}` });

    assert.equal(fake.lastAdd?.get("category"), "Movies", "qBittorrent matches case-sensitively");
    assert.deepEqual(fake.createCategoryHits, [], "an existing category is not recreated");
  });
});

test("a missing category is created once and reused for the next add", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "music" });
    await client.add({ link: `magnet:?xt=urn:btih:${"13".repeat(20)}` });
    await client.add({ link: `magnet:?xt=urn:btih:${"14".repeat(20)}` });

    assert.deepEqual(fake.createCategoryHits, ["music"]);
    assert.equal(fake.categoryHits, 1, "the list is read once");
    assert.equal(
      fake.createCategoryForms[0]?.get("savePath"),
      "/downloads/music",
      "the new category owns the media type's sub-folder",
    );
    assert.equal(fake.lastAdd?.get("category"), "music");
    assert.equal(fake.lastAdd?.get("savepath"), null, "the category's own path is not overridden");
  });
});

test("a category with its own save path is not overridden by the provider default", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "movies", savePath: "/downloads" });
    await client.add({ link: `magnet:?xt=urn:btih:${"16".repeat(20)}` });

    assert.equal(fake.lastAdd?.get("category"), "Movies");
    assert.equal(
      fake.lastAdd?.get("savepath"),
      null,
      "sending the provider path would undo the category folder",
    );
  });
});

test("a category without a path still gets its media sub-folder", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "tv", savePath: "/downloads" });
    await client.add({ link: `magnet:?xt=urn:btih:${"17".repeat(20)}` });

    assert.equal(fake.lastAdd?.get("category"), "tv");
    assert.equal(
      fake.lastAdd?.get("savepath"),
      "/downloads/tv",
      "a pathless category must not land every media type in the download root",
    );
  });
});

test("an explicit request path wins over the media sub-folder", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "tv", savePath: "/downloads" });
    await client.add({
      link: `magnet:?xt=urn:btih:${"18".repeat(20)}`,
      savePath: "/exact",
    });

    assert.equal(fake.lastAdd?.get("savepath"), "/exact");
  });
});

test("the folder port lists, creates and edits folder-backed categories", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    const before = await client.folderPort.listFolders();
    assert.deepEqual(before, [
      { name: "Movies", path: "/downloads/Movies" },
      { name: "tv", path: null },
    ]);

    assert.equal(await client.folderPort.createFolder("music", "/downloads/music"), true);
    assert.deepEqual(fake.createCategoryForms[0]?.get("savePath"), "/downloads/music");

    await client.folderPort.updateFolder("tv", "/downloads/tv");
    assert.deepEqual(fake.editCategoryForms, [
      new URLSearchParams({ category: "tv", savePath: "/downloads/tv" }),
    ]);

    const after = await client.folderPort.listFolders();
    assert.deepEqual(after, [
      { name: "Movies", path: "/downloads/Movies" },
      { name: "music", path: "/downloads/music" },
      { name: "tv", path: "/downloads/tv" },
    ]);
  });
});

test("defaultDownloadPath prefers the configured root and otherwise reads preferences", async () => {
  await withFake(async (fake) => {
    const configured = clientFor(fake, { savePath: "/configured" });
    assert.equal(await configured.defaultDownloadPath(), "/configured");

    const reported = clientFor(fake);
    assert.equal(await reported.defaultDownloadPath(), "/downloads");
    assert.equal(await reported.defaultDownloadPath(), "/downloads", "the preference is cached");
    assert.equal(fake.preferencesHits, 1);
  });
});

test("an unreadable category list does not stop the add", async () => {
  await withFake(async (fake) => {
    fake.categoriesStatus = 500;
    const client = clientFor(fake, { category: "movies" });

    const result = await client.add({ link: `magnet:?xt=urn:btih:${"15".repeat(20)}` });

    assert.equal(result.duplicate, false);
    assert.equal(fake.lastAdd?.get("category"), "movies", "the requested name is still sent");
  });
});

test("an HTTP torrent link is added and its new id is resolved", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "movies" });
    const result = await client.add({ link: "https://tracker.test/release.torrent" });

    assert.equal(result.duplicate, false);
    assert.equal(fake.addHits, 1);
    assert.equal(fake.lastAdd?.get("category"), "Movies", "the client's spelling is reused");
    assert.equal((await client.get(result.id))?.id, result.id);
  });
});

test("a torrent payload is uploaded as multipart, not as a URL", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake, { category: "movies" });
    const bytes = Buffer.from("d8:announce13:http://tracker", "latin1");
    const result = await client.add({
      link: "https://tracker.test/release.torrent",
      name: "payload-release",
      payload: {
        bytes,
        filename: "payload-release.torrent",
        contentType: "application/x-bittorrent",
      },
    });

    assert.equal(result.duplicate, false);
    assert.equal(fake.addHits, 1);
    assert.equal(fake.lastAdd?.get("urls"), null, "the URL is not sent when bytes are supplied");
    assert.equal(fake.lastAdd?.get("category"), "Movies");
    assert.equal(fake.lastPayload?.filename, "payload-release.torrent");
    assert.deepEqual(fake.lastPayload?.bytes, bytes);
  });
});

test("a torrent payload must be non-empty and within the transport cap", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    await assert.rejects(
      () =>
        client.add({
          link: "",
          payload: {
            bytes: new Uint8Array(),
            filename: "empty.torrent",
            contentType: "application/x-bittorrent",
          },
        }),
      (error: unknown) =>
        ClientError.is(error) &&
        error.kind === "rejected" &&
        /payload is required/.test(error.message),
    );
    await assert.rejects(
      () =>
        client.add({
          link: "",
          payload: {
            bytes: new Uint8Array(CONFIG.http.maxPayloadBytes.default + 1),
            filename: "oversized.torrent",
            contentType: "application/x-bittorrent",
          },
        }),
      (error: unknown) =>
        ClientError.is(error) &&
        error.kind === "rejected" &&
        /transport cap/.test(error.message),
    );
    assert.equal(fake.addHits, 0, "an invalid payload is refused before any request");
  });
});

test("paused is forwarded when the caller asks for it", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    const result = await client.add({
      link: `magnet:?xt=urn:btih:${"ef".repeat(20)}`,
      paused: true,
    });

    assert.equal(fake.lastAdd?.get("paused"), "true");
    assert.equal((await client.get(result.id))?.state, "paused");
  });
});

test("a hybrid torrent is recognised by either of its hashes", async () => {
  await withFake(async (fake) => {
    const v1 = "11".repeat(20);
    const v2 = "22".repeat(32);
    fake.seed({
      hash: v1,
      name: "hybrid",
      state: "downloading",
      progress: 0.1,
      infohash_v1: v1,
      infohash_v2: v2,
    });

    const client = clientFor(fake);
    // Both spellings appear in the wild: the v1 hash in btih, the SHA-256 in
    // a btmh multihash.
    assert.deepEqual(await client.add({ link: `magnet:?xt=urn:btih:${v1}` }), {
      id: v1,
      duplicate: true,
    });
    assert.deepEqual(await client.add({ link: `magnet:?xt=urn:btmh:1220${v2}` }), {
      id: v1,
      duplicate: true,
    });
    assert.equal(fake.addHits, 0);
    assert.equal((await client.get(v2))?.id, v1);
  });
});

test("removing an absent hash resolves, and nothing but a hash is forwarded", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    await client.remove("ff".repeat(20));
    assert.equal(fake.deleteHits, 1);

    // `hashes=all` would delete every torrent the client holds.
    await client.remove("all");
    await client.remove("not-a-hash");
    assert.equal(fake.deleteHits, 1, "an id that cannot name a job is not sent");
  });
});

test("a hybrid torrent can be removed by its v2 hash", async () => {
  await withFake(async (fake) => {
    const v1 = "33".repeat(20);
    const v2 = "44".repeat(32);
    fake.seed({
      hash: v1,
      name: "hybrid",
      state: "uploading",
      progress: 1,
      infohash_v1: v1,
      infohash_v2: v2,
    });

    const client = clientFor(fake);
    await client.remove(v2);
    assert.equal(fake.hasTorrent(v1), false);
    assert.equal(fake.deleteHits, 1);
  });
});

test("deleteFiles is passed through only when asked", async () => {
  await withFake(async (fake) => {
    const seeded = torrent(1, { state: "uploading", progress: 1 });
    fake.seed(seeded);

    const client = clientFor(fake);
    await client.remove(seeded.hash, { deleteFiles: true });
    assert.equal(fake.hasTorrent(seeded.hash), false);
  });
});

test("a bad password is an auth error that never contains the password", async () => {
  await withFake(async (fake) => {
    const password = "wrong-password-xyz";
    const client = new QbittorrentClient({
      baseUrl: fake.origin,
      username: fake.username,
      password,
    });

    await assert.rejects(
      () => client.test(),
      (error: unknown) =>
        ClientError.is(error) &&
        error.kind === "auth" &&
        !error.message.includes(password) &&
        !error.message.includes(fake.username),
    );
    assert.equal(fake.loginHits, 1);
    assert.equal(fake.versionHits, 0, "no call may be made without a session");
  });
});

test("a 429 is rate-limited and carries the Retry-After hint", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    fake.retryAfter = "2";

    await assert.rejects(
      () => client.list(),
      (error: unknown) =>
        ClientError.is(error) && error.kind === "rate-limited" && error.retryAfterMs === 2_000,
    );
  });
});

test("a refused link is rejected, not retried and not recorded as added", async () => {
  await withFake(async (fake) => {
    fake.addResponse = "Fails.";
    const client = clientFor(fake);

    await assert.rejects(
      () => client.add({ link: `magnet:?xt=urn:btih:${"cd".repeat(20)}` }),
      (error: unknown) => ClientError.is(error) && error.kind === "rejected",
    );
    assert.equal(fake.addHits, 1);
    assert.equal(fake.hasTorrent("cd".repeat(20)), false);
  });
});

test("a timeout is unavailable, never a hang", async () => {
  const server = http.createServer(() => {
    // Accepts the request and never answers, as a wedged client would.
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  try {
    const port = (server.address() as AddressInfo).port;
    const client = new QbittorrentClient({
      baseUrl: `http://127.0.0.1:${port}`,
      username: "admin",
      password: "x",
      timeoutMs: 50,
    });
    await assert.rejects(
      () => client.test(),
      (error: unknown) => ClientError.is(error) && error.kind === "unavailable",
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});

test("an unreachable client is unavailable, not a plain error", async () => {
  const fake = new FakeQbittorrent();
  await fake.start();
  const origin = fake.origin;
  await fake.stop();

  const client = new QbittorrentClient({ baseUrl: origin, username: "admin", password: "x" });
  await assert.rejects(
    () => client.test(),
    (error: unknown) => ClientError.is(error) && error.kind === "unavailable",
  );
});

test("removeTags drops only the named tags from the torrent", async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    const marker = "freebootarr-13a180aa-874d-44b9-a301-d944a48a8c27";
    const target = torrent(1, { state: "uploading", progress: 1, tags: `movies, ${marker}, 4k` });
    fake.seed(target);

    await client.removeTags(target.hash, [marker]);

    assert.equal(fake.removeTagsForms[0]?.get("hashes"), target.hash);
    assert.equal(fake.removeTagsForms[0]?.get("tags"), marker);
    assert.deepEqual((await client.get(target.hash))?.tags, ["movies", "4k"]);
  });
});
